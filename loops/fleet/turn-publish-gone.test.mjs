// The turn publisher's gone rule (loops/fleet/turn-publish.ts, RISA-4304, RISA-4307) on one
// freshHub for the file: a failed scan loses no session, and a gone Codex session is set aside
// before any hub call. Projects, machines, sessions and runs are fictional.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { publishTurns } from "./turn-publish.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const MACHINE = "galley";
const T0 = Date.parse("2026-11-30T09:00:00.000Z");
const at = (/** @type {number} */ s) => new Date(T0 + s * 1000).toISOString();

/** @type {any} */
let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
/** @type {string} */
let dir;
beforeAll(async () => {
  dir = tempDir("turn-publish-gone");
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
});
afterAll(async () => {
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});

const call = (/** @type {string} */ op, /** @type {any} */ args) => OPS[op](db, args);
/** A call whose `turns.draft` with `text: null` (a clear), or with ALL any draft, fails. */
const failingDraft =
  (all = false) =>
  async (/** @type {string} */ op, /** @type {any} */ args) => {
    if (op === "turns.draft" && (all || args.text === null)) throw new Error("hub down");
    return call(op, args);
  };

let p = 0;
/** A project no other test uses, with one Codex session `cellar-cask`'s files. */
function project() {
  const name = `cellar-${p++}`;
  const sessions = join(dir, name, ".sessions");
  const headless = join(sessions, ".headless");
  mkdirSync(headless, { recursive: true });
  /** @type {Map<string, any>} */
  const cursors = new Map();
  const line = (/** @type {string} */ run, /** @type {number} */ n, /** @type {string} */ text) =>
    JSON.stringify({ run, n, role: "assistant", text, at: at(n) }) + "\n";
  return {
    name,
    headless,
    cursors,
    turns: join(headless, "cellar-cask.codex.turns.jsonl"),
    draft: join(headless, "cellar-cask.codex.draft.json"),
    rows: [{ name: "cellar-cask", cli: "codex" }],
    line,
    writeDraft: (/** @type {string} */ run, /** @type {number} */ n, /** @type {string} */ text) =>
      writeFileSync(
        join(headless, "cellar-cask.codex.draft.json"),
        JSON.stringify({ run, n, text, at: at(n) }),
      ),
    asides: () => readdirSync(headless).filter((f) => f.includes(".aside-")),
    /** One round; SCANNED false leaves the project out of `scanned` (its scan failed). */
    scan: (/** @type {any[]} */ rows, /** @type {any} */ { scanned = true, ...opts } = {}) =>
      publishTurns({
        scanned: scanned ? [[name, rows]] : [],
        dirs: new Map([[name, sessions]]),
        machine: MACHINE,
        cursors,
        call,
        log: () => {},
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

describe("publishTurns' gone rule", () => {
  it("leaves a session of a project whose scan failed alone, and sets it aside once its project scans empty", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-1", 0, "Racked."));
    pr.writeDraft("thr-1", 1, "Bung");
    expect(await pr.scan(pr.rows)).toEqual({ sent: 1, failed: 0 });
    expect(await pr.drafts()).toEqual(["thr-1 1 Bung"]);

    expect(await pr.scan([], { scanned: false })).toEqual({ sent: 0, failed: 0 });
    expect(existsSync(pr.turns)).toBe(true);
    expect(existsSync(pr.draft)).toBe(true);
    expect(pr.asides()).toEqual([]);
    expect([...pr.cursors.values()].map((c) => c.draft?.text)).toEqual(["Bung"]);
    expect(await pr.drafts()).toEqual(["thr-1 1 Bung"]);

    expect(await pr.scan([])).toEqual({ sent: 0, failed: 0 });
    expect(readdirSync(pr.headless)).toEqual([]);
    expect(pr.cursors.size).toBe(0);
    expect(await pr.drafts()).toEqual([]);
  });

  it("sets a gone session aside before its draft clear fails, and clears it and removes the file next round", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-2", 0, "Corked."));
    pr.writeDraft("thr-2", 1, "Lab");
    await pr.scan(pr.rows);

    expect(await pr.scan([], { call: failingDraft(true) })).toEqual({ sent: 0, failed: 1 });
    expect(existsSync(pr.turns)).toBe(false);
    expect(existsSync(pr.draft)).toBe(false);
    expect(pr.asides()).toHaveLength(1);
    expect(await pr.drafts()).toEqual(["thr-2 1 Lab"]);

    expect(await pr.scan([])).toEqual({ sent: 0, failed: 0 });
    expect(await pr.drafts()).toEqual([]);
    expect(readdirSync(pr.headless)).toEqual([]);
    expect(pr.cursors.size).toBe(0);
  });

  it("starts a new session of the same name from offset 0 and keeps its own draft when the old one's aside is sent", async () => {
    const pr = project();
    writeFileSync(pr.turns, pr.line("thr-3", 0, "Old."));
    pr.writeDraft("thr-3", 1, "Stale");
    await pr.scan(pr.rows);
    expect(await pr.scan([], { call: failingDraft() })).toEqual({ sent: 0, failed: 1 });
    expect(pr.asides()).toHaveLength(1);

    // The new session's first line is longer than the old file was: an old offset would skip it.
    writeFileSync(
      pr.turns,
      pr.line("thr-4", 0, "A new cask, filled and sealed.") + pr.line("thr-4", 1, "Done."),
    );
    pr.writeDraft("thr-4", 2, "Fresh");
    // No clear is tried while the new session holds the name: a tried one would fail here.
    expect(await pr.scan(pr.rows, { call: failingDraft() })).toEqual({ sent: 2, failed: 0 });
    expect(pr.asides()).toEqual([]);
    expect(await pr.drafts()).toEqual(["thr-4 2 Fresh"]);
    expect(await pr.stored()).toEqual([
      "thr-3 0 Old.",
      "thr-4 0 A new cask, filled and sealed.",
      "thr-4 1 Done.",
    ]);
  });
});
