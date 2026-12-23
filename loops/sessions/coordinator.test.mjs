// The coordinator's notes (loops/sessions/coordinator.ts, the hub's notes.* in loops/store/hub-ops.ts):
// the pure parts, the operations on one migrated PGlite, and the CLI as a child against a
// hub (freshHub: a test Postgres database, else a `pglite:` folder), with a temp project (bakery, from the fixture config), a temp
// .loops and a temp HOME. Each CLI run against a PGlite hub opens its folder (about 2 s). The projects (bakery, pantry) are fictional.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { coordinatorLive } from "./coordinator-live.ts";
import { formatNotes, lastResume } from "./coordinator.ts";
import { HubOld, MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { OPS, notesSchema } from "../store/hub-ops.ts";
import { hubCall } from "../store/hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { goBetweenLive, whoIsLive } from "./coordinator-live.ts";

const CLI = fileURLToPath(new URL("./coordinator.ts", import.meta.url));
const MESSAGE_CLI = fileURLToPath(new URL("../commands/message-front.ts", import.meta.url));
// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const NOW = Date.parse("2026-12-01T12:00:00.000Z");

const root = realpathSync(tempDir("coordinator-"));
afterAll(() => removeTemp(root));

/** @type {(() => Promise<void>)[]} */
const drops = [];
afterAll(() => Promise.all(drops.map((drop) => drop())));

/** A hub's URL (freshHub's), migrated with the release's files below BELOW (all by default). */
async function newHub(/** @type {string} */ name, below = Infinity) {
  const { url, drop } = await freshHub(join(root, name), undefined, { migrate: false });
  drops.push(drop);
  const dir = join(root, `${name}-migrations`);
  mkdirSync(dir);
  for (const f of migrationFiles())
    if (f.n < below) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
  const db = await connect(url);
  try {
    await migrate(db, { dir });
  } finally {
    await db.end();
  }
  return url;
}

let hub = "";
let oldHub = "";
beforeAll(async () => {
  hub = await newHub("hub");
  oldHub = await newHub("old-hub", notesSchema());
});

/** A project (bakery) with a temp main checkout; run the CLI there with EXTRA env. */
function project(name = "bakery") {
  const dir = testTempDir("coordinator-project-");
  const main = join(dir, name);
  mkdirSync(join(main, ".loops", ".sessions"), { recursive: true });
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(main, "risa.json"), JSON.stringify({ ...fixture, name }));
  const env = {
    ...process.env,
    HOME: join(dir, "home"),
    RISA_CONFIG: join(main, "risa.json"),
    RISA_MACHINE_CONFIG: join(dir, "machine.json"),
    RISA_SESSIONS_DIR: join(main, ".loops", ".sessions"),
    RISA_MESSAGES_DIR: join(main, ".loops", ".messages"),
    RISA_HUB_URL: hub,
  };
  const run = (/** @type {string[]} */ args, extra = {}) =>
    spawnSync(process.execPath, [CLI, ...args, "--main", main], {
      encoding: "utf8",
      env: { ...env, ...extra },
    });
  const liveRecord = (kind = "coordinator") =>
    writeFileSync(
      join(main, ".loops", ".sessions", "coordinator.json"),
      JSON.stringify({
        kind,
        pid: process.pid,
        started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      }),
    );
  return { dir, main, env, run, liveRecord };
}

/** Every file under DIR, relative; none when it doesn't exist. */
const filesUnder = (/** @type {string} */ dir) =>
  existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()) : [];

describe("goBetweenLive and whoIsLive", () => {
  it("goBetweenLive: only a live record named backlog of kind backlog", () => {
    expect(goBetweenLive({ sessions: [{ name: "backlog", kind: "backlog", live: true }] })).toBe(true);
    expect(goBetweenLive({ sessions: [{ name: "backlog", kind: "backlog", live: false }] })).toBe(false);
    expect(goBetweenLive({ sessions: [{ name: "backlog-triage", kind: "backlog", live: true }] })).toBe(
      false,
    );
    expect(goBetweenLive({})).toBe(false);
  });

  it("whoIsLive: each of the three by its own name and kind", () => {
    const session = (/** @type {string} */ name, kind = name, live = true) => ({ name, kind, live });
    const none = { goBetween: false, tender: false, coordinator: false };
    expect(whoIsLive([])).toEqual(none);
    expect(whoIsLive([session("backlog")])).toEqual({ ...none, goBetween: true });
    expect(whoIsLive([session("tender")])).toEqual({ ...none, tender: true });
    expect(whoIsLive([session("coordinator")])).toEqual({ ...none, coordinator: true });
    expect(whoIsLive([session("tender", "backlog"), session("coordinator", "coordinator", false)])).toEqual(
      none,
    );
  });
});

