// The unsynced-tip landing's tests (land-unsynced*.test.mjs) share this: the
// throwaway repo is land-fixture.mjs's; these are the helpers over it, and each
// test's stub pnpm. Split by theme so a slice check that names one file runs less
// (RISA-1587): land-unsynced (the landing), -sync (land's and prd.sh's syncs),
// -brake (CI verdicts and dev brakes) and -worktree (the worktree's state).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, vi } from "vitest";

import { sharedNames } from "../config/config.ts";
import { useCompileCache } from "./compile-cache.ts";
import { BASE, poolCores, scaledWait } from "./test-limits.mjs";
import {
  root,
  repo,
  git,
  commit,
  landWith,
  branch,
  GH_CI,
  landTemplate,
  useLandRepo,
} from "./land-fixture.mjs";
import { copyFixture, removeTemp, runGroup, runShort, spawnGroup } from "./test-temp.mjs";

// Each git runs in a process group of its own, bounded (runShort), so a hung git or a
// killed worker leaves nothing behind; a failure throws, naming it (RISA-3637).
const gitIn = (/** @type {string} */ dir, /** @type {string[]} */ ...a) => {
  const r = runShort("git", ["-C", dir, ...a], { encoding: "utf8", limit: 60 });
  if (r.status === 0) return String(r.stdout).trim();
  const why = r.error?.message ?? (r.signal ? `killed by ${r.signal}` : `exit ${r.status}`);
  const said = String(r.stderr ?? "").trim();
  throw Object.assign(new Error(`git ${a.join(" ")} failed (${why})${said ? `: ${said}` : ""}`), {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout,
    stderr: r.stderr,
  });
};

/** Call once at the top of a test file, as useLandRepo. */
export function useUnsyncedRepo() {
  useLandRepo();
  // Each test runs landing/land.sh once or more (dozens of node and git starts, ~5 s at a
  // load of 25, no wait among them), synchronously: no inner wait to scale, so the
  // limits follow the load as this file starts, not only as the run did (RISA-994).
  // Three times the base: Vitest fixes a test's limit as the file is collected, but a
  // landing (a CI gate, a worktree typecheck in a lease and blame's narrowed run:
  // ~35 node and ~100 git starts, 6-12 s idle) slows with the load the run builds
  // after that, which the load read then (a 1-minute average, lagging) misses. A
  // full run took the CI-verdict landing from 7.6 s alone to 23.2 s on the idle
  // 20 s (RISA-1219). A synchronous test can't be cut short by its limit anyway:
  // a synchronous child holds the worker, and Vitest only compares the time it took.
  vi.setConfig({
    testTimeout: scaledWait(3 * BASE.testTimeout),
    hookTimeout: scaledWait(BASE.hookTimeout),
  });

  beforeEach(() => {
    writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
    writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {} }));
    writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
    writeFileSync(join(root, "bin", "pnpm"), PNPM);
    chmodSync(join(root, "bin", "pnpm"), 0o755);
  });
}

// Each test's stub pnpm: logs each step to $PNPM_LOG; the typecheck runs $PNPM_ON_TYPECHECK,
// hangs on $PNPM_HANG or fails on $PNPM_FAIL, the lint on $PNPM_LINT_FAIL.
const PNPM = `#!/usr/bin/env bash
echo "$1" >> "$PNPM_LOG"
if [[ $1 == typecheck ]]; then
  [[ -z "\${PNPM_ON_TYPECHECK:-}" ]] || eval "$PNPM_ON_TYPECHECK"
  [[ -z "\${PNPM_HANG:-}" ]] || { touch "$PNPM_HANG"; sleep 30; }
  [[ -z "\${PNPM_FAIL:-}" ]] || { echo "a type error" >&2; exit 2; }
fi
if [[ $1 == lint && -n "\${PNPM_LINT_FAIL:-}" ]]; then echo "a lint error" >&2; exit 1; fi
exit 0
`;

export const OWN = "loops/own.sh";
export const wt = () => join(repo, ".loops", "throwaway-x");
export const inWt = (...a) => gitIn(wt(), ...a);
export const steps = () =>
  existsSync(join(root, "pnpm.log")) ? readFileSync(join(root, "pnpm.log"), "utf8").trim().split("\n") : [];
export const env = () => ({
  GH_CI: join(root, "gh-ci.mjs"),
  GH_CI_FIXTURE: join(root, "fixture.json"),
  RISA_CI_POLL: "0",
  RISA_LEASE_ROOT: join(root, "leases"),
  RISA_LEASE_POLL: "1",
  RISA_NOTICES_DIR: join(root, "notices"),
  RISA_LOAD_GATE: "off",
  // No look at dev while the CI gate waits: its 1 s ticks cost a gated landing up to
  // a second, and only the test of a move under the gate needs it (it sets 1).
  RISA_LAND_WATCH: "off",
  PNPM_LOG: join(root, "pnpm.log"),
});
export const go = (extra = {}, ...args) =>
  landWith({ ...env(), ...extra }, "--no-review", "--by-user", ...args);
