// The turn publisher's drafts (loops/fleet/turn-publish.ts, RISA-4308, RISA-4309) and its folder
// reads (RISA-4387, RISA-4388) on one freshHub for the file. Projects, machines, sessions and runs
// are fictional.
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { draftsSchema } from "../store/hub-turns.ts";
import { publishTurns } from "./turn-publish.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const MACHINE = "galley";
const SESSION = "mill-wheel";
const T0 = Date.parse("2026-11-30T09:00:00.000Z");
const at = (/** @type {number} */ s) => new Date(T0 + s * 1000).toISOString();

/** @type {any} */
let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
/** @type {string} */
let dir;
beforeAll(async () => {
  dir = tempDir("turn-publish-drafts");
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
});
afterAll(async () => {
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});

const call = (/** @type {string} */ op, /** @type {any} */ args) => OPS[op](db, args);
/** A call that fails each `turns.draft` matching WHEN, and counts those it was asked. */
const drafting = (/** @type {(args: any) => boolean} */ when = () => false) => {
  const asked = /** @type {any[]} */ ([]);
  return {
    asked,
    call: async (/** @type {string} */ op, /** @type {any} */ args) => {
      if (op === "turns.draft") {
        asked.push(args);
        if (when(args)) throw new Error("hub down");
      }
      return call(op, args);
    },
  };
};

let p = 0;
/** A project no other test uses, with one Codex session's file paths. */
function project() {
  const name = `mill-${p++}`;
  const sessions = join(dir, name, ".sessions");
  const headless = join(sessions, ".headless");
  mkdirSync(headless, { recursive: true });
  /** @type {Map<string, any>} */
  const cursors = new Map();
  const lines = /** @type {string[]} */ ([]);
  return {
    name,
    sessions,
    headless,
    cursors,
    lines,
    turns: join(headless, `${SESSION}.codex.turns.jsonl`),
    draft: join(headless, `${SESSION}.codex.draft.json`),
    rows: [{ name: SESSION, cli: "codex" }],
    line: (/** @type {string} */ run, /** @type {number} */ n, /** @type {string} */ text) =>
      JSON.stringify({ run, n, role: "assistant", text, at: at(n) }) + "\n",
    writeDraft: (/** @type {string} */ run, /** @type {number} */ n, /** @type {string} */ text) =>
      writeFileSync(
        join(headless, `${SESSION}.codex.draft.json`),
        JSON.stringify({ run, n, text, at: at(n) }),
      ),
    /** A draft row on the hub, as a tender run before a restart left it. */
    hubDraft: (/** @type {string} */ text) =>
      call("turns.draft", { machine: MACHINE, project: name, session: SESSION, run: "thr-0", n: 1, text }),
    /** One round; a fresh CURSORS stands for a restarted tender. */
    scan: (/** @type {any[]} */ rows, /** @type {any} */ opts = {}) =>
      publishTurns({
        scanned: [[name, rows]],
        dirs: new Map([[name, sessions]]),
        machine: MACHINE,
        cursors,
        call,
        log: (/** @type {string} */ l) => lines.push(l),
        ...opts,
      }),
    stored: async () =>
      (
        await db.query("select run, n, text from session_turns where project = $1 order by run, n", [name])
      ).map((/** @type {any} */ r) => `${r.run} ${r.n} ${r.text}`),
    drafts: async () =>
      (await db.query("select run, n, text from session_drafts where project = $1", [name])).map(
        (/** @type {any} */ r) => `${r.run} ${r.n} ${r.text}`,
      ),
  };
}

/** FILE's mtime set an hour back, so a round counts it as written before its rows. */
const age = (/** @type {string} */ file) => {
  const old = new Date(Date.now() - 3600_000);
  utimesSync(file, old, old);
};