describe("coordinatorLive and formatNotes", () => {
  it("is live only for a live record named coordinator, kind coordinator", () => {
    expect(coordinatorLive({ sessions: [{ name: "coordinator", kind: "coordinator", live: true }] })).toBe(
      true,
    );
    expect(coordinatorLive({ sessions: [{ name: "coordinator", kind: "coordinator", live: false }] })).toBe(
      false,
    );
    expect(coordinatorLive({ sessions: [{ name: "coordinator", kind: "backlog", live: true }] })).toBe(false);
    expect(coordinatorLive({ sessions: [{ name: "tender", kind: "coordinator", live: true }] })).toBe(false);
    expect(coordinatorLive()).toBe(false);
  });

  it("prints the live line, then the count, or with list each note's id, age and text, or none, or no hub", () => {
    const notes = [
      { id: 3, text: "pantry waits on the oven fix", at: new Date(NOW - 5 * 60_000).toISOString() },
      { id: 7, text: "ship v1.2 once slice 4 lands", at: new Date(NOW - 2 * 3600_000).toISOString() },
    ];
    expect(formatNotes(true, notes, NOW)).toBe("coordinator: live\nnotes: 2 open (--notes to list)");
    expect(formatNotes(true, notes, NOW, { list: true })).toBe(
      "coordinator: live\n3  5m  pantry waits on the oven fix\n7  2h  ship v1.2 once slice 4 lands",
    );
    expect(formatNotes(false, [], NOW)).toBe("coordinator: none\nnotes: none");
    expect(formatNotes(false, null, NOW)).toBe("coordinator: none\nnotes: no hub configured");
    expect(formatNotes(false, [], NOW, { list: true })).toBe("coordinator: none\nnotes: none");
  });

  it("marks a note written before the dispatch log's last resume as history, a later one not (RISA-2576)", () => {
    const log = join(testTempDir("coordinator-log-"), ".dispatch.log");
    const resumeAt = NOW - 60 * 60_000;
    const stamp = (/** @type {number} */ ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
    writeFileSync(
      log,
      [
        `${stamp(NOW - 5 * 3600_000)} resumed`,
        `${stamp(NOW - 3 * 3600_000)} paused: the oven is down`,
        `  a continuation line`,
        `${stamp(resumeAt)} resumed`,
        `${stamp(NOW - 30 * 60_000)} tick: nothing to start`,
      ].join("\n") + "\n",
    );
    const notes = [
      {
        id: 361,
        text: "pause the dispatcher: the oven is down",
        at: new Date(NOW - 2 * 3600_000).toISOString(),
      },
      { id: 400, text: "ship v1.2 once slice 4 lands", at: new Date(NOW - 10 * 60_000).toISOString() },
    ];
    const resumed = lastResume(log);
    expect(resumed).toBe(resumeAt);
    const [, old, fresh] = formatNotes(true, notes, NOW, { list: true, resumed }).split("\n");
    expect(old).toMatch(/^361 .*history, not an order\)$/);
    expect(fresh).toBe("400  10m  ship v1.2 once slice 4 lands");

    writeFileSync(log, `${stamp(NOW - 3 * 3600_000)} paused: the oven is down\n`);
    expect(lastResume(log)).toBe(null);
    expect(lastResume(join(log, "missing"))).toBe(null);
    expect(formatNotes(true, notes, NOW, { list: true, resumed: null }).split("\n").slice(1)).toEqual([
      "361  2h  pause the dispatcher: the oven is down",
      "400  10m  ship v1.2 once slice 4 lands",
    ]);
  });
});

describe("notes.* on PGlite", () => {
  /** @type {any} */
  let db;
  beforeAll(async () => {
    db = await connect("pglite:", { cache: true });
    await migrate(db);
  });
  afterAll(async () => db?.end());

  it("adds, lists oldest first by project and removes; a second done removes none", async () => {
    const a = await OPS["notes.add"](db, { project: "bakery", text: "first" });
    const b = await OPS["notes.add"](db, { project: "bakery", text: "  second  " });
    await OPS["notes.add"](db, { project: "pantry", text: "not bakery's" });
    expect(typeof a).toBe("number");
    const listed = await OPS["notes.list"](db, { project: "bakery" });
    expect(listed.map((n) => [n.id, n.text])).toEqual([
      [a, "first"],
      [b, "second"],
    ]);
    expect(Number.isNaN(Date.parse(listed[0].at))).toBe(false);
    expect(await OPS["notes.done"](db, { project: "pantry", ids: [a] })).toBe(0);
    expect(await OPS["notes.done"](db, { project: "bakery", ids: [a] })).toBe(1);
    expect(await OPS["notes.done"](db, { project: "bakery", ids: [a] })).toBe(0);
    expect((await OPS["notes.list"](db, { project: "bakery" })).map((n) => n.id)).toEqual([b]);
  });

  it("refuses a missing project, an empty text and one over 500 characters", async () => {
    await expect(OPS["notes.add"](db, { text: "x" })).rejects.toThrow(/no project/);
    await expect(OPS["notes.list"](db, {})).rejects.toThrow(/no project/);
    await expect(OPS["notes.done"](db, { ids: [1] })).rejects.toThrow(/no project/);
    await expect(OPS["notes.add"](db, { project: "bakery", text: "  " })).rejects.toThrow(/needs a text/);
    await expect(OPS["notes.add"](db, { project: "bakery", text: "x".repeat(501) })).rejects.toThrow(
      /at most 500/,
    );
    expect(typeof (await OPS["notes.add"](db, { project: "bakery", text: "x".repeat(500) }))).toBe("number");
  });
});