export const toDev = (files) => {
  commit(files, "dev work");
  git("push", "-q", "origin", "dev");
};
export const started = (files = { [OWN]: "own" }) => {
  branch(files);
  git("worktree", "add", "-q", wt(), "prd/throwaway-x");
};
export const atTip = () => {
  expect(inWt("rev-parse", "HEAD")).toBe(git("rev-parse", "prd/throwaway-x"));
  expect(inWt("status", "--porcelain")).toBe("");
  expect(
    existsSync(join(git("rev-parse", "--absolute-git-dir"), "worktrees", "throwaway-x", "MERGE_HEAD")),
  ).toBe(false);
};
// A merge a killed landing left: its marker names a pid that isn't running.
export const leftover = () => {
  const tip = inWt("rev-parse", "HEAD");
  const dev = git("rev-parse", "dev");
  inWt("merge", "--no-commit", "--no-ff", "-q", dev);
  writeFileSync(
    join(inWt("rev-parse", "--absolute-git-dir"), sharedNames().unsyncedMerge),
    `${tip} ${dev} 999999\nnever\n`,
  );
};

export const syncIt = (/** @type {string[]} */ ...args) =>
  runGroup(process.execPath, [join(wt(), "loops/commands/cli.ts"), "sync", ...args], {
    cwd: wt(),
    encoding: "utf8",
    env: { ...process.env, ...env() },
  });

// The cases that can run concurrently (land-unsynced-brake.test.mjs, RISA-2812): one at a
// time the file ran past CI's per-file ceiling, each case a landing end to end whose
// seconds go to starting land.sh's node and git children, none waiting on another case.
// As land-gate-fixture.mjs's gate cases: each case gets its own copy of a repo prepared once
// per file, its own env for every script it runs (nothing here writes process.env or a
// module-level repo), and its landings run async through spawnGroup.

/** How many cases run at once: half the cores, at least 2 and at most 5 (Vitest's maxConcurrency). */
const caseSlots = (size = Math.max(2, Math.min(5, Math.floor(poolCores() / 2)))) => {
  let free = size;
  const waiting = [];
  return {
    take: () => (free > 0 ? (free--, undefined) : new Promise((r) => waiting.push(r))),
    give: () => {
      const next = waiting.shift();
      if (next) next();
      else free++;
    },
  };
};

/**
 * Call once at a test file's top, in place of useUnsyncedRepo: the prepared repo is made
 * once (beforeAll), and the returned function gives a case its own copy, removed when the
 * case finishes. A case slot is taken in beforeEach, so its wait counts against the hook's
 * limit, not the case's.
 * @returns {(context: { onTestFinished: (fn: () => void) => void, task: { timeout: number } }) => ReturnType<typeof unsyncedCase>}
 */
export function useUnsyncedCases() {
  // Three times the base, as land-gate-fixture.mjs's concurrent landings: a case shares the
  // cores with its file's other cases, and two such files at a load of 36 timed out three
  // cases at twice the base (RISA-3862).
  vi.setConfig({
    testTimeout: scaledWait(3 * BASE.testTimeout),
    hookTimeout: scaledWait(BASE.hookTimeout),
  });
  let prepared;
  beforeAll(() => {
    prepared = copyFixture(landTemplate(), "land-prepared-");
    const repo = join(prepared, "repo");
    // The template's origin url names the folder it was built in: this copy's own origin.
    // Each case's copy then has it rewritten by copyFixture.
    gitIn(repo, "remote", "set-url", "origin", join(prepared, "origin.git"));
    writeFileSync(join(prepared, "gh-ci.mjs"), GH_CI);
    writeFileSync(join(prepared, "fixture.json"), JSON.stringify({ byCommit: {} }));
    writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
    writeFileSync(join(prepared, "bin", "pnpm"), PNPM);
    chmodSync(join(prepared, "bin", "pnpm"), 0o755);
  });
  afterAll(() => removeTemp(prepared));
  const compileCache = useCompileCache();
  const slots = caseSlots();
  beforeEach(() => slots.take());
  afterEach(() => slots.give());
  return (context) => {
    const root = copyFixture(prepared, "land-", ["repo"]);
    context.onTestFinished(() => removeTemp(root));
    return unsyncedCase(root, context.onTestFinished, context.task.timeout, compileCache(root));
  };
}