describe("publishTurns' drafts", () => {
  it("logs a failed draft send as the draft's, its turns landed", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Ground."));
    pr.writeDraft("thr-1", 1, "Sift");
    const c = drafting(() => true);
    expect(await pr.scan(pr.rows, { call: c.call })).toEqual({ sent: 1, failed: 1 });
    expect(await pr.stored()).toEqual(["thr-1 0 Ground."]);
    expect(pr.lines.filter((l) => l.startsWith("draft of "))).toHaveLength(1);
    expect(pr.lines.filter((l) => l.startsWith("turns of "))).toEqual([]);
  });

  it("clears a hub draft a restart forgot, once", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Milled."));
    await pr.hubDraft("Stale");
    const c = drafting();
    expect(await pr.scan(pr.rows, { call: c.call })).toEqual({ sent: 1, failed: 0 });
    expect(await pr.drafts()).toEqual([]);
    await pr.scan(pr.rows, { call: c.call });
    expect(c.asked).toHaveLength(1);
  });

  it("clears the draft of a live session with no turns yet", async () => {
    const pr = project();
    await pr.hubDraft("Stale");
    expect(await pr.scan(pr.rows)).toEqual({ sent: 0, failed: 0 });
    expect(await pr.drafts()).toEqual([]);
  });

  it("sends a session that ended while the tender was down and clears its draft", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Sacked."));
    age(pr.turns);
    await pr.hubDraft("Stale");
    expect(await pr.scan([])).toEqual({ sent: 1, failed: 0 });
    expect(await pr.stored()).toEqual(["thr-1 0 Sacked."]);
    expect(readdirSync(pr.headless)).toEqual([]);
    expect(await pr.drafts()).toEqual([]);
  });

  it("keeps a live session's draft when an older file of its name is sent", async () => {
    const pr = project();
    writeFileSync(join(pr.headless, `${SESSION}.codex.turns.aside-1.jsonl`), pr.line("thr-1", 0, "Old."));
    pr.writeDraft("thr-2", 0, "Live");
    // A clear tried while the live session holds the name would fail here.
    const c = drafting((a) => a.text === null);
    expect(await pr.scan(pr.rows, { call: c.call })).toEqual({ sent: 1, failed: 0 });
    expect(await pr.stored()).toEqual(["thr-1 0 Old."]);
    expect(readdirSync(pr.headless)).toEqual([`${SESSION}.codex.draft.json`]);
    expect(await pr.drafts()).toEqual(["thr-2 0 Live"]);
  });

  it("reads a broken draft file as none, logged once, and clears the sent draft", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Turned."));
    // n 5, past the turn below, so only the draft clear (not turns.append) can remove it.
    pr.writeDraft("thr-1", 5, "Grin");
    await pr.scan(pr.rows);
    expect(await pr.drafts()).toEqual(["thr-1 5 Grin"]);
    writeFileSync(pr.draft, '{"run": "thr-1", "n": 5, "te');
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Turned.") + pr.line("thr-1", 1, "Ground fine."));
    const c = drafting();
    expect(await pr.scan(pr.rows, { call: c.call })).toEqual({ sent: 1, failed: 0 });
    expect(await pr.scan(pr.rows, { call: c.call })).toEqual({ sent: 0, failed: 0 });
    expect(pr.lines).toHaveLength(1);
    expect(c.asked.map((a) => [a.run, a.n, a.text])).toEqual([["thr-1", 5, null]]);
    expect(await pr.drafts()).toEqual([]);
  });
});

describe("publishTurns' folder reads", () => {
  it("leaves a turns file written after the rows were made", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Just started."));
    expect(await pr.scan([], { at: Date.now() - 3600_000 })).toEqual({ sent: 0, failed: 0 });
    expect(existsSync(pr.turns)).toBe(true);
  });

  it("leaves a file stamped in the rows' second, sets aside one stamped a second before", async () => {
    const rowsAt = 1_800_000_000_500;
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Whole second."));
    utimesSync(pr.turns, 1_800_000_000, 1_800_000_000);
    expect(await pr.scan([], { at: rowsAt })).toEqual({ sent: 0, failed: 0 });
    expect(existsSync(pr.turns)).toBe(true);
    expect(pr.cursors.size).toBe(0);
    utimesSync(pr.turns, 1_799_999_999, 1_799_999_999);
    expect(await pr.scan([], { at: rowsAt })).toEqual({ sent: 1, failed: 0 });
    expect(existsSync(pr.turns)).toBe(false);
  });

  it("sets a gone session aside though another project's folder can't be read", async () => {
    const pr = project();
    const broken = join(dir, "mill-broken", ".sessions");
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, ".headless"), "not a folder");
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Bagged."));
    await pr.scan(pr.rows);
    const both = {
      scanned: [
        ["mill-broken", []],
        [pr.name, []],
      ],
      dirs: new Map([
        ["mill-broken", broken],
        [pr.name, pr.sessions],
      ]),
    };
    expect(await pr.scan([], both)).toEqual({ sent: 0, failed: 1 });
    expect(readdirSync(pr.headless)).toEqual([]);
    expect(await pr.stored()).toEqual(["thr-1 0 Bagged."]);
  });
});

describe("publishTurns on a hub below the session-drafts migration", () => {
  it("treats the refused clears as done, and still fails a draft text send", async () => {
    await db.query("delete from schema_migrations where n >= $1", [draftsSchema()]);
    const live = project();
    writeFileSync(live.turns, live.line("thr-1", 0, "Milled."));
    const c = drafting();
    expect(await live.scan(live.rows, { call: c.call })).toEqual({ sent: 1, failed: 0 });
    await live.scan(live.rows, { call: c.call });
    expect(c.asked).toHaveLength(1);

    const ended = project();
    const aside = join(ended.headless, `${SESSION}.codex.turns.aside-1.jsonl`);
    writeFileSync(aside, ended.line("thr-1", 0, "Old."));
    expect(await ended.scan([])).toEqual({ sent: 1, failed: 0 });
    expect(existsSync(aside)).toBe(false);

    const texted = project();
    writeFileSync(texted.turns, texted.line("thr-1", 0, "Ground."));
    texted.writeDraft("thr-1", 1, "Sift");
    expect(await texted.scan(texted.rows)).toEqual({ sent: 1, failed: 1 });
    expect(await texted.stored()).toEqual(["thr-1 0 Ground."]);
    expect(texted.lines.filter((l) => l.startsWith("draft of "))).toHaveLength(1);
  });
});
