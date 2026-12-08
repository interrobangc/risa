// The rerun log (slice-redo.ts) and slice-session.ts redo in a throwaway repo: a plan with
// Sonnet and Opus slices, slice worktrees cut from prd/t, and a stub claude standing in for
// the headless session runner (it logs each call, so the stop shows).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { stubHookConfig } from "../config-fixture.mjs";
import { recordRedo, redoCount, redoModel, redoPath, RedoRefusal, sonnetTokens } from "./slice-redo.ts";
import { weightedTokens } from "../cost/token-price.ts";
import { BASE, scaledWait } from "../test-limits.mjs";
import { tempDir } from "../test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const LAUNCHER = new URL("./slice-session.ts", import.meta.url).pathname;

describe("the rerun log", () => {
  it("records a rerun once per slice, answers opus for it, and counts lines", () => {
    const main = tempDir("slice-redo-log-");
    const env = { RISA_WATCH_DIR: "" };
    expect(redoModel(main, "t", 2, env)).toBeNull();
    const rows = [{ line: "slice 2", model: "claude-sonnet-5-5", input: 100, output: 10 }];
    recordRedo(main, "t", 2, "check-failed-twice", { env, rows });
    expect(redoModel(main, "t", 2, env)).toBe("opus");
    expect(redoModel(main, "t", 3, env)).toBeNull();
    expect(() => recordRedo(main, "t", 2, "code-blocker", { env, rows })).toThrow(RedoRefusal);
    recordRedo(main, "t", 3, "code-blocker", { env, rows: [] });
    expect(redoCount(main, "t", env)).toBe(2);
    const lines = readFileSync(redoPath(main, "t", env), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ slice: 2, from: "sonnet", to: "opus", why: "check-failed-twice" });
    expect(lines[0].tokens).toBe(Math.round(weightedTokens(rows[0])));
    expect(lines[1]).toMatchObject({ slice: 3, why: "code-blocker", tokens: 0 });
  });

  it("a line's tokens sum only the Sonnet rows assigned to that slice", () => {
    const sonnet2 = {
      line: "slice 2",
      model: "claude-sonnet-5-5",
      input: 1000,
      output: 200,
      cacheRead: 5000,
    };
    const sub2 = { line: "slice 2", model: "claude-sonnet-5", output: 300, cacheWrite: 400 };
    const rows = [
      sonnet2,
      sub2,
      { line: "slice 2", model: "claude-opus-5-5", input: 9000 },
      { line: "slice 12", model: "claude-sonnet-5-5", input: 7000 },
      { line: "orchestration", model: "claude-sonnet-5-5", input: 8000 },
    ];
    expect(sonnetTokens(rows, 2)).toBe(Math.round(weightedTokens(sonnet2) + weightedTokens(sub2)));
  });
});

const PLAN = `# Plan: T

## Slice 2: Second

Stack: no · Reads: none · Tests: unit · Model: sonnet

## Slice 3: Third

Stack: no · Reads: none · Tests: unit

## Slice 4: Fourth

Stack: no · Reads: none · Tests: unit · Model: sonnet
`;

// The stub claude: logs its arguments; `stop` succeeds.
const STUB = `#!/usr/bin/env node
require("fs").appendFileSync(process.env.STUB_CALLS, JSON.stringify(process.argv.slice(2)) + "\\n");
`;

