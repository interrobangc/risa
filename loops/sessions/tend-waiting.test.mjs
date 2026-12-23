// Sessions stuck on the user (sessions/tend-waiting.ts, RISA-2524): waitingSessions over a
// temp sessions folder and its heartbeat records, waitingItems over fictional rows, and
// tendPlan carrying them as the tender's to-coordinator and to-user items.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tendPlan } from "./tend-plan.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { waitingItems, waitingSessions } from "./tend-waiting.ts";

const LIVE = 4242;
const NOW = Date.parse("2026-12-07T08:00:00Z");
const at = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();

describe("waitingSessions", () => {
  it("lists live sessions whose own heartbeat holds a waitingAt, oldest first", () => {
    const loops = testTempDir("tend-waiting-");
    const sessions = join(loops, ".sessions");
    mkdirSync(sessions);
    const session = (/** @type {string} */ name, /** @type {number} */ pid) =>
      writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ pid, kind: "prd", started: at(600) }));
    const beat = (/** @type {string} */ name, /** @type {string} */ file, /** @type {any} */ record) => {
      mkdirSync(join(loops, ".heartbeat", name), { recursive: true });
      writeFileSync(join(loops, ".heartbeat", name, file), JSON.stringify(record));
    };
    session("prd-late", LIVE);
    session("prd-early", LIVE);
    session("prd-working", LIVE);
    session("prd-gone", 99_999_999);
    beat("prd-late", "session.json", { pid: LIVE, waitingAt: at(10) });
    beat("prd-early", "session.json", { pid: LIVE, waitingAt: at(480) });
    beat("prd-working", "session.json", { pid: LIVE, waitingAt: null, busyAt: at(1) });
    beat("prd-gone", "session.json", { pid: 99_999_999, waitingAt: at(30) });
    // A subagent's own record is not the session's.
    beat("prd-working", "agent-a.json", { pid: LIVE, agent: "a", waitingAt: at(20) });
    const proc = (/** @type {number} */ pid) => (pid === LIVE ? { startedMs: Date.parse(at(600)) } : null);
    expect(waitingSessions(sessions, { now: NOW, proc })).toEqual([
      { session: "prd-early", since: at(480) },
      { session: "prd-late", since: at(10) },
    ]);
    expect(waitingSessions(join(loops, "none"), { now: NOW, proc })).toEqual([]);
    // Given gather's live records (RISA-2528), it probes nothing and finds the same sessions.
    const live = ["prd-late", "prd-early", "prd-working"].map((name) => ({ name, record: { pid: LIVE } }));
    const probed = [];
    const counting = (/** @type {number} */ pid) => (probed.push(pid), proc(pid));
    expect(waitingSessions(sessions, { now: NOW, proc: counting, live })).toEqual(
      waitingSessions(sessions, { now: NOW, proc }),
    );
    expect(probed).toEqual([]);
  });

  it("reads a moved headless session's heartbeat under the pid the daemon runs it at (RISA-3357)", () => {
    const loops = testTempDir("tend-waiting-moved-");
    const sessions = join(loops, ".sessions");
    mkdirSync(sessions);
    const OLD = 99_999_990;
    const MOVED = 5151;
    const OTHER = 6262;
    const record = (/** @type {string} */ name, /** @type {any} */ r) =>
      writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ kind: "prd", started: at(600), ...r }));
    const beat = (/** @type {string} */ name, /** @type {any} */ r) => {
      mkdirSync(join(loops, ".heartbeat", name), { recursive: true });
      writeFileSync(join(loops, ".heartbeat", name, "session.json"), JSON.stringify(r));
    };
    record("prd-moved", { pid: OLD, headless: true, bgId: "bg-moved" });
    record("prd-stray", { pid: OLD, headless: true, bgId: "bg-stray" });
    record("prd-still", { pid: LIVE });
    beat("prd-moved", { pid: MOVED, waitingAt: at(40) });
    beat("prd-stray", { pid: OTHER, waitingAt: at(30) });
    beat("prd-still", { pid: LIVE, waitingAt: at(20) });
    const proc = (/** @type {number} */ pid) =>
      [LIVE, MOVED, OTHER].includes(pid) ? { startedMs: Date.parse(at(600)) } : null;
    /** @type {string[]} */
    const asked = [];
    const daemon = (/** @type {any} */ r) => (
      asked.push(r.bgId),
      { state: /** @type {const} */ ("live"), pid: MOVED }
    );
    expect(waitingSessions(sessions, { now: NOW, proc, daemon })).toEqual([
      { session: "prd-moved", since: at(40) },
      { session: "prd-still", since: at(20) },
    ]);
    expect(asked).toEqual(["bg-moved", "bg-stray"]);
    // Given gather's live records with the pid each is live under, the same, and no probe.
    const live = [
      { name: "prd-moved", record: { pid: OLD, headless: true }, pid: MOVED },
      { name: "prd-stray", record: { pid: OLD, headless: true }, pid: MOVED },
      { name: "prd-still", record: { pid: LIVE }, pid: LIVE },
    ];
    expect(waitingSessions(sessions, { now: NOW, proc: () => null, live })).toEqual([
      { session: "prd-moved", since: at(40) },
      { session: "prd-still", since: at(20) },
    ]);
  });
});

describe("waitingItems", () => {
  const waiting = [
    { session: "prd-early", since: at(480) },
    { session: "prd-new", since: at(2) },
  ];

  it("raises a session waiting past the limit to the coordinator, once per waitingAt", () => {
    const items = waitingItems(waiting, {}, NOW, { coordinator: true, project: "sample" });
    expect(items).toEqual([
      expect.objectContaining({
        key: `waiting:prd-early:${at(480)}`,
        step: "to-coordinator",
        session: "prd-early",
      }),
    ]);
    expect(items[0].line).toMatch(
      /^risa message sample "The tender: prd-early has waited .* since 00:00 UTC/,
    );
    // The coordinator's own wait never goes to it: it goes to the user.
    const own = waitingItems([{ session: "coordinator", since: at(30) }], {}, NOW, { coordinator: true });
    expect(own.map((i) => i.step)).toEqual(["to-user"]);
    const handed = { [`waiting:prd-early:${at(480)}`]: { mark: "handed" } };
    expect(waitingItems(waiting, handed, NOW, { coordinator: true })).toEqual([]);
  });

  it("with no coordinator, is a question to the user; tendPlan carries it", () => {
    const [item] = waitingItems(waiting, {}, NOW, { waitMin: 1 }).slice(1);
    expect(item).toMatchObject({ step: "to-user", session: "prd-new" });
    expect(item.line).toMatch(/Answer it there now, or leave it waiting\?$/);
    const plan = tendPlan({ waiting, coordinator: true, project: "sample" }, {}, NOW);
    expect(plan.map((i) => [i.key, i.step])).toEqual([[`waiting:prd-early:${at(480)}`, "to-coordinator"]]);
  });
});
