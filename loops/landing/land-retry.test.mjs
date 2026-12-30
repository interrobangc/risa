// Retried landings and repeated rescues (landing/land-retry.ts): landRetries, pure, over made-up
// run-log events; then its command line on each test's own run log from a fictional
// project's checkout whose backlog session can't be reached (no session record), so a
// due signal shows as one `signal` run-log event; then `prd finish` (landing/finish.ts) on a
// fictional landed topic in a throwaway repo, as finish-cli.test.mjs sets one up, with
// no session. Nothing reads ~/.risa or the real .loops.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG, fixtureTierData, stubHookConfig } from "../test-support/config-fixture.mjs";
import { landRetries, retrySignal } from "./land-retry.ts";
import { readRunLog } from "./run-log.ts";
import { reportHash } from "../attention/report.ts";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { lineWith } from "../test-support/line-with.ts";

const HERE = new URL(".", import.meta.url).pathname;
const CLI = join(HERE, "../commands/land-start-front.ts");
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const BRANCH = "slice/widgets/2";
/** S seconds for a started command, scaled for the load as the tests' own limits are (RISA-3887). */
const secs = (/** @type {number} */ s) => Math.ceil(scaledWait(s * 1000) / 1000);

/** A land-end event of BRANCH: landed, or not with STEP ("" before the journal) and EXIT. */
const end = (step, { landed = false, exit = landed ? 0 : 1, branch = BRANCH } = {}) => ({
  time: "2026-11-30T10:00:00.000Z",
  kind: "land-end",
  branch,
  path: "local",
  exit,
  landed,
  step,
});

describe("landRetries", () => {
  it("counts a branch's failed attempts with a step since its last landing, refusals with none left out", () => {
    expect(landRetries([], BRANCH)).toEqual([]);
    const events = [
      end("merge"),
      end("push"),
      end("", { landed: true, exit: 0 }),
      end(""),
      end("merge", { branch: "slice/gadgets/1" }),
      { kind: "land-start", branch: BRANCH, step: "merge" },
      end("merge"),
      end("", { exit: 1 }),
      end("push", { exit: 3 }),
    ];
    expect(landRetries(events, BRANCH).map((a) => [a.step, a.exit])).toEqual([
      ["merge", 1],
      ["push", 3],
    ]);
    expect(landRetries(events, "slice/gadgets/1")).toHaveLength(1);
    expect(landRetries([...events, end("merge", { landed: true, exit: 0 })], BRANCH)).toEqual([]);
  });
});

describe("retrySignal", () => {
  const attempts = (/** @type {[string, number | null][]} */ list) =>
    list.map(([step, exit]) => ({ step, exit, time: "2026-11-30T10:00:00.000Z" }));

  it("names only the last step in its what, so more attempts at one step dedupe to one report", () => {
    expect(retrySignal(attempts([["push", 1]]), BRANCH)).toBeNull();
    const two = retrySignal(
      attempts([
        ["merge", 1],
        ["push", 3],
      ]),
      BRANCH,
    );
    const three = retrySignal(
      attempts([
        ["merge", 1],
        ["push", 3],
        ["push", null],
      ]),
      BRANCH,
    );
    expect(two?.key).toBe("land-retry:push");
    expect(three?.key).toBe(two?.key);
    expect(three?.what).toBe(two?.what);
    const hash = (/** @type {any} */ s) =>
      reportHash({ kind: s.kind, what: `${s.what} [signal ${s.key}]`, target: "backlog", version: "0.9.0" });
    expect(hash(three)).toBe(hash(two));
    expect(two?.what).toContain("push");
    expect(two?.what).not.toMatch(/\d/);
    expect(two?.evidence).toEqual(lineWith("2 failed", "merge (exit 1), push (exit 3)"));
    expect(three?.evidence).toEqual(lineWith("3 failed", "merge (exit 1), push (exit 3), push (exit ?)"));
    for (const said of [two, three]) expect(said?.evidence.startsWith(`${BRANCH}: `)).toBe(true);
  });
});