describe("slice-session.ts redo", () => {
  /** @type {string} */ let main;
  /** @type {string} */ let calls;
  /** @type {import("node:child_process").ChildProcess} */ let sleeper;
  /** @type {NodeJS.ProcessEnv} */ let env;
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) =>
    execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const launcher = (/** @type {string[]} */ args) => {
    const r = spawnSync("node", [LAUNCHER, ...args], { cwd: main, env, encoding: "utf8" });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const modelOf = (/** @type {string} */ n) =>
    spawnSync(
      "node",
      [
        "--input-type=module",
        "-e",
        `import { modelOf } from ${JSON.stringify(LAUNCHER)}; console.log(modelOf(${JSON.stringify(main)}, ${JSON.stringify(main)}, "t", "${n}"));`,
      ],
      { cwd: main, env, encoding: "utf8" },
    ).stdout.trim();
  const cut = (/** @type {string} */ n) => {
    const wt = join(main, ".loops", `t-${n}`);
    git(main, "worktree", "add", "-q", "-b", `slice/t/${n}`, wt, "prd/t");
    return wt;
  };
  const refs = () => git(main, "for-each-ref", "--format=%(refname)");

  beforeAll(() => {
    const root = realpathSync(tempDir("slice-redo-test-"));
    main = join(root, "repo");
    calls = join(root, "calls");
    const stub = join(root, "claude-stub");
    writeFileSync(stub, STUB);
    chmodSync(stub, 0o755);
    mkdirSync(join(root, "projects"));
    sleeper = spawn("sleep", ["600"], { stdio: "ignore" });
    env = {
      ...process.env,
      RISA_MAIN: main,
      RISA_SESSIONS_DIR: "",
      RISA_WATCH_DIR: "",
      RISA_CLAUDE_PROJECTS: join(root, "projects"),
      RISA_CLAUDE_BIN: stub,
      STUB_CALLS: calls,
    };
    for (const k of ["RISA_CONFIG_FOUND", "CLAUDE_CONFIG_DIR"]) delete env[k];
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    env.RISA_CONFIG = stubHookConfig(main);
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    writeFileSync(join(main, "base.txt"), "base\n");
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    git(main, "checkout", "-q", "-b", "prd/t");
    mkdirSync(join(main, "plans"));
    writeFileSync(join(main, "plans/t-plan.md"), PLAN);
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "docs(t): plan");
  });
  afterAll(() => {
    sleeper?.kill();
  });

  it("on a sonnet slice keeps its work under the tag, removes worktree and branch, and modelOf turns opus", () => {
    const wt = cut("2");
    writeFileSync(join(wt, "two.txt"), "committed\n");
    git(wt, "add", "two.txt");
    git(wt, "commit", "-q", "-m", "feat(t): two");
    writeFileSync(join(wt, "two.txt"), "uncommitted\n");
    // Its headless session, live: the redo stops it.
    mkdirSync(join(main, ".loops/.sessions"), { recursive: true });
    writeFileSync(
      join(main, ".loops/.sessions/slice-t-2.json"),
      JSON.stringify({ kind: "slice", topic: "t", headless: "true", bgId: "abcd1234", pid: sleeper.pid }),
    );
    expect(modelOf("2")).toBe("sonnet");
    const r = launcher(["redo", "t", "2", "check-failed-twice"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("sonnet-attempt/t/2");
    expect(readFileSync(calls, "utf8")).toContain('["stop","abcd1234"]');
    expect(existsSync(wt)).toBe(false);
    expect(refs()).not.toContain("refs/heads/slice/t/2");
    expect(git(main, "show", "sonnet-attempt/t/2:two.txt")).toBe("uncommitted");
    expect(git(main, "show", "sonnet-attempt/t/2~1:two.txt")).toBe("committed");
    expect(modelOf("2")).toBe("opus");
    expect(redoCount(main, "t", env)).toBe(1);
    // Already rerun: nothing to rerun.
    expect(launcher(["redo", "t", "2", "code-blocker"]).status).toBe(3);
    expect(redoCount(main, "t", env)).toBe(1);
  });

  it("on a merged sonnet slice reverts its merges on prd/t in one commit", () => {
    const wt = cut("4");
    writeFileSync(join(wt, "four.txt"), "four\n");
    git(wt, "add", "four.txt");
    git(wt, "commit", "-q", "-m", "feat(t): four");
    git(main, "merge", "-q", "--no-ff", "-m", "feat(t): adds four (slice 4, RISA-1)", "slice/t/4");
    writeFileSync(join(wt, "four.txt"), "four, fixed\n");
    git(wt, "commit", "-q", "-am", "fix(t): four");
    git(main, "merge", "-q", "--no-ff", "-m", "fix(t): four fixed (slice 4, RISA-1)", "slice/t/4");
    const before = git(main, "rev-parse", "HEAD");
    const r = launcher(["redo", "t", "4", "code-blocker"]);
    expect(r.status, r.out).toBe(0);
    expect(git(main, "rev-list", `${before}..prd/t`).split("\n")).toHaveLength(1);
    expect(git(main, "log", "-1", "--format=%s", "prd/t")).toBe("revert(t): slice 4 reruns on opus");
    expect(existsSync(join(main, "four.txt"))).toBe(false);
    expect(git(main, "diff", "--stat", "dev", "prd/t", "--", ".", ":!plans")).toBe("");
    expect(git(main, "show", "sonnet-attempt/t/4:four.txt")).toBe("four, fixed");
    expect(existsSync(wt)).toBe(false);
  });

  it("on an Opus slice exits 3 and changes nothing", () => {
    const wt = cut("3");
    writeFileSync(join(wt, "three.txt"), "three\n");
    const before = { refs: refs(), count: redoCount(main, "t", env), head: git(main, "rev-parse", "prd/t") };
    const r = launcher(["redo", "t", "3", "code-blocker"]);
    expect(r.status, r.out).toBe(3);
    expect(r.out).toMatch(/nothing to rerun/);
    expect(refs()).toBe(before.refs);
    expect(redoCount(main, "t", env)).toBe(before.count);
    expect(git(main, "rev-parse", "prd/t")).toBe(before.head);
    expect(readFileSync(join(wt, "three.txt"), "utf8")).toBe("three\n");
    expect(modelOf("3")).toBe("opus");
  });
});
