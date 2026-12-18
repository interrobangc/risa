import { existsSync, mkdirSync, readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  appendTurn,
  codexAsideFile,
  codexDraftFile,
  codexTurnsFile,
  codexTurnsSession,
  writeDraft,
} from "../sessions/codex-driver-files.ts";
import { connect } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { publishTurns } from "./turn-publish.ts";

const machine = "galley";
const session = "fruit-press";
const first = {
  run: "thread-a",
  n: 0,
  role: /** @type {const} */ ("user"),
  text: "Press the cider",
  at: "2026-11-30T09:00:00.000Z",
};
const dir = tempDir("turn-publish-unseen");
/** @type {any} */
let db;
/** @type {{ url: string, drop: () => Promise<void> }} */
let hub;
beforeAll(async () => {
  hub = await freshHub(join(dir, "hub"));
  db = await connect(hub.url);
});
afterAll(async () => {
  await db?.end();
  await hub?.drop();
  removeTemp(dir);
});

const call = (/** @type {string} */ op, /** @type {any} */ args) => OPS[op](db, args);

function project(/** @type {string} */ name) {
  const sessions = join(dir, name, ".sessions");
  const headless = join(sessions, ".headless");
  mkdirSync(headless, { recursive: true });
  const turns = codexTurnsFile(headless, session);
  const draft = codexDraftFile(headless, session);
  appendTurn(turns, first);
  return {
    headless,
    turns,
    draft,
    scan: (/** @type {any[]} */ rows, /** @type {any} */ opts = {}) =>
      publishTurns({
        scanned: [[name, rows]],
        dirs: new Map([[name, sessions]]),
        machine,
        cursors: new Map(),
        call,
        ...opts,
      }),
    stored: async () =>
      (await db.query("select n, text from session_turns where project = $1 order by n", [name])).map(
        (/** @type {any} */ r) => [r.n, r.text],
      ),
  };
}

it("recovers only the unsent turns of a session that ended while the tender was down", async () => {
  const pr = project("orchard");
  await call("turns.append", { machine, turns: [{ project: "orchard", session, ...first }] });
  appendTurn(pr.turns, { ...first, n: 1, role: "assistant", text: "Pressing." });
  appendTurn(pr.turns, { ...first, n: 2, role: "assistant", text: "Pressed." });
  writeDraft(pr.draft, { ...first, n: 3, text: "Bott" });
  const old = new Date(Date.now() - 5000);
  utimesSync(pr.turns, old, old);
  expect(await pr.scan([])).toEqual({ sent: 2, failed: 0 });
  expect(await pr.stored()).toEqual([
    [0, first.text],
    [1, "Pressing."],
    [2, "Pressed."],
  ]);
  expect(readdirSync(pr.headless)).toEqual([]);
});

it("publishes a live session's first turn in place", async () => {
  const pr = project("grove");
  expect(await pr.scan([{ name: session, cli: "codex" }])).toEqual({ sent: 1, failed: 0 });
  expect(await pr.stored()).toEqual([[0, first.text]]);
  expect(existsSync(pr.turns)).toBe(true);
});

it("leaves an unseen file alone when the project scan failed", async () => {
  const pr = project("farm");
  expect(await pr.scan([], { scanned: [] })).toEqual({ sent: 0, failed: 0 });
  expect(existsSync(pr.turns)).toBe(true);
});

it("recognizes only plain Codex turns filenames with a session name", () => {
  expect(codexTurnsSession(codexTurnsFile("", session))).toBe(session);
  expect(codexTurnsSession(codexAsideFile("", session, "123"))).toBeNull();
  expect(codexTurnsSession(codexDraftFile("", session))).toBeNull();
  expect(codexTurnsSession(".codex.turns.jsonl")).toBeNull();
});