describe("the command line", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let lonely;
  /** @type {Record<string, string | undefined>} */ let env;
  let n = 0;

  beforeAll(() => {
    root = realpathSync(tempDir("land-retry-test-"));
    lonely = join(root, "lonely");
    mkdirSync(join(lonely, ".git"), { recursive: true });
    const config = { ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), name: "lonely" };
    writeFileSync(join(lonely, "risa.json"), JSON.stringify(config));
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: lonely }] }));
  });
  afterAll(() => removeTemp(root));
  beforeEach(() => {
    const t = join(root, `t${++n}`);
    env = {
      ...process.env,
      HOME: join(t, "home"),
      RISA_CONFIG: join(lonely, "risa.json"),
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(t, "clones"),
      RISA_MESSAGES_DIR: join(t, "box"),
      RISA_RUN_LOG: join(t, "run-log.jsonl"),
      RISA_ASKS_DIR: join(t, "asks"),
      RISA_SESSION: "prd-widgets",
      RISA_SESSION_NAME: "",
      RISA_SIGNAL: "",
    };
  });
  const run = (/** @type {string[]} */ args) =>
    runGroup("node", [CLI, ...args], { cwd: lonely, encoding: "utf8", env, limit: secs(60) });
  const log = (/** @type {object[]} */ events) => {
    mkdirSync(join(String(env.RISA_RUN_LOG), ".."), { recursive: true });
    writeFileSync(String(env.RISA_RUN_LOG), events.map((e) => `${JSON.stringify(e)}\n`).join(""));
  };
  const events = (/** @type {string} */ kind) =>
    readRunLog(/** @type {string} */ (env.RISA_RUN_LOG)).filter((e) => e.kind === kind);

  it("retries logs no signal at one failed attempt", () => {
    log([end("merge"), end("")]);
    const r = run(["retries", BRANCH]);
    expect(r.status, r.stderr).toBe(0);
    expect(events("signal")).toEqual([]);
  });

  it("retries logs one signal at two failed attempts, keyed on the last step", () => {
    log([end("merge"), end("push")]);
    const r = run(["retries", BRANCH]);
    expect(r.status, r.stderr).toBe(0);
    const logged = events("signal");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ key: "land-retry:push", source: "land", outcome: "refused" });
    expect(run(["retries", BRANCH]).status).toBe(0);
    expect(events("signal")).toHaveLength(1);
  });

  it("rescue land-resume logs a rescue each time and a signal on the third", () => {
    const rescue = () => run(["rescue", "land-resume", "--evidence", `land --resume ${BRANCH}`]);
    expect(rescue().status).toBe(0);
    const [first] = events("rescue");
    expect(events("signal")).toEqual([]);
    log([first, first]);
    for (const n of [3, 4]) {
      const r = rescue();
      expect(r.status, r.stderr).toBe(0);
      expect(events("rescue")).toHaveLength(n);
      expect(events("signal")).toHaveLength(1);
    }
    expect(events("rescue")[0]).toMatchObject({
      command: "land-resume",
      evidence: `land --resume ${BRANCH}`,
    });
    expect(events("signal")[0]).toMatchObject({ key: "rescue:land-resume", source: "rescue" });
  });

  it("exits 0 on bad usage", () => {
    const r = run(["rescue"]);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("usage");
    expect(readRunLog(String(env.RISA_RUN_LOG))).toEqual([]);
  });
});

/**
 * What these `prd finish` cases run: landing/finish.ts, landing/land-retry.ts (its rescue record),
 * commands/ask-front.ts (its report) and the backlog. commands/rm.sh is a stub (below).
 */
const FINISH_LOOPS = {
  roots: [
    "landing/finish.ts",
    "landing/land-retry.ts",
    "commands/report-facts.ts",
    "commands/ask-front.ts",
  ].map((f) => `loops/${f}`),
};

const PLAN = `# Plan: T

## Status

| Slice | Wave | State | Merge |
| ----- | ---- | ----- | ----- |
| 1 | 1 | merged | abc |
`;

