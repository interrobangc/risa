// The turn log on the hub (loops/messaging/hub-turns.ts, the turns.* operations in hub-ops.ts), on
// one freshHub for the file. Each test has a project of its own; projects, machines, sessions
// and runs are fictional. The HubOld tests lower the hub's schema, so they run last.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HubOld, connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { TEXT_MAX, draftsSchema, turnsSchema } from "./hub-turns.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const T0 = "2026-11-30T09:00:00.000Z";
const DAY = 24 * 60 * 60_000;

/** @type {any} */
let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
/** @type {string} */
let dir;
beforeAll(async () => {
  dir = tempDir("hub-turns");
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
});
afterAll(async () => {
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});

let p = 0;
/** A session of a project no other test uses, on machine galley: its turns and calls. */
function session(project = `orchard-${p++}`) {
  const where = { project, session: "orchard-backlog", run: "run-a" };
  return {
    project,
    turn: (/** @type {number} */ n, extra = {}) => ({
      ...where,
      n,
      role: n % 2 ? "assistant" : "user",
      text: `turn ${n}`,
      at: new Date(Date.parse(T0) + n * 60_000).toISOString(),
      ...extra,
    }),
    append: (/** @type {any[]} */ turns, now = T0) =>
      OPS["turns.append"](db, { machine: "galley", turns, now }),
    draft: (/** @type {number} */ n, /** @type {string | null} */ text, now = T0) =>
      OPS["turns.draft"](db, { machine: "galley", ...where, n, text, now }),
    drafts: () =>
      db.query("select run, n, text from fleet_read.session_drafts where project = $1", [project]),
    last: (run = "run-a") => OPS["turns.last"](db, { machine: "galley", ...where, run }),
    rows: () =>
      db.query("select n, role, text, at from fleet_read.session_turns where project = $1 order by seq", [
        project,
      ]),
  };
}

describe("turns.append and turns.last", () => {
  it("adds each turn once, listed in order, and gives the run's highest n", async () => {
    const s = session();
    const turns = [s.turn(0), s.turn(1), s.turn(2)];
    expect(await s.append(turns)).toBe(3);
    expect((await s.rows()).map((/** @type {any} */ r) => [r.n, r.role, r.text])).toEqual([
      [0, "user", "turn 0"],
      [1, "assistant", "turn 1"],
      [2, "user", "turn 2"],
    ]);
    expect(await s.append(turns)).toBe(0);
    expect(await s.append([s.turn(2), s.turn(3)])).toBe(1);
    expect(await s.last()).toBe(3);
    expect(await s.last("run-unknown")).toBe(-1);
  });

  it("stores a text over 64 KB cut to at most 64 KB", async () => {
    const s = session();
    await s.append([s.turn(0, { text: "é".repeat(35 * 1024) })]);
    const [{ text }] = await s.rows();
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(TEXT_MAX);
    expect(text.startsWith("é".repeat(30 * 1024))).toBe(true);
  });

  it("stores a text with half a character, or a NUL, without it", async () => {
    const s = session();
    expect(await s.append([s.turn(0, { text: "a\ud83db\udca1c\u0000d 💡" })])).toBe(1);
    expect((await s.rows())[0].text).toBe("a\ufffdb\ufffdcd 💡");
  });

  it("trims rows added over 30 days before on the next append, keeping each run's highest n", async () => {
    const s = session();
    await s.append([s.turn(0), s.turn(1), s.turn(2, { run: "run-b" }), s.turn(3, { run: "run-b" })]);
    await db.query("update session_turns set added_at = $2 where project = $1 and (run = 'run-b' or n = 0)", [
      s.project,
      new Date(Date.parse(T0) - 31 * DAY).toISOString(),
    ]);
    expect(await session().append([session().turn(0)])).toBe(1);
    expect((await s.rows()).map((/** @type {any} */ r) => r.n)).toEqual([1, 3]);
    expect(await s.last("run-b")).toBe(3);
  });
});

