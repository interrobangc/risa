// The checks of a tip that no CI tier makes, on values: each refusal with its cause and exit, what is
// read in place of a run, and the sync a tip that lacks the trunk gets first. The program and its
// lease are land-queue-tooling.test.mjs's and land-tooling-record.test.mjs's.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { landCheck } from "./land-check-acts.ts";
import { checkRecord, contextChecks, contextGate, recordLine, runRecord, toolingGate } from "./tip-checks.ts";

const TIP = "abcdef0123456789";
const OK = { ok: true, out: "fine" };
const RED = { ok: false, out: "bad" };

describe("the context gate", () => {
  const gate = (over = {}) =>
    contextGate({
      ...{ branch: "prd/x", tip: TIP, worktree: "/w/x", hasReader: true },
      ...{ ready: () => true, check: () => OK, format: () => OK, say: () => {}, warn: () => {} },
      ...over,
    });
  it("passes a map that reads and is formatted, and a repo with no reader", () => {
    expect(gate()).toEqual({
      outcome: "go",
      values: { checkline: "context check passed on abcdef0 (fine); format ok" },
    });
    expect(gate({ format: () => null }).values.checkline).toBe("context check passed on abcdef0 (fine)");
    expect(gate({ hasReader: false, ready: () => false })).toEqual({ outcome: "go" });
  });
  it.each([
    ["no worktree at the tip", { ready: () => false }, 1, "isn't there, at abcdef0 and clean"],
    ["a map that doesn't read", { check: () => RED }, 5, "fails the context check"],
    ["a map out of format", { format: () => RED }, 5, "fails the format check"],
  ])("refuses %s", (_, over, exit, why) => {
    expect(gate(over)).toMatchObject({
      outcome: "refuse",
      cause: "ci",
      exit,
      why: expect.stringContaining(why),
    });
  });
});

describe("the project's own check on a plain land (RISA-4968)", () => {
  const event = (over = {}) => ({
    ...{ kind: "land-check", branch: "prd/x", check: "landCheck", attempt: 1, tip: TIP, result: "passed" },
    ...over,
  });
  /** landCheck on OVER: its answer, and what it ran and recorded. */
  const checked = async (over = {}) => {
    const did = { runs: 0, recorded: [] };
    const answer = await landCheck({
      ...{ branch: "prd/x", worktree: "/w/x", force: false, ran: false },
      ...{ set: () => true, tip: () => TIP, events: () => [], keep: () => "/logs/landCheck.log" },
      git: (...a) => (a[0] === "rev-parse" ? TIP : ""),
      run: async () => (did.runs++, { status: 0, ok: true, out: "", err: "" }),
      record: (fields) => void did.recorded.push(fields),
      say: () => {},
      ...over,
    });
    return { answer, ...did };
  };
  const line = (r) => r.answer.values?.land_check;

  it("runs on the tip, and records what it came to", async () => {
    const r = await checked();
    expect(line(r)).toContain("passed on abcdef0");
    expect(r.recorded).toMatchObject([{ branch: "prd/x", tip: TIP, check: "landCheck", result: "passed" }]);
  });

  it("isn't run where the project has none, on --force, after check-and-land's own, or on a tip it passed on", async () => {
    const [none, force, ran, before] = [
      await checked({ set: () => false }),
      await checked({ force: true }),
      await checked({ ran: true }),
      await checked({ events: () => [event({ result: "failed" }), event()] }),
    ];
    expect([none, force, ran, before].map((r) => [r.answer.outcome, r.runs])).toEqual(
      Array(4).fill(["go", 0]),
    );
    expect(line(none)).toBe("");
    expect(line(force)).toContain("--force");
  });

  it.each([
    ["another tip", event({ tip: "0123456" })],
    ["another branch", event({ branch: "prd/y" })],
    ["another check", event({ check: "code review" })],
    ["a run that failed since", event({ result: "failed" })],
  ])("runs again beside a pass that doesn't count: %s", async (_, last) => {
    const old = last.result === "failed" ? [event()] : [];
    expect((await checked({ events: () => [...old, last] })).runs).toBe(1);
  });

  it.each([
    ["a failure", { status: 3, ok: false, out: "", err: "" }, "exit 3"],
    ["its time run out", { status: 124, ok: false, out: "", err: "", timedOut: true }, "still running"],
  ])("refuses on %s", async (_, result, why) => {
    const r = await checked({ run: async () => result });
    expect(r.answer).toMatchObject({ outcome: "refuse", cause: "ci", why: expect.stringContaining(why) });
    expect(r.recorded).toMatchObject([{ result: "failed" }]);
  });

  it.each([
    ["isn't there", { "rev-parse": null }],
    ["is on another commit", { "rev-parse": "0123456789" }],
    ["has changes", { status: " M a.ts" }],
    ["git can't read", { status: null }],
  ])("refuses, unrun, a worktree that %s", async (_, says) => {
    const git = (word) => (word in says ? says[word] : word === "rev-parse" ? TIP : "");
    const r = await checked({ git });
    expect(r.answer).toMatchObject({ outcome: "refuse", cause: "precondition" });
    expect([r.runs, r.recorded]).toEqual([0, []]);
  });

  it("refuses a hook that passed and changed the worktree", async () => {
    let ran = false;
    const r = await checked({
      run: async () => ((ran = true), { status: 0, ok: true, out: "", err: "" }),
      git: (word) => (word === "rev-parse" ? TIP : ran ? " M a.ts" : ""),
    });
    expect(r.answer).toMatchObject({ outcome: "refuse", why: expect.stringContaining("a.ts") });
    expect(r.recorded).toMatchObject([{ result: "failed" }]);
  });
});