// One case's repo and the helpers above over it, with go and syncIt async. LIMITMS is the
// case's own limit, already scaled: a run gets what is left of 90% of it, as land-fixture.mjs's.
// CACHE is the file's compile cache, as env (useCompileCache).
function unsyncedCase(root, onFinished, limitMs, cache) {
  const runsEnd = performance.now() + 0.9 * limitMs;
  const repo = join(root, "repo");
  const git = (...a) => gitIn(repo, ...a);
  const commit = (files, msg) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    git("add", "-A");
    git("commit", "-qm", msg);
    return git("rev-parse", "HEAD");
  };
  const wtDir = join(repo, ".loops", "throwaway-x");
  const inWt = (...a) => gitIn(wtDir, ...a);
  const log = join(root, "pnpm.log");
  // env() above and what useLandRepo puts in process.env per test, here each landing's own.
  const env = (extra = {}) => {
    const e = {
      ...process.env,
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      RISA_PR_THROWAWAY: "1",
      RISA_RUN_LOG: join(root, "run-log.jsonl"),
      RISA_LANDING_DIR: join(root, "landing"),
      RISA_CONFIG: join(root, "config", "risa.json"),
      RISA_SERVICES_CONFIG: "",
      ...cache,
      GH_CI: join(root, "gh-ci.mjs"),
      GH_CI_FIXTURE: join(root, "fixture.json"),
      RISA_CI_POLL: "0",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_LEASE_POLL: "1",
      RISA_NOTICES_DIR: join(root, "notices"),
      RISA_LOAD_GATE: "off",
      RISA_LAND_WATCH: "off",
      // No 2 s pause between PR head reads after a sync (land-gate-fixture.mjs says why).
      RISA_LAND_HEAD_SLEEP: "0",
      PNPM_LOG: log,
      PR_HEAD: git("rev-parse", "prd/throwaway-x"),
      ...extra,
    };
    if (e.RISA_HUB_URL?.startsWith("pglite:") && !e.RISA_LAND_QUEUE_FILE)
      e.RISA_LAND_QUEUE_FILE = join(root, "land-queue.json");
    return e;
  };
  /**
   * CMD with ARGS, async, in a process group of its own killed when it ends or the case
   * does, with ENV (the case's env() unless given) in OPTS.cwd (the repo unless given):
   * spawnSync's { status, stdout, stderr }.
   * @param {string} cmd @param {string[]} args
   * @param {{ env?: Record<string, string>, cwd?: string }} [opts]
   * @returns {Promise<{ status: number | null, stdout: string, stderr: string }>}
   */
  const run = (cmd, args, opts = {}) =>
    new Promise((resolve, reject) => {
      const child = spawnGroup(cmd, args, {
        cwd: opts.cwd ?? repo,
        env: opts.env ?? env({}),
        stdio: ["ignore", "pipe", "pipe"],
        limit: Math.max(1, Math.floor((runsEnd - performance.now()) / 1000)),
        onFinished,
      });
      let stdout = "";
      let stderr = "";
      child.stdout?.setEncoding("utf8").on("data", (d) => (stdout += d));
      child.stderr?.setEncoding("utf8").on("data", (d) => (stderr += d));
      child.on("error", reject);
      child.on("close", (status) => {
        child.stopGroup();
        resolve({ status, stdout, stderr });
      });
    });
  /**
   * landing/land.sh --no-review --by-user and ARGS, with EXTRA over the case's env.
   * @param {Record<string, string>} [extra] @param {string[]} args
   */
  const go = (extra = {}, ...args) =>
    run(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "-m",
        "docs(throwaway-x): t",
        "--no-review",
        "--by-user",
        ...args,
      ],
      { env: env(extra) },
    );
  return {
    root,
    repo,
    git,
    commit,
    env,
    run,
    go,
    /** `risa sync` and ARGS in the worktree. @param {string[]} args */
    syncIt: (...args) =>
      run(process.execPath, [join(wtDir, "loops/commands/cli.ts"), "sync", ...args], { cwd: wtDir }),
    inWt,
    steps: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
    toDev: (files) => {
      commit(files, "dev work");
      git("push", "-q", "origin", "dev");
    },
    started: (files = { [OWN]: "own" }) => {
      git("checkout", "-qb", "prd/throwaway-x");
      commit(files, "work");
      git("checkout", "-q", "dev");
      git("worktree", "add", "-q", wtDir, "prd/throwaway-x");
    },
    /** atTip, with the case's own EXPECT (a concurrent case's, from its context). */
    atTip: (expect) => {
      expect(inWt("rev-parse", "HEAD")).toBe(git("rev-parse", "prd/throwaway-x"));
      expect(inWt("status", "--porcelain")).toBe("");
      expect(
        existsSync(join(git("rev-parse", "--absolute-git-dir"), "worktrees", "throwaway-x", "MERGE_HEAD")),
      ).toBe(false);
    },
  };
}