describe("risa coordinator", () => {
  it(
    "notes, lists under none then live, removes, and never lists another project's",
    () => {
      const p = project();
      const noted = p.run(["note", "pantry", "waits", "on", "the", "oven", "fix"]);
      expect(noted.stderr).toBe("");
      expect(noted.status).toBe(0);
      const id = Number(noted.stdout.trim().match(/^noted (\d+)$/)?.[1]);
      expect(id).toBeGreaterThan(0);

      const other = project("pantry");
      expect(other.run(["note", "pantry's own thread"]).status).toBe(0);

      expect(p.run([]).stdout.trim()).toBe("coordinator: none\nnotes: 1 open (--notes to list)");
      const listed = p.run(["--notes"]);
      expect(listed.status).toBe(0);
      const lines = listed.stdout.trim().split("\n");
      expect(lines[0]).toBe("coordinator: none");
      expect(lines.slice(1)).toEqual([
        expect.stringMatching(new RegExp(`^${id}  \\d+s  pantry waits on the oven fix$`)),
      ]);

      p.liveRecord();
      expect(p.run([]).stdout.split("\n")[0]).toBe("coordinator: live");
      const json = JSON.parse(p.run(["--json"]).stdout);
      expect(json).toEqual({
        live: true,
        notes: [{ id, text: "pantry waits on the oven fix", at: expect.any(String) }],
      });

      const done = p.run(["done", String(id)]);
      expect(done.status).toBe(0);
      expect(done.stdout.trim()).toBe("removed 1 of 1");
      const again = p.run(["done", String(id)]);
      expect(again.status).toBe(0);
      expect(again.stdout.trim()).toBe(`none removed: no open note ${id}`);
      expect(p.run([]).stdout.trim()).toBe("coordinator: live\nnotes: none");
      expect(p.run(["--notes", "--json"]).status).toBe(2);
    },
    // each CLI run on a PGlite hub opens its folder: about 2 s
    scaledWait(90_000),
  );

  it("is none for a live record of another kind", () => {
    const p = project();
    p.liveRecord("tender");
    expect(p.run([]).stdout.split("\n")[0]).toBe("coordinator: none");
  });

  it("refuses a 501-character note", () => {
    const p = project();
    const r = p.run(["note", "x".repeat(501)]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/at most 500 characters/);
  });

  it("with no hub: the bare command exits 0 saying so, note and done exit 1", () => {
    const p = project();
    const bare = p.run([], { RISA_HUB_URL: "" });
    expect(bare.status).toBe(0);
    expect(bare.stdout.trim()).toBe("coordinator: none\nnotes: no hub configured");
    expect(JSON.parse(p.run(["--json"], { RISA_HUB_URL: "" }).stdout)).toEqual({ live: false, notes: null });
    for (const args of [
      ["note", "a thread"],
      ["done", "1"],
    ]) {
      const r = p.run(args, { RISA_HUB_URL: "" });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/the coordinator needs the hub/);
    }
  });

  it("with a hub that answers nothing: note fails naming the hub and writes no file", () => {
    const p = project();
    const r = p.run(["note", "a thread"], { RISA_HUB_URL: DEAD });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/hub/);
    expect(r.stderr).not.toMatch(/secret/);
    expect(filesUnder(join(p.main, ".loops"))).toEqual([]);
    expect(filesUnder(join(p.dir, "home"))).toEqual([]);
  });

  it("on a hub below the notes migration: note fails as HubOld naming the migrate command; messages still work", () => {
    const p = project();
    const r = p.run(["note", "a thread"], { RISA_HUB_URL: oldHub });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/HubOld/);
    expect(r.stderr).toMatch(/db migrate/);
    expect(() =>
      hubCall("notes.list", { project: "bakery" }, { env: { ...p.env, RISA_HUB_URL: oldHub } }),
    ).toThrow(HubOld);

    expect(
      hubCall("messages.untaken", { project: "bakery" }, { env: { ...p.env, RISA_HUB_URL: oldHub } }),
    ).toEqual({
      records: [],
      imported: [],
    });
    const m = spawnSync(process.execPath, [MESSAGE_CLI, "messages", "--json", "--main", p.main], {
      encoding: "utf8",
      env: { ...p.env, RISA_HUB_URL: oldHub },
    });
    expect(m.stderr).toBe("");
    expect(m.status).toBe(0);
  });
});
