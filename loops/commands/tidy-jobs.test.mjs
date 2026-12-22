// `risa tidy` and old ended jobs (RISA-1202; which are old is jobs/prune.test.mjs's): tidy-cli.ts
// against a throwaway repo with a temp RISA_JOBS_DIR (stub hooks, a stub lsof; no
// session, stack or GitHub is touched).
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fixtureTierData, stubHookConfig } from "../test-support/config-fixture.mjs";
import { tempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./tidy-cli.ts", import.meta.url).pathname;
const DAY = 86400_000;
const ago = (/** @type {number} */ days, /** @type {number} */ now) =>
  new Date(now - days * DAY).toISOString();

describe("tidy-cli.ts and old jobs", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  /** @type {string} */ let jobs;
  /** @type {Record<string, string | undefined>} */ let env;

  const tidy = (/** @type {string[]} */ args, extra = {}) => {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, ...extra },
    });
    if (r.status !== 0) throw new Error(`tidy ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
  const safeJobs = (extra = {}) =>
    JSON.parse(tidy(["--json"], extra))
      .safe.filter((/** @type {{ kind: string }} */ f) => f.kind === "job")
      .map((/** @type {{ target: string, why: string }} */ f) => `${f.target}: ${f.why}`);
  const files = (/** @type {string} */ id) => [`${id}.json`, `${id}.log`, `${id}.d`];
  /** Writes a job's three files, its record last written DAYS ago. */
  const job = (/** @type {string} */ id, /** @type {object} */ fields, /** @type {number} */ days) => {
    const now = Date.now();
    writeFileSync(
      join(jobs, `${id}.json`),
      JSON.stringify({ id, kind: "command", label: id, started: ago(days + 1, now), ...fields }),
    );
    writeFileSync(join(jobs, `${id}.log`), "output\n");
    mkdirSync(join(jobs, `${id}.d`), { recursive: true });
    writeFileSync(join(jobs, `${id}.d`, "result.json"), JSON.stringify({ message: "hi" }));
    const at = new Date(now - days * DAY);
    utimesSync(join(jobs, `${id}.json`), at, at);
  };

  beforeEach(() => {
    root = realpathSync(tempDir("tidy-jobs-"));
    main = join(root, "repo");
    jobs = join(root, "jobs");
    const bin = join(root, "bin");
    const state = join(root, "stack-state");
    for (const d of [main, jobs, bin, state]) mkdirSync(d, { recursive: true });
    // No process works anywhere; no notifier pops up.
    writeFileSync(join(bin, "lsof"), "#!/bin/sh\nexit 1\n");
    writeFileSync(join(bin, "osascript"), "#!/bin/sh\nexit 0\n");
    for (const f of ["lsof", "osascript"]) chmodSync(join(bin, f), 0o755);
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    const git = (/** @type {string[]} */ a) => execFileSync("git", ["-C", main, ...a], { stdio: "pipe" });
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    git(["config", "commit.gpgsign", "false"]);
    env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TRUNK: "dev",
      RISA_MAIN: main,
      RISA_JOBS_DIR: jobs,
      RISA_JOB_KEEP_DAYS: "",
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_ASKS_DIR: join(root, "asks"),
      RISA_ASK_NOTIFY: "",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_TMP_ROOT: join(root, "tmp"),
      SAMPLE_STACK_STATE: state,
      SAMPLE_STACK_LOG: join(root, "stack.log"),
    };
    env.RISA_CONFIG = stubHookConfig(main);
    fixtureTierData(main);
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git(["add", "."]);
    git(["commit", "-q", "-m", "chore: init"]);

    job("old-done", { state: "done", ended: ago(8, Date.now()), exit: 0 }, 8);
    job("new-failed", { state: "failed", ended: ago(2, Date.now()), exit: 1 }, 2);
    // Running for a month under a live runner (this test's own process).
    job("live-running", { state: "running", runnerPid: process.pid, runnerCmd: null, pid: null }, 30);
    // Lost ten days ago, and reported: its runner and its command are gone.
    job(
      "old-lost",
      { state: "running", reported: true, runnerPid: 999999, runnerCmd: null, pid: 999998 },
      10,
    );
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("keeps each ended state for its own keep: just inside stays, just past goes", () => {
    const keeps = { done: 1, failed: 3, stopped: 3, lost: 3 };
    for (const [state, days] of Object.entries(keeps))
      for (const [side, age] of /** @type {const} */ ([
        ["in", days - 0.1],
        ["past", days + 0.1],
      ])) {
        const fields =
          state === "lost"
            ? { state: "running", reported: true, runnerPid: 999999, runnerCmd: null, pid: 999998 }
            : { state, ended: ago(age, Date.now()) };
        job(`${state}-${side}`, fields, age);
      }
    const ids = safeJobs().map((l) => l.split(":")[0]);
    expect(ids.filter((id) => /-(in|past)$/.test(id)).sort()).toEqual([
      "done-past",
      "failed-past",
      "lost-past",
      "stopped-past",
    ]);
  });

  it("RISA_JOB_KEEP_DAYS sets one keep for every state", () => {
    expect(safeJobs({ RISA_JOB_KEEP_DAYS: "9" })).toEqual(["old-lost: lost, ended 10d ago"]);
    expect(safeJobs({ RISA_JOB_KEEP_DAYS: "1" })).toEqual([
      "old-lost: lost, ended 10d ago",
      "old-done: done, ended 8d ago",
      "new-failed: failed, ended 2d ago",
    ]);
  });

  it("prints them in the safe list, and --yes removes their three files and leaves the others", () => {
    expect(tidy([])).toMatch(/^ {2}job +old-done \(done, ended 8d ago\)$/m);
    const out = tidy(["--yes"]);
    expect(out).toMatch(/^removed job old-done$/m);
    expect(out).toMatch(/^removed job old-lost$/m);
    for (const id of ["old-done", "old-lost"])
      for (const f of files(id)) expect(existsSync(join(jobs, f)), f).toBe(false);
    for (const id of ["new-failed", "live-running"])
      for (const f of files(id)) expect(existsSync(join(jobs, f)), f).toBe(true);
  });

  it("lists no lost job nobody was told of, nor one a live lander names", () => {
    const lost = { state: "running", runnerPid: 999999, pid: 999998 };
    job("untold", lost, 10);
    job("told", { ...lost, reported: true }, 10);
    const lander = join(root, "lander");
    mkdirSync(lander);
    writeFileSync(join(lander, "loaf.json"), JSON.stringify({ topic: "loaf", wave: 3 }));
    writeFileSync(join(lander, "loaf.jobs"), "old-done\n");
    const listed = safeJobs({ RISA_LANDER_DIR: lander }).map((l) => l.split(":")[0]);
    expect(listed.sort()).toEqual(["old-lost", "told"]);
  });
});