it("a tip cut before the map's format check lands on the context check alone (RISA-2449)", () => {
  const main = testTempDir("tip-checks-");
  const git = (...a) => {
    const r = runShort("git", ["-C", main, ...a], { encoding: "utf8", limit: 60 });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return String(r.stdout).trim();
  };
  mkdirSync(join(main, "loops"));
  writeFileSync(join(main, "loops", "context-map.ts"), 'console.log("contexts: stub");\n');
  git("init", "-q", "-b", "dev");
  git("add", "-A");
  git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "the reader alone");
  const tip = git("rev-parse", "HEAD");
  const at = { branch: "prd/x", tip, base: "dev", main, loops: "", worktree: main };
  expect(contextChecks({ ...at, ref: "dev", home: main, synced: false })).toEqual({
    outcome: "go",
    values: { checkline: `context check passed on ${tip.slice(0, 7)} (contexts: stub)` },
  });
});

const record = (over = {}) => ({
  tip: TIP,
  sameTree: () => false,
  holdsTrunk: () => true,
  isTrunk: (sha) => sha === "trunk",
  mergedSince: () => false,
  ...over,
});

describe("a check recorded for the tip", () => {
  it.each([
    ["a full check of the tip", `${TIP} full trunk`, {}, "read"],
    ["a full check of its tree, on another commit", "other full trunk", { sameTree: () => true }, "read"],
    ["a quick check from the trunk it holds", `${TIP} quick trunk`, {}, "read"],
    ["a capped full check", `${TIP} full --capped`, {}, "capped"],
    ["a capped quick check", `${TIP} quick trunk --capped`, {}, "capped"],
    ["another commit's", "other full trunk", {}, undefined],
    ["another commit's quick check of its tree", "other quick trunk", { sameTree: () => true }, undefined],
    ["a quick check from elsewhere", `${TIP} quick other`, {}, undefined],
    [
      "a quick check on a tip that lacks the trunk",
      `${TIP} quick trunk`,
      { holdsTrunk: () => false },
      undefined,
    ],
    ["a quick check with a merge since", `${TIP} quick trunk`, { mergedSince: () => true }, undefined],
    ["a quick check, merges since unread", `${TIP} quick trunk`, { mergedSince: () => null }, undefined],
    ["none", "", {}, undefined],
  ])("%s", (_, line, over, says) => {
    expect(checkRecord(line, record(over))?.says).toBe(says);
  });
  it("a record that is there but can't be read is none, and said", () => {
    const warn = vi.fn();
    const folder = testTempDir("tip-record-");
    expect(recordLine(folder, warn)).toBe("");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`${folder} can't be read`));
    warn.mockClear();
    expect(recordLine(`${folder}/none`, warn)).toBe("");
    expect(warn).not.toHaveBeenCalled();
  });
  it("a tooling run counts on the same tree and command, passed", () => {
    expect(runRecord("t pass pnpm  test", "t", "pnpm  test")).toBe("pass");
    expect(runRecord("t capped pnpm test", "t", "pnpm test")).toBe("capped");
    for (const line of ["t fail pnpm test", "u pass pnpm test", "t pass other", ""])
      expect(runRecord(line, "t", "pnpm test")).toBeNull();
  });
});

