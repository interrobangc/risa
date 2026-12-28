// The rerun log and brief (redo-log.ts, redo-brief.ts) and slice-front.ts redo in a throwaway repo: a plan with
// Sonnet and Opus slices, slice worktrees cut from prd/t, and a stub claude standing in for
// the headless session runner (it logs each call, so the stop shows).
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { codeBlockerBrief } from "./redo-brief.ts";
import {
  recordRedo,
  redoBriefPath,
  redoCount,
  redoModel,
  redoPath,
  RedoRefusal,
  sonnetTokens,
} from "./redo-log.ts";
import { recordVerdict } from "../review/door.ts";
import { handoffPath } from "./handoff.ts";
import { weightedTokens } from "../usage/door.ts";
import { jsonl, reply, user } from "../usage/transcript-fixture.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, runShort, tempDir } from "../test-support/test-temp.mjs";
import { projectFolder } from "../test-support/transcripts.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

const LAUNCHER = new URL("../commands/slice-front.ts", import.meta.url).pathname;
const MODEL = new URL("./slice-model.ts", import.meta.url).pathname;

const TIP = "a".repeat(40);

/** A code review with blockers for topic t, recorded in DIR. */
const recordBlockers = (/** @type {string} */ dir, /** @type {any[]} */ findings) =>
  recordVerdict(dir, {
    kind: "code",
    verdict: "blockers",
    why: "the rerun reapplies the bug",
    topic: "t",
    tip: TIP,
    round: 1,
    findings,
  });

