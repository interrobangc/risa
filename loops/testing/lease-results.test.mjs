// What testing tells queueing of its kinds: a run's results from a point in its log, and usual times.
// That `lease wait` and a waiting take pass them on: loops/queueing/wait-for.test.mjs, loops/lease-queue.test.mjs.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { FAILED, NONE, RECORDED, markOf, resultsOf, usualOf } from "./lease-results.ts";

/** A check log line. */
const row = (worktree, { exit = 0, secs = 42, steps = "unit:40", more = ["", "", "", ""] } = {}) =>
  ["2026-11-28T10:00:00Z", worktree, "slice/x/1", "slice", "why", secs, "1.0", "1.2", exit, 3, 90, 0, ...more, "", steps].join("\t") + "\n"; // prettier-ignore

let log;
beforeEach(() => {
  log = join(testTempDir("lease-results-"), "log");
});
const results = (kind, worktree, since) => resultsOf(kind, { log, worktree, since, main: "/repos/shop" });

describe("a check's results", () => {
  it("are the worktree's own since the mark, or all of a log that is shorter now", () => {
    expect(markOf(log)).toBe(0);
    writeFileSync(log, row("a", { exit: 1 }));
    const mark = markOf(log);
    expect(results("check", "a", mark)).toEqual({ words: "", exit: NONE });
    appendFileSync(log, row("b", { exit: 1 }) + row("a"));
    const told = results("check", "a", mark);
    expect(told.words.match(/^ {2}\S.*$/gm)).toEqual([
      '  passed: the slice check "why", 42 s, started 2026-11-28T10:00:00Z',
    ]);
    expect(results("check", "a", mark * 100).words.match(/^ {2}\S+/gm)).toEqual(["  failed", "  passed:"]);
  });

  it("say how each ended, and are no failure of the wait's", () => {
    const ended = [
      row("a", { exit: 124, more: ["unit", "", "", "budget"] }),
      row("a", { exit: 124, more: ["unit", "", "", "silence"] }),
      row("a", { exit: 125 }),
      row("a", { exit: 1, more: ["unit", "x.test.mjs", "y.test.mjs", ""] }),
    ];
    writeFileSync(log, ended.join(""));
    const { words, exit } = results("check", "a", 0);
    expect(exit).toBe(RECORDED);
    expect(words).toContain("stopped at its budget: the slice");
    expect(words).toContain("stopped at its silence (a hang): the slice");
    expect(words).toContain("a time breach (its tests passed): the slice");
    expect(words).toMatch(/failed \(exit 1\): .*; step unit; failed: x\.test\.mjs; flaky: y\.test\.mjs$/m);
  });

  it("finds the main checkout's under its folder's name, and the last one alone when asked", () => {
    writeFileSync(log, row("shop", { exit: 1 }) + row("shop") + row("a", { exit: 1 }));
    const { words } = results("check", "main", "last");
    expect(words).toContain("Its last check result, in ");
    expect(words.match(/^ {2}\S+/gm)).toEqual(["  passed:"]);
  });
});

describe("a browser run's results", () => {
  const event = (check, result, kind = "browser") =>
    JSON.stringify({ kind, check, result, worktree: "a" }) + "\n";

  it("fail when one of its checks failed or timed out, past a line cut short", () => {
    writeFileSync(log, `${event("signup", "timeout")}{"kind":"brow\n${event("login", "pass")}`);
    const { words, exit } = results("browser", "a", 0);
    expect(words.match(/^ {2}\S.*$/gm)).toEqual(["  signup: timeout", "  login: pass"]);
    expect(exit).toBe(FAILED);
    expect(results("browser", "a", "last").exit).toBe(RECORDED);
  });

  it("fail when a timing check couldn't be run (RISA-5521)", () => {
    writeFileSync(log, event("tap-speed", "not-run"));
    expect(results("browser", "a", 0).exit).toBe(FAILED);
  });

  it("are no other kind of event's", () => {
    writeFileSync(log, event("deploy", "fail", "land"));
    expect(results("browser", "a", 0).exit).toBe(NONE);
  });
});

describe("a hold's usual seconds", () => {
  it("are the median of the last 20 passing checks, or of their static steps for a typecheck", () => {
    const old = row("a", { secs: 9000 });
    const recent = Array.from({ length: 20 }, (_, i) => row("a", { secs: 100 + i, steps: `static:${i}` }));
    const text = old + recent.join("") + row("a", { exit: 1, secs: 5000 });
    expect(usualOf(text, "pnpm check")).toBe(110);
    expect(usualOf(text, "unsynced typecheck of prd/x")).toBe(10);
    expect(usualOf(row("a", { exit: 1 }), "pnpm check")).toBeNull();
  });
});
