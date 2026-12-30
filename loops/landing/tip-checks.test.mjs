// The checks of a tip that no CI tier makes, on values: each refusal with its cause and exit, what is
// read in place of a run, and the sync a tip that lacks the trunk gets first. The program and its
// lease are land-queue-tooling.test.mjs's and land-tooling-record.test.mjs's.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { promptRun, promptTests } from "./prompt-run.ts";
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

describe("the short run of prompts' words (RISA-6000)", () => {
  const PROMPT = "loops/roles/words/tidy.md";
  const GUARD = "loops/shared/prompt-text.test.mjs";

  it("is the tests that read the words: the guards, those naming the file and those of a prompt", () => {
    const tests = [
      { file: GUARD, text: "" },
      { file: "loops/sessions/role-prompts.test.mjs", text: "" },
      { file: "loops/a.test.mjs", text: 'readFileSync(join(LOOPS, "roles/words/tidy.md"))' },
      { file: "loops/b.test.mjs", text: "" },
      { file: "loops/review/code-brief.test.mjs", text: "" },
    ];
    const READER = 'wordsAt(new URL("./words.md", import.meta.url))';
    const modules = [
      { file: "release/ship.ts", text: READER },
      { file: "loops/review/brief-words.ts", text: READER },
    ];
    const ship = { file: "release/ship-changelog.test.mjs", text: 'import { draft } from "./ship.ts";' };
    const picked = (...changed) => promptTests(changed, [...tests, ship], modules);
    expect(picked("loops/review/words.md")).toContain("loops/review/code-brief.test.mjs");
    expect(picked("loops/review/words.md")).not.toContain(ship.file);
    expect(picked("release/words.md")).toContain(ship.file);
    expect(picked(PROMPT)).toEqual(["loops/a.test.mjs", "loops/sessions/role-prompts.test.mjs", GUARD]);
    // The docs beside the words bring their own guards; docs alone need none of this run.
    const docs = { file: "loops/roles/docs.test.mjs", text: "" };
    expect(promptTests([PROMPT, "loops/docs/loop.md"], [docs], [])).toEqual([docs.file]);
    expect(picked("docs/x.md")).toEqual([]);
  });

  it("is for a diff of words and docs alone, where the project runs a file and has such a test", () => {
    const repo = testTempDir("prompt-run-");
    runShort("git", ["init", "-q", repo]);
    expect(promptRun([PROMPT], repo, "run")).toBe(null);
    mkdirSync(join(repo, "loops/shared"), { recursive: true });
    writeFileSync(join(repo, GUARD), "");
    writeFileSync(join(repo, "loops/shared/prompt-$(x).test.mjs"), "");
    runShort("git", ["-C", repo, "add", "-A"]);
    const quoted = "'loops/shared/prompt-$(x).test.mjs'";
    expect(promptRun([PROMPT, "docs/x.md"], repo, "run")).toBe(`run ${quoted} ${GUARD}`);
    for (const [diff, testFile] of [
      [[PROMPT, "loops/a.ts"], "run"],
      [["docs/x.md"], "run"],
      [[PROMPT], undefined],
    ])
      expect(promptRun(diff, repo, testFile)).toBe(null);
  });
});

describe("the tooling gate", () => {
  const facts = (over = {}) => ({
    ...{ branch: "prd/x", tip: TIP, trunk: "main", worktree: "/w/x", synced: false },
    changed: () => ["loops/a.sh", "docs/a.md"],
    tooling: vi.fn(() => true),
    command: () => "pnpm tools",
    prompts: () => false,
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
    // A quick check picks its own tests, not all that read a prompt's words (RISA-6000).
    const quick = { checkedLine: () => `${TIP} quick trunk` };
    expect((await toolingGate(facts(quick))).values.checkline).toContain("not run again");
    const words = facts({ ...quick, prompts: () => true });
    await toolingGate(words);
    expect(words.run).toHaveBeenCalledTimes(1);
    const capped = facts({ checkedLine: () => `${TIP} full --capped`, ranLine: () => "t capped pnpm tools" });
    await toolingGate(capped);
    expect(capped.run).toHaveBeenCalledTimes(1);
  });
});