describe("the rerun log", () => {
  it("records a rerun once per slice, answers opus for it, and counts lines", async () => {
    const main = tempDir("slice-redo-log-");
    const env = { RISA_WATCH_DIR: "" };
    expect(redoModel(main, "t", 2, env)).toBeNull();
    const rows = [{ line: "slice 2", model: "claude-sonnet-5-5", input: 100, output: 10 }];
    await recordRedo(main, "t", 2, "check-failed-twice", { env, rows });
    expect(redoModel(main, "t", 2, env)).toBe("opus");
    expect(redoModel(main, "t", 3, env)).toBeNull();
    await expect(recordRedo(main, "t", 2, "code-blocker", { env, rows })).rejects.toThrow(RedoRefusal);
    await recordRedo(main, "t", 3, "code-blocker", { env, rows: [] });
    expect(redoCount(main, "t", env)).toBe(2);
    const lines = readFileSync(redoPath(main, "t", env), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ slice: 2, from: "sonnet", to: "opus", why: "check-failed-twice" });
    expect(lines[0].tokens).toBe(Math.round(weightedTokens(rows[0])));
    expect(lines[1]).toMatchObject({ slice: 3, why: "code-blocker", tokens: 0 });
    // A torn line is skipped and named on stderr.
    appendFileSync(redoPath(main, "t", env), '{"slice": 4, "fro\n');
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(redoCount(main, "t", env)).toBe(2);
      expect(String(err.mock.calls[0]?.[0])).toContain("redo.jsonl:3");
    } finally {
      err.mockRestore();
    }
  });

  it("reads the slice's own tokens from its logs, beside a plan worktree and another slice", async () => {
    const main = tempDir("slice-redo-logs-");
    const projects = join(main, "projects");
    const env = {
      RISA_WATCH_DIR: "",
      RISA_CLAUDE_PROJECTS: projects,
      RISA_CODEX_HOME: join(main, "codex"),
    };
    const put = (
      /** @type {string} */ worktree,
      /** @type {string} */ file,
      /** @type {string[]} */ ...l
    ) => {
      const path = join(projects, projectFolder(join(main, ".loops", worktree)), file);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, jsonl(...l));
    };
    // Every log is Sonnet's, so only its slice tells a row apart.
    const sonnet = (/** @type {string} */ id, /** @type {number} */ input) =>
      reply(id, { model: "claude-sonnet-5-5", input, output: 0, read: 0, write: 0 });
    put("t-2", "a.jsonl", user("go", "slice/t/2"), sonnet("a1", 100), reply("a2", { input: 9000 }));
    // A subagent is the slice's its description names; one that names none is not a slice's.
    put("t-2", "a/subagents/agent-x.jsonl", user("look"), sonnet("a3", 20));
    put("t-2", "a/subagents/agent-x.meta.json", JSON.stringify({ description: "t slice 2" }));
    put("t-2", "a/subagents/agent-y.jsonl", user("look"), sonnet("a4", 700));
    put("t-3", "b.jsonl", user("go", "slice/t/3"), sonnet("b1", 3000));
    put("t", "o.jsonl", user("go", "prd/t"), sonnet("o1", 40_000));
    // Planning's rows and those of a topic named plan-t are no slice's either way.
    put("plan-t", "p.jsonl", user("plan", "plan/t"), sonnet("p1", 500_000));
    put("plan-t", "own.jsonl", user("go", "prd/plan-t"), sonnet("p2", 600_000));
    put("plan-t", "own/subagents/agent-z.jsonl", user("look"), sonnet("p3", 700_000));
    put("plan-t", "own/subagents/agent-z.meta.json", JSON.stringify({ description: "plan-t slice 2" }));
    const { tokens } = await recordRedo(main, "t", 2, "code-blocker", { env });
    expect(tokens).toBe(Math.round(weightedTokens({ model: "claude-sonnet-5-5", input: 120 })));
    expect(tokens).toBeGreaterThan(0);
  });

  it("a code-blocker brief carries the latest blockers review's findings for its slice, and refuses with none", async () => {
    const main = tempDir("slice-redo-brief-");
    const env = { RISA_SKEPTIC_DIR: join(main, "skeptic") };
    await expect(codeBlockerBrief(main, "t", 3, env)).rejects.toThrow(RedoRefusal);
    recordBlockers(env.RISA_SKEPTIC_DIR, [
      { level: "blocker", where: "old.ts:1", slice: 3, what: "an older review's blocker" },
    ]);
    const review = recordBlockers(env.RISA_SKEPTIC_DIR, [
      { level: "blocker", where: "loops/a.ts:3", slice: 3, what: "the lock is taken twice" },
      { level: "follow-up", where: "loops/a.ts:9", slice: 3, what: "the retry never ends" },
      { level: "blocker", where: "loops/b.ts:4", slice: 4, what: "slice four's own fault" },
    ]);
    const { id, text } = await codeBlockerBrief(main, "t", 3, env);
    expect(id).toBe(review.id);
    expect(text).toContain(review.id);
    expect(text).toContain("the lock is taken twice");
    expect(text).toContain("the retry never ends");
    expect(text).not.toContain("slice four's own fault");
    expect(text).not.toContain("an older review's blocker");
    // A slice no finding names has nothing to fix: refused.
    await expect(codeBlockerBrief(main, "t", 5, env)).rejects.toThrow(RedoRefusal);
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

## Slice 5: Fifth

Stack: no · Reads: none · Tests: unit · Model: sonnet

## Slice 6: Sixth, in the side

Stack: no · Reads: none · Tests: unit · Model: sonnet · Repo: side
`;

// The stub claude: logs its arguments; `stop` succeeds.
const STUB = `#!/usr/bin/env node
require("fs").appendFileSync(process.env.STUB_CALLS, JSON.stringify(process.argv.slice(2)) + "\\n");
`;

describe("slice-front.ts redo", () => {
  /** @type {string} */ let main;
  /** @type {string} */ let prdDir;
  /** @type {string} */ let calls;
  /** @type {NodeJS.ProcessEnv} */ let env;
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) => {
    const r = runShort("git", ["-C", cwd, ...a], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const launcher = (/** @type {string[]} */ args, /** @type {NodeJS.ProcessEnv} */ over = {}) => {
    const r = runGroup("node", [LAUNCHER, ...args], {
      cwd: main,
      env: { ...env, ...over },
      encoding: "utf8",
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const modelOf = (/** @type {string} */ n) =>
    runGroup(
      "node",
      [
        "--input-type=module",
        "-e",
        `import { modelOf } from ${JSON.stringify(MODEL)}; console.log(modelOf(${JSON.stringify(main)}, ${JSON.stringify(prdDir)}, "t", "${n}"));`,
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
    env = {
      ...process.env,
      ...compileCache(root),
      RISA_MAIN: main,
      RISA_SESSIONS_DIR: "",
      RISA_WATCH_DIR: "",
      RISA_CLAUDE_PROJECTS: join(root, "projects"),
      RISA_CLAUDE_BIN: stub,
      STUB_CALLS: calls,
      RISA_SKEPTIC_DIR: join(root, "skeptic"),
    };
    for (const k of ["RISA_CONFIG_FOUND", "CLAUDE_CONFIG_DIR"]) delete env[k];
    git(root, "init", "-q", "-b", "dev", main);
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
    // The main checkout stays on the trunk; prd/t is the orchestrator's worktree's.
    prdDir = join(main, ".loops", "t");
    git(main, "worktree", "add", "-q", "-b", "prd/t", prdDir, "dev");
    mkdirSync(join(prdDir, "plans"));
    writeFileSync(join(prdDir, "plans/t-plan.md"), PLAN);
    git(prdDir, "add", ".");
    git(prdDir, "commit", "-q", "-m", "docs(t): plan");
    recordBlockers(/** @type {string} */ (env.RISA_SKEPTIC_DIR), [
      { level: "blocker", where: "four.txt:1", slice: 4, what: "four is wrong" },
      { level: "blocker", where: "five.txt:1", slice: 5, what: "five is wrong" },
    ]);
  });

  it("on a sonnet slice tags its work and keeps worktree and branch, drops its hand-off, and modelOf turns opus", () => {
    const wt = cut("2");
    writeFileSync(join(wt, "two.txt"), "committed\n");
    git(wt, "add", "two.txt");
    git(wt, "commit", "-q", "-m", "feat(t): two");
    writeFileSync(join(wt, "two.txt"), "uncommitted\n");
    // Its headless session's record: the redo stops it.
    mkdirSync(join(main, ".loops/.sessions"), { recursive: true });
    writeFileSync(
      join(main, ".loops/.sessions/slice-t-2.json"),
      JSON.stringify({ kind: "slice", topic: "t", headless: "true", bgId: "abcd1234", pid: process.pid }),
    );
    // The attempt's last hand-off: it must not read as the rerun's.
    const handoff = handoffPath(main, "t", 2);
    mkdirSync(join(handoff, ".."), { recursive: true });
    writeFileSync(handoff, "{}\n");
    expect(modelOf("2")).toBe("sonnet");
    const r = launcher(["redo", "t", "2", "check-failed-twice"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("sonnet-attempt/t/2");
    expect(readFileSync(calls, "utf8")).toContain('["stop","abcd1234"]');
    expect(existsSync(handoff)).toBe(false);
    // The rerun continues on the attempt: worktree and branch kept, the tag on its tip.
    expect(existsSync(wt)).toBe(true);
    expect(git(wt, "status", "--porcelain")).toBe("");
    expect(git(main, "rev-parse", "slice/t/2")).toBe(git(main, "rev-parse", "sonnet-attempt/t/2^{commit}"));
    expect(git(main, "show", "slice/t/2:two.txt")).toBe("uncommitted");
    expect(git(main, "show", "sonnet-attempt/t/2~1:two.txt")).toBe("committed");
    expect(modelOf("2")).toBe("opus");
    expect(redoCount(main, "t", env)).toBe(1);
    // Already rerun: nothing to rerun.
    expect(launcher(["redo", "t", "2", "code-blocker"]).status).toBe(3);
    expect(redoCount(main, "t", env)).toBe(1);
  });

  it("on a merged sonnet slice adds no commit to prd/t and keeps its branch", () => {
    const wt = cut("4");
    writeFileSync(join(wt, "four.txt"), "four\n");
    git(wt, "add", "four.txt");
    git(wt, "commit", "-q", "-m", "feat(t): four");
    git(prdDir, "merge", "-q", "--no-ff", "-m", "feat(t): adds four (slice 4, RISA-1)", "slice/t/4");
    writeFileSync(join(wt, "four.txt"), "four, fixed\n");
    git(wt, "commit", "-q", "-am", "fix(t): four");
    git(prdDir, "merge", "-q", "--no-ff", "-m", "fix(t): four fixed (slice 4, RISA-1)", "slice/t/4");
    const before = git(prdDir, "rev-parse", "HEAD");
    // No blockers recorded: the code-blocker rerun refuses and changes nothing.
    const kept = refs();
    const none = launcher(["redo", "t", "4", "code-blocker"], { RISA_SKEPTIC_DIR: join(main, "no-skeptic") });
    expect(none.status, none.out).toBe(1);
    expect(none.out).toMatch(/no code review with blockers/);
    expect(refs()).toBe(kept);
    expect(git(prdDir, "rev-parse", "HEAD")).toBe(before);
    expect(redoModel(main, "t", 4, env)).toBeNull();
    const r = launcher(["redo", "t", "4", "code-blocker"]);
    expect(r.status, r.out).toBe(0);
    // The rerun's brief: slice 4's blockers, which its start leads with.
    const brief = readFileSync(redoBriefPath(main, "t", 4, env), "utf8");
    expect(brief).toContain("four is wrong");
    expect(brief).not.toContain("five is wrong");
    // Nothing reverted: the Opus fix merges on top.
    expect(git(main, "rev-parse", "prd/t")).toBe(before);
    expect(git(main, "show", "sonnet-attempt/t/4:four.txt")).toBe("four, fixed");
    expect(git(main, "rev-parse", "slice/t/4")).toBe(git(main, "rev-parse", "sonnet-attempt/t/4^{commit}"));
    expect(existsSync(wt)).toBe(true);
  });

  // Runs after slice 4's code-blocker rerun, which records its brief; slice 2's rerun records none.
  it("the slice prompt names a recorded code-blocker brief as its first read, and none without one", () => {
    // prompt.sh takes its repo from its own folder: the prompt's files go into this one.
    copyLoops(main, {
      roots: ["loops/build/slice-brief.ts", "loops/landing/cross.ts", "loops/build/redo-log.ts"],
      extra: ["prompt.sh", "shared/lib.sh", "backlog-config.sh"],
    });
    const machine = join(main, ".loops/machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [], flavor: "none" }));
    const prompt = (/** @type {string} */ n, /** @type {NodeJS.ProcessEnv} */ over = {}) => {
      const sections = join(main, ".loops/sections");
      rmSync(sections, { force: true });
      const r = runGroup("bash", [join(main, "loops/prompt.sh"), "slice", "t", n], {
        cwd: main,
        env: { ...env, RISA_MACHINE_CONFIG: machine, RISA_PROMPT_SECTIONS: sections, ...over },
        encoding: "utf8",
      });
      expect(r.status, r.stderr).toBe(0);
      const chose = existsSync(sections) ? readFileSync(sections, "utf8").split("\n") : [];
      return { out: r.stdout, err: r.stderr, chose };
    };
    const file = redoBriefPath(main, "t", 4, env);
    const four = prompt("4");
    expect(four.chose).toContain("redo-brief");
    const at = four.out.indexOf(file);
    expect(at).toBeGreaterThan(-1);
    // Before every other read the prompt names.
    expect(at).toBeLessThan(four.out.indexOf("AGENTS.md"));
    expect(prompt("2").chose).not.toContain("redo-brief");
    // A headless start that leads with the brief's text doesn't name the file it then drops.
    const led = prompt("4", { RISA_REDO_BRIEF_LED: "1" });
    expect(led.chose).not.toContain("redo-brief");
    expect(led.out).not.toContain(file);
    // A rerun log that can't be read says so on stderr: the prompt still names the brief.
    const log = join(file, "..", "redo.jsonl");
    const saved = readFileSync(log, "utf8");
    rmSync(log);
    mkdirSync(log);
    try {
      const broken = prompt("4", { RISA_REDO_BRIEF_LED: "" });
      expect(broken.err).toContain("slice t-4: couldn't read whether its rerun is recorded");
      expect(broken.chose).toContain("redo-brief");
      expect(broken.chose).not.toContain("rerun");
    } finally {
      rmSync(log, { recursive: true });
      writeFileSync(log, saved);
    }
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

  it("a continuing start after a code-blocker rerun leads its prompt with the brief, then removes it", () => {
    const wt = cut("5");
    writeFileSync(join(wt, "five.txt"), "five\n");
    git(wt, "add", "five.txt");
    git(wt, "commit", "-q", "-m", "feat(t): five");
    git(prdDir, "merge", "-q", "--no-ff", "-m", "feat(t): adds five (slice 5, RISA-1)", "slice/t/5");
    const r = launcher(["redo", "t", "5", "code-blocker"]);
    expect(r.status, r.out).toBe(0);
    const file = redoBriefPath(main, "t", 5, env);
    const brief = readFileSync(file, "utf8");
    expect(brief).toContain("five is wrong");
    // The launcher copied beside a stub prompt.sh and a stub session.sh that keeps its prompt.
    const kit = join(main, ".loops", "kit");
    copyLoops(kit, { roots: ["loops/commands/slice-front.ts"] });
    writeFileSync(join(kit, "loops/prompt.sh"), '#!/usr/bin/env bash\necho "PROMPT $*"\n');
    const got = join(main, ".loops", "started-prompt");
    writeFileSync(
      join(kit, "loops/sessions/session.sh"),
      `#!/usr/bin/env bash\nprintf '%s' "\${@: -1}" > ${JSON.stringify(got)}\n`,
    );
    const machine = join(main, ".loops", "machine-kit.json");
    writeFileSync(machine, JSON.stringify({ repos: [], flavor: "none" }));
    const s = runGroup(
      "node",
      [join(kit, "loops/commands/slice-front.ts"), "start", "t", "5", "--continue"],
      {
        cwd: main,
        env: { ...env, RISA_MACHINE_CONFIG: machine },
        encoding: "utf8",
      },
    );
    expect(s.status, `${s.stdout}${s.stderr}`).toBe(0);
    const prompt = readFileSync(got, "utf8");
    expect(prompt.startsWith(brief.trim())).toBe(true);
    expect(prompt).toContain("PROMPT slice t 5 --continue");
    expect(existsSync(file)).toBe(false);
  });

  it("a side slice's prompt reads its rerun, attempt and brief from the side under the side's topic (RISA-3448)", async () => {
    copyLoops(main, {
      roots: ["loops/build/slice-brief.ts", "loops/landing/cross.ts", "loops/build/redo-log.ts"],
      extra: ["prompt.sh", "shared/lib.sh", "backlog-config.sh"],
    });
    const side = join(main, "..", "side");
    git(main, "init", "-q", "-b", "dev", side);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(side, "config", k, v);
    const cfg = stubHookConfig(side);
    writeFileSync(cfg, JSON.stringify({ ...JSON.parse(readFileSync(cfg, "utf8")), name: "side" }));
    writeFileSync(join(side, ".gitignore"), ".loops/\n");
    git(side, "add", ".");
    git(side, "commit", "-q", "-m", "chore: init");
    // The side's topic and its Sonnet attempt, merged, tagged and rerun there: none of it at home.
    const scope = `${JSON.parse(readFileSync(/** @type {string} */ (env.RISA_CONFIG), "utf8")).name}-t`;
    const base = git(side, "rev-parse", "dev");
    git(side, "branch", `prd/${scope}`, "dev");
    git(side, "checkout", "-q", "-b", `slice/${scope}/6`, "dev");
    writeFileSync(join(side, "six.txt"), "six\n");
    git(side, "add", "six.txt");
    git(side, "commit", "-q", "-m", "feat: six");
    git(side, "checkout", "-q", `prd/${scope}`);
    git(side, "merge", "-q", "--no-ff", "-m", "feat: adds six", `slice/${scope}/6`);
    git(side, "checkout", "-q", "dev");
    git(side, "tag", `sonnet-attempt/${scope}/6`, `slice/${scope}/6`);
    const local = { RISA_WATCH_DIR: "" };
    await recordRedo(side, scope, 6, "code-blocker", { env: local, rows: [] });
    const brief = redoBriefPath(side, scope, 6, local);
    writeFileSync(brief, "six is wrong\n");
    const machine = join(main, ".loops/machine-side.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [
          { path: main, work: true },
          { path: side, work: true },
        ],
        flavor: "none",
      }),
    );
    const sections = join(main, ".loops/sections-side");
    const r = runGroup("bash", [join(main, "loops/prompt.sh"), "slice", "t", "6"], {
      cwd: main,
      env: { ...env, RISA_MACHINE_CONFIG: machine, RISA_PROMPT_SECTIONS: sections },
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    const chose = readFileSync(sections, "utf8").split("\n");
    expect(chose).toEqual(expect.arrayContaining(["side", "rerun", "redo-brief"]));
    expect(chose).not.toContain("step-up");
    expect(r.stdout).toContain(brief);
    expect(r.stdout).toContain(`${base}..sonnet-attempt/${scope}/6`);
    expect(redoModel(main, "t", 6, env)).toBeNull();
  });
});