const REGISTRY = `# Backlog tracker

Intro.

## PRDs

The registry.

| PRD | Flags | After | Hot files | Doc and notes |
| --- | ----- | ----- | --------- | ------------- |
| \`doc\` | — | — | — | landed |

## Items
`;

// Each finish case starts finish.ts, the backlog and some git: 2 s alone, 20 s and more starved of
// CPU. Twice the base, scaled for the load, as the setup's hook limit is.
const FINISH = scaledWait(2 * BASE.testTimeout);

describe("prd finish", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  /** @type {Record<string, string | undefined>} */ let env;
  const finish = (/** @type {string[]} */ args) =>
    runGroup(process.execPath, [join(main, "loops/landing/finish.ts"), ...args], {
      cwd: main,
      encoding: "utf8",
      env,
      limit: secs(60),
    });
  const rescues = () => readRunLog(String(env.RISA_RUN_LOG)).filter((e) => e.kind === "rescue");

  beforeAll(() => {
    root = realpathSync(tempDir("land-retry-finish-"));
    main = join(root, "repo");
    const loops = join(main, ".loops");
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    copyLoops(main, FINISH_LOOPS);
    // The rescue is recorded before rm.sh runs and only its exit is read here; finish-cli.test.mjs
    // runs the real one. It was most of the acting case's time (RISA-3887).
    mkdirSync(join(main, "loops/commands"), { recursive: true });
    writeFileSync(join(main, "loops/commands/rm.sh"), "exit 0\n");
    copyBacklog(main);
    mkdirSync(join(main, "ci"), { recursive: true });
    for (const f of ["outstanding.mjs", "tier-data.mjs"])
      copyFileSync(join(HERE, "../../ci", f), join(main, "ci", f));
    fixtureTierData(main);
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    mkdirSync(join(main, "plans"));
    writeFileSync(join(main, "plans/backlog.md"), REGISTRY);
    writeFileSync(join(main, "plans/doc-plan.md"), PLAN);
    env = {
      ...process.env,
      TRUNK: "dev",
      RISA_MAIN: main,
      RISA_CONFIG: stubHookConfig(main),
      RISA_SESSIONS_DIR: join(loops, ".sessions"),
      RISA_LANDING_DIR: join(root, "landing"),
      RISA_ASKS_DIR: join(root, "asks"),
      RISA_ASK_NOTIFY: "",
      RISA_RUN_LOG: join(root, "run-log.jsonl"),
      RISA_SIGNAL: "off",
      RISA_SESSION: "",
      BACKLOG_BY: "",
      TMPDIR: root,
      SAMPLE_STACK_STATE: join(root, "stack-state"),
      // A claude name no process runs: finish's scan for unrecorded sessions in the worktree
      // reads no cwds (an lsof per live claude took seconds on a busy machine, RISA-2202).
      RISA_CLAUDE_BIN: "claude-stub",
    };
    mkdirSync(String(env.SAMPLE_STACK_STATE));
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    const dir = join(loops, "doc");
    git(main, "worktree", "add", "-q", "-b", "prd/doc", dir, "dev");
    writeFileSync(join(dir, "doc.txt"), "work\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "feat(doc): work");
    git(main, "merge", "-q", "--no-ff", "-m", "feat(doc): land", "prd/doc");
    mkdirSync(join(loops, ".slots", "1"), { recursive: true });
    writeFileSync(join(loops, ".slots", "1", "name"), "doc\n");
  }, scaledWait(BASE.hookTimeout));
  afterAll(() => removeTemp(root));

  it(
    "--dry-run records no rescue",
    () => {
      const dry = finish(["doc", "--dry-run"]);
      expect(dry.status, dry.stderr).toBe(0);
      expect(dry.stdout).toMatch(/^finish doc: act: /);
      expect(rescues()).toEqual([]);
    },
    FINISH,
  );

  it(
    "acting records one rescue",
    () => {
      const r = finish(["doc"]);
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
      expect(rescues()).toHaveLength(1);
      expect(rescues()[0]).toMatchObject({ command: "finish", evidence: "finish doc" });
    },
    FINISH,
  );
});