describe("the tooling gate", () => {
  const facts = (over = {}) => ({
    ...{ branch: "prd/x", tip: TIP, trunk: "main", worktree: "/w/x", synced: false },
    changed: () => ["loops/a.sh", "docs/a.md"],
    tooling: vi.fn(() => true),
    command: () => "pnpm tools",
    ready: () => true,
    record: record(),
    checkedLine: () => "",
    ranLine: () => "",
    tree: () => "t",
    run: vi.fn(async () => ({ code: 0, tail: "", seconds: 3 })),
    log: vi.fn(),
    still: () => true,
    say: vi.fn(),
    warn: vi.fn(),
    ...over,
  });
  const ran = (code) => ({ run: async () => ({ code, tail: "its end", seconds: 3 }) });

  it.each([
    ["changed files unread", { changed: () => null }, "ci", 1, "couldn't read prd/x's changed files"],
    ["a check plan that can't say", { tooling: () => null }, "ci", 1, "check-plan.mjs couldn't read"],
    ["no command", { command: () => null }, "ci", 1, "neither commands.toolingTests nor"],
    ["no worktree at the tip", { ready: () => false }, "ci", 1, "isn't there, at abcdef0"],
    ["red tests", ran(1), "ci", 5, "failed on abcdef0 (exit 1)"],
    ["no lease", ran(75), "ci", 75, "no check lease came free"],
    ["a tip that moved", { still: () => false }, "tip-moved", 1, "tip moved during"],
  ])("refuses on %s", async (_, over, cause, exit, why) => {
    expect(await toolingGate(facts(over))).toMatchObject({
      outcome: "refuse",
      cause,
      exit,
      why: expect.stringContaining(why),
    });
  });

  it("runs the tests once on a tooling change, logged", async () => {
    const f = facts();
    expect((await toolingGate(f)).values.checkline).toBe("tooling tests (`pnpm tools`) passed on abcdef0");
    expect(f.tooling).toHaveBeenCalledWith(["loops/a.sh"]);
    expect(f.log.mock.calls).toEqual([[0, 3]]);
  });

  it("runs nothing for docs, or for a change that isn't tooling", async () => {
    for (const over of [{ changed: () => ["docs/a.md"] }, { tooling: () => false }]) {
      const f = facts(over);
      expect(await toolingGate(f)).toEqual({ outcome: "go" });
      expect(f.run).not.toHaveBeenCalled();
    }
  });

  it("asks for a sync on a tip that lacks the trunk, once, whatever pass it has recorded (RISA-2813)", async () => {
    const lacks = { record: record({ holdsTrunk: () => false }) };
    for (const pass of [
      {},
      { checkedLine: () => `${TIP} full trunk` },
      { checkedLine: () => `${TIP} quick trunk hand-off` },
      { ranLine: () => "t pass pnpm tools" },
    ]) {
      const f = facts({ ...lacks, ...pass });
      expect(await toolingGate(f)).toMatchObject({ outcome: "sync" });
      expect(f.log).not.toHaveBeenCalled();
    }
    const changed = vi.fn();
    expect((await toolingGate(facts({ ...lacks, synced: true, changed }))).outcome).toBe("go");
    expect(changed).not.toHaveBeenCalled();
  });

  it("runs the tests when git can't say whether a merge came since the recorded check", async () => {
    const run = vi.fn(async () => ({ code: 0, tail: "", seconds: 1 }));
    const unread = {
      checkedLine: () => `${TIP} quick trunk`,
      record: record({ mergedSince: () => null }),
      run,
    };
    expect((await toolingGate(facts(unread))).outcome).toBe("go");
    expect(run).toHaveBeenCalledOnce();
  });

  it("reads no record of a worktree that is gone", async () => {
    const read = { checkedLine: vi.fn(() => ""), ranLine: vi.fn(() => "") };
    expect((await toolingGate(facts({ ...read, ready: () => false }))).outcome).toBe("refuse");
    expect(read.checkedLine).not.toHaveBeenCalled();
    expect(read.ranLine).not.toHaveBeenCalled();
  });

  it("reads a passing check or run of the tip in place of one, and runs past a capped one", async () => {
    for (const [over, mode] of [
      [{ checkedLine: () => `${TIP} full trunk` }, "full"],
      [{ ranLine: () => "t pass pnpm tools" }, "tooling-run"],
    ]) {
      const f = facts(over);
      expect((await toolingGate(f)).values.checkline).toContain("not run again");
      expect(f.log.mock.calls).toEqual([[0, 0, mode]]);
      expect(f.run).not.toHaveBeenCalled();
    }
    const capped = facts({ checkedLine: () => `${TIP} full --capped`, ranLine: () => "t capped pnpm tools" });
    await toolingGate(capped);
    expect(capped.run).toHaveBeenCalledTimes(1);
  });
});