describe("the turns channel", () => {
  it("notifies each project that gained a row once per append, and none for a repeat", async () => {
    const a = session();
    const b = session();
    const mine = new Set([a.project, b.project]);
    /** @type {string[]} */
    const heard = [];
    const stop = await db.listen("turns", (/** @type {string} */ p) => mine.has(p) && heard.push(p));
    const settle = async () => {
      await db.query("select 1");
      await new Promise((r) => setTimeout(r, 200));
    };
    try {
      await a.append([a.turn(0), a.turn(1)]);
      await settle();
      expect(heard).toEqual([a.project]);
      await a.append([a.turn(0), a.turn(1)]);
      await settle();
      expect(heard).toEqual([a.project]);
      await a.append([a.turn(1), a.turn(2), b.turn(0), b.turn(1)]);
      await settle();
      expect(heard.slice(1).sort()).toEqual([a.project, b.project].sort());
    } finally {
      await stop();
    }
  });
});

/** LISTEN on CHANNEL for PROJECTS: what it heard, settle() after a change, stop(). */
async function listener(/** @type {string} */ channel, /** @type {string[]} */ projects) {
  const mine = new Set(projects);
  /** @type {string[]} */
  const heard = [];
  const stop = await db.listen(channel, (/** @type {string} */ p) => mine.has(p) && heard.push(p));
  const settle = async () => {
    await db.query("select 1");
    await new Promise((r) => setTimeout(r, 200));
  };
  return { heard, settle, stop };
}

describe("turns.draft", () => {
  it("stores a session's draft, replaces its text, and removes it on text null", async () => {
    const s = session();
    expect(await s.draft(1, "so far")).toBe(true);
    expect(await s.draft(1, "so far, and more")).toBe(true);
    expect(await s.drafts()).toEqual([{ run: "run-a", n: 1, text: "so far, and more" }]);
    expect(await s.draft(1, null)).toBe(true);
    expect(await s.drafts()).toEqual([]);
  });

  it("is removed by an append of its run's turn n, not one below it", async () => {
    const s = session();
    await s.append([s.turn(0)]);
    await s.draft(2, "half a reply");
    await s.append([s.turn(1), s.turn(1, { run: "run-b", n: 2 })]);
    expect((await s.drafts()).map((/** @type {any} */ d) => d.n)).toEqual([2]);
    await s.append([s.turn(2)]);
    expect(await s.drafts()).toEqual([]);
  });

  it("deletes drafts not updated for a day on the next turns.draft", async () => {
    const s = session();
    await s.draft(1, "left behind");
    await db.query("update session_drafts set updated_at = $2 where project = $1", [
      s.project,
      new Date(Date.parse(T0) - 2 * DAY).toISOString(),
    ]);
    const other = session();
    await other.draft(1, "fresh");
    expect(await s.drafts()).toEqual([]);
    expect(await other.drafts()).toHaveLength(1);
  });
});

describe("the drafts channel", () => {
  it("notifies the project on a change and a removal by append, nothing on an unchanged repeat", async () => {
    const s = session();
    const l = await listener("drafts", [s.project]);
    try {
      await s.draft(1, "so far");
      await l.settle();
      expect(l.heard).toEqual([s.project]);
      expect(await s.draft(1, "so far")).toBe(false);
      await l.settle();
      expect(l.heard).toEqual([s.project]);
      await s.append([s.turn(1)]);
      await l.settle();
      expect(l.heard).toEqual([s.project, s.project]);
    } finally {
      await l.stop();
    }
  });
});

describe("a hub below the session-drafts migration", () => {
  it("answers HubOld to turns.draft", async () => {
    await db.query("delete from schema_migrations where n >= $1", [draftsSchema()]);
    const s = session();
    await expect(s.draft(1, "so far")).rejects.toThrow(HubOld);
  });
});

describe("a hub below the session-turns migration", () => {
  it("answers HubOld to both operations", async () => {
    await db.query("delete from schema_migrations where n >= $1", [turnsSchema()]);
    const s = session();
    await expect(s.append([s.turn(0)])).rejects.toThrow(HubOld);
    await expect(s.last()).rejects.toThrow(HubOld);
  });
});
