// Retried landings and repeated rescues (land-retry.mjs): landRetries, pure, over made-up
// run-log events; then its command line on each test's own run log from a fictional
// project's checkout whose backlog session can't be reached (no session record), so a
// due signal shows as one `signal` run-log event; then `prd finish` (finish.mjs) on a
// fictional landed topic in a throwaway repo, as finish-cli.test.mjs sets one up, with
// no session. Nothing reads ~/.risa or the real .loops.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG, fixtureTierData, stubHookConfig } from "./config-fixture.mjs";
import { landRetries } from "./land-retry.mjs";
import { readRunLog } from "./report.mjs";
import { removeTemp, runGroup, tempDir } from "./test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const CLI = join(HERE, "land-retry.mjs");
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
const BRANCH = "slice/widgets/2";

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
    runGroup("node", [CLI, ...args], { cwd: lonely, encoding: "utf8", env, limit: 60 });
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
    for (let i = 1; i <= 4; i++) {
      const r = run(["rescue", "land-resume", "--evidence", `land --resume ${BRANCH}`]);
      expect(r.status, r.stderr).toBe(0);
      expect(events("rescue")).toHaveLength(i);
      expect(events("signal")).toHaveLength(i >= 3 ? 1 : 0);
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

describe("prd finish", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  /** @type {Record<string, string | undefined>} */ let env;
  const finish = (/** @type {string[]} */ args) =>
    runGroup(process.execPath, [join(main, "loops/finish.mjs"), ...args], {
      cwd: main,
      encoding: "utf8",
      env,
      limit: 60,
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
    mkdirSync(join(main, "loops"), { recursive: true });
    mkdirSync(join(main, "backlog"), { recursive: true });
    for (const f of readdirSync(HERE).filter((f) => /\.(mjs|sh)$/.test(f) && !f.includes(".test.")))
      copyFileSync(join(HERE, f), join(main, "loops", f));
    cpSync(join(HERE, "prompts"), join(main, "loops", "prompts"), { recursive: true });
    const backlogDir = join(HERE, "../backlog");
    for (const f of readdirSync(backlogDir).filter((f) => f.endsWith(".mjs") && !f.includes(".test.")))
      copyFileSync(join(backlogDir, f), join(main, "backlog", f));
    mkdirSync(join(main, "ci"), { recursive: true });
    for (const f of ["outstanding.mjs", "tier-data.mjs"])
      copyFileSync(join(HERE, "../ci", f), join(main, "ci", f));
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
  }, 60_000);
  afterAll(() => removeTemp(root));

  it("--dry-run records no rescue; acting records one", () => {
    const dry = finish(["doc", "--dry-run"]);
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stdout).toMatch(/^finish doc: act: /);
    expect(rescues()).toEqual([]);
    const r = finish(["doc"]);
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(rescues()).toHaveLength(1);
    expect(rescues()[0]).toMatchObject({ command: "finish", evidence: "finish doc" });
  });
});
