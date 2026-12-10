// The waits part of `risa status` (commands/status-extra.mjs watchesPart, RISA-1708): one line
// per live wait, from fictional job records; no runner, dispatcher or real .loops.
// Tests the status part ./cli.ts prints (commands/status-extra.mjs).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PARTS, watchesPart } from "./commands/status-extra.mjs";
import { testTempDir } from "./test-support/test-temp.mjs";

const NOW = Date.parse("2026-06-01T12:00:00Z");
const ago = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();

/** A fictional wait record. @param {string} id @param {string} state @param {object} [watch] */
const wait = (id, state, watch = {}) => ({
  id,
  state,
  started: ago(42),
  watch: { condition: "commit:SAMPLE-12", tell: "orchestrator:alpha", note: "", since: "abc123", ...watch },
});

describe("the waits part", () => {
  it("lists each live wait with its id, condition, role and age, and marks a lost one restarting", () => {
    const records = [
      wait("w-run", "running"),
      wait("w-lost", "lost", { condition: "time:2026-06-01T13:00:00.000Z", tell: "backlog" }),
      wait("w-done", "done"),
      wait("w-failed", "failed"),
      wait("w-stopping", "running", { stopAsked: ago(1) }),
      wait("w-stopped-lost", "lost", { stopAsked: ago(1) }),
      { id: "plain", state: "running", started: ago(5), label: "a plain job" },
    ];
    const out = watchesPart({ records, stateOf: (r) => r.state, now: NOW });
    const lines = out.trimEnd().split("\n").slice(1);
    expect(lines).toHaveLength(2);
    const run = lines.find((l) => l.startsWith("w-run"));
    const lost = lines.find((l) => l.startsWith("w-lost"));
    expect(run?.split(/\s+/)).toEqual(["w-run", "commit:SAMPLE-12", "orchestrator:alpha", "42m"]);
    expect(lost?.split(/\s+/)).toEqual([
      "w-lost",
      "time:2026-06-01T13:00:00.000Z",
      "backlog",
      "42m",
      "restarting",
    ]);
  });

  it("is empty, heading and all, with no live wait", () => {
    expect(watchesPart({ records: [], stateOf: () => "running", now: NOW })).toBe("");
    expect(watchesPart({ records: [wait("w-done", "done")], stateOf: (r) => r.state, now: NOW })).toBe("");
  });

  it("comes right after the workers part and reads the jobs folder beside the sessions folder", () => {
    expect(Object.keys(PARTS).indexOf("watches")).toBe(Object.keys(PARTS).indexOf("workers") + 1);
    const loops = testTempDir("status-watches-");
    const sessions = join(loops, ".sessions");
    const jobs = join(loops, ".jobs");
    mkdirSync(sessions);
    mkdirSync(jobs);
    // A runner that is this test's own process reads as alive: the wait is running.
    const rec = { ...wait("w-here", "running"), runnerPid: process.pid, started: new Date().toISOString() };
    writeFileSync(join(jobs, "w-here.json"), JSON.stringify(rec));
    const env = { RISA_SESSIONS_DIR: sessions };
    expect(PARTS.watches(env)).toMatch(/^w-here +commit:SAMPLE-12 +orchestrator:alpha +\d+s$/m);
  });
});
