// Which process ends for a session's name (record-target.ts), and whose wrapper it runs under (liveness.ts).
import { describe, expect, it } from "vitest";
import { wrappedAs, wrapperName } from "./liveness.ts";
import { endTarget } from "./record-target.ts";

describe("which process pnpm prd end ends (B-810)", () => {
  const STUB = { RISA_CLAUDE_BIN: "claude-stub" };
  // 10: launchd-ish; 20: session.sh prd-t; 21: its claude; 22: a shell in it; 23: a claude under that shell;
  // 30: session.sh prd-t (a reopen); 31: its claude; 40: a stray claude; 50: sleep.
  const table = new Map([
    [10, { ppid: 1, args: "launchd" }],
    [20, { ppid: 10, args: "bash /r/loops/sessions/session.sh prd-t -- x" }],
    [21, { ppid: 20, args: "claude-stub --remote-control prd-t" }],
    [22, { ppid: 21, args: "bash -c pnpm prd end prd-t" }],
    [23, { ppid: 22, args: "bash /bin/claude-stub" }],
    [30, { ppid: 10, args: "/r/loops/sessions/session.sh prd-t -- x" }],
    [31, { ppid: 30, args: "claude-stub" }],
    [40, { ppid: 10, args: "claude-stub" }],
    [50, { ppid: 10, args: "sleep 30" }],
  ]);
  const cwds = { 21: "/w", 23: "/w", 31: "/w", 40: "/elsewhere" };
  const facts = (/** @type {number[]} */ drop = [], live = true, cwd = cwds) => ({
    live,
    table: new Map([...table].filter(([p]) => !drop.includes(p))),
    env: STUB,
    cwdOf: (/** @type {number} */ p) => /** @type {Record<number, string>} */ (cwd)[p] ?? null,
  });
  const rec = (pid) => ({ pid, dir: "/w", started: "2026-11-26T00:00:00Z" });

  it("reads session.sh's name from its command line, as the command or bash's script", () => {
    expect(wrapperName("bash /r/loops/sessions/session.sh prd-t -- x")).toBe("prd-t");
    expect(wrapperName("/r/loops/sessions/session.sh plan-v")).toBe("plan-v");
    expect(wrapperName("claude-stub session.sh prd-t")).toBeNull();
    expect(wrappedAs(21, table, STUB)).toBe("prd-t");
    // A claude inside a session's shell isn't that session's claude.
    expect(wrappedAs(23, table, STUB)).toBeNull();
    expect(wrappedAs(40, table, STUB)).toBeNull();
  });

  it("ends the record's pid when it is the session's claude", () => {
    expect(endTarget("prd-t", rec(21), facts([30, 31]))).toEqual({ pid: 21, how: "record" });
    // Its wrapper gone, it is still the session's by its directory.
    const orphan = facts([30, 31]);
    orphan.table.set(21, { ppid: 1, args: "claude-stub" });
    expect(endTarget("prd-t", rec(21), orphan)).toEqual({ pid: 21, how: "record" });
  });

  it("refuses a stale pid that isn't the session's claude, and kills nothing", () => {
    expect(endTarget("prd-t", rec(50), facts([20, 21, 30, 31]))).toMatchObject({
      refuse: expect.stringMatching(/pid 50 in prd-t's record isn't its claude \(it runs sleep 30\)/),
    });
    expect(endTarget("prd-t", rec(40), facts([20, 21, 30, 31]))).toMatchObject({
      refuse: expect.stringMatching(
        /a claude neither under session.sh prd-t, nor in \/w, nor this shell's own/,
      ),
    });
    // The caller's own claude (a session ending itself) is its own, record dir or not.
    expect(endTarget("prd-t", { pid: 40 }, { ...facts([20, 21, 30, 31]), caller: 40 })).toEqual({
      pid: 40,
      how: "record",
    });
    expect(endTarget("prd-t", rec(99_999_999), facts([20, 21, 30, 31]))).toMatchObject({
      refuse: expect.stringMatching(/no such process/),
    });
  });

  it("ends the reopened session when the record still names an older pid", () => {
    expect(endTarget("prd-t", rec(50), facts([20, 21]))).toEqual({ pid: 31, how: "reopened" });
    expect(endTarget("prd-t", rec(40), facts([20, 21]))).toEqual({ pid: 31, how: "reopened" });
    // Not live by its record (a dead or reused pid): the live reopen still ends.
    expect(endTarget("prd-t", rec(46), facts([20, 21], false))).toEqual({ pid: 31, how: "reopened" });
    // One in another directory (another checkout's prd-t) isn't this record's.
    expect(endTarget("prd-t", rec(50), facts([20, 21], true, { ...cwds, 31: "/other" }))).toMatchObject({
      refuse: expect.any(String),
    });
  });

  it("refuses two live sessions under one name, and says ended when none is", () => {
    expect(endTarget("prd-t", rec(21), facts())).toMatchObject({
      refuse: expect.stringMatching(/more than one live claude \(pids 21, 31\)/),
    });
    expect(endTarget("prd-t", rec(21), facts([20, 21, 30, 31], false))).toEqual({ ended: true });
  });

  it("with twins, names the unrecorded duplicates beside a live record, and only then (RISA-1965)", () => {
    // Without the flag it still refuses, and says how to end the twin.
    expect(endTarget("prd-t", rec(21), facts())).toMatchObject({ refuse: expect.stringMatching(/--twins/) });
    expect(endTarget("prd-t", rec(21), { ...facts(), twins: true })).toEqual({
      pid: 21,
      how: "record",
      twins: [31],
    });
    // Two twins: both.
    const three = facts();
    three.table.set(60, { ppid: 10, args: "bash /r/loops/sessions/session.sh prd-t" });
    three.table.set(61, { ppid: 60, args: "claude-stub" });
    const cwdOf = (/** @type {number} */ p) => (p === 61 ? "/w" : facts().cwdOf(p));
    expect(endTarget("prd-t", rec(21), { ...three, cwdOf, twins: true })).toMatchObject({
      pid: 21,
      twins: [31, 61],
    });
    // A stale record: nothing says which of the two is the session's.
    expect(endTarget("prd-t", rec(50), { ...facts(), twins: true })).toMatchObject({
      refuse: expect.stringMatching(/more than one live claude/),
    });
    // No twin: the plain record answer.
    expect(endTarget("prd-t", rec(21), { ...facts([30, 31]), twins: true })).toEqual({
      pid: 21,
      how: "record",
    });
  });
});
