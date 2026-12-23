// The watch's files (watch-state.ts): the state after a reading, and what the dispatcher asks of it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { lastWatch, nextState, writeMark, writeState } from "./watch-state.ts";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const M = 60_000;
const at = (min) => new Date(NOW - min * M).toISOString();

describe("the state after a reading", () => {
  it("keeps a pending action's first time and raises a finding once", () => {
    const d = { workers: [{ n: "4", action: "nudge" }], finding: { key: "4,5@x", raised: false } };
    const first = nextState(null, d, NOW - M, null, { raise: true });
    expect(first.actions).toEqual({ 4: { action: "nudge", since: at(1) } });
    expect(first.findings).toEqual(["4,5@x"]);
    const again = nextState(first, d, NOW, null);
    expect(again.actions[4].since).toBe(at(1));
    expect(nextState(again, { workers: [], finding: null }, NOW, null).actions).toEqual({});
  });
});

describe("what the watch last said of a topic", () => {
  it("is each pending action with its since, and every mark's slice and time", () => {
    const dir = testTempDir("watch-state-");
    writeState(dir, "shelf", { actions: { 2: { action: "nudge", since: at(9) } }, findings: [] });
    writeMark(dir, "shelf", { slice: "2", mark: "nudged", at: at(3) });
    // A half-written line, and a mark only a later release knows: the second is one all the same.
    const file = join(dir, "shelf", "marks.jsonl");
    writeFileSync(file, `{"slice":"1","ma\n{"slice":3,"mark":"praised","at":"${at(2)}"}\n`, { flag: "a" });
    const unreadable = vi.fn();
    expect(lastWatch(dir, "shelf", unreadable)).toEqual({
      actions: { 2: { action: "nudge", since: at(9) } },
      marks: [
        { slice: "2", at: at(3) },
        { slice: "3", at: at(2) },
      ],
    });
    expect(lastWatch(dir, "none", unreadable)).toEqual({ actions: {}, marks: [] });
    expect(unreadable).not.toHaveBeenCalled();
  });

  it("tells of a file it can't read, which reads as none", () => {
    const dir = testTempDir("watch-state-bad-");
    mkdirSync(join(dir, "shelf", "marks.jsonl"), { recursive: true });
    writeFileSync(join(dir, "shelf", "state.json"), "{");
    const unreadable = vi.fn();
    expect(lastWatch(dir, "shelf", unreadable)).toEqual({ actions: {}, marks: [] });
    expect(unreadable.mock.calls.map(([file]) => file.split("/").pop())).toEqual([
      "state.json",
      "marks.jsonl",
    ]);
  });
});
