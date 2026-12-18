// What landing/land.sh's CI gate tests share (land-gate.test.mjs, land-gate-brake.test.mjs): the
// prepared repo, the stub verdicts and the landing call. The throwaway repo's template and
// its stubs are land-fixture.mjs's.
//
// The cases run concurrently (RISA-2241, RISA-3518): a landing here spends most of its
// seconds starting land.sh's node children, none waiting on another case, so one at a time
// the file ran past CI's per-file ceiling. Each case gets its own copy of the prepared repo
// (gateRepo), its own env for every script it runs, and its landings run async through
// spawnGroup, so the file's cases overlap. Nothing here writes process.env or a
// module-level repo: a concurrent case reads only its own.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";

import { useCompileCache } from "./compile-cache.ts";
import { GH_CI, landSlots, landTemplate } from "./land-fixture.mjs";
import { BASE, scaledWait } from "./test-limits.mjs";
import { copyFixture, removeTemp, runShort, spawnGroup } from "./test-temp.mjs";

// A case's limit, for its describe: a case is one land.sh end to end, about 55 node and 100
// git starts in a row with no fixed wait between them (traced, RISA-2241), 13-18 s alone at a
// load near 15, so the base 20 s timed out three copies at once at a load of 18 (8 of 39
// cases at 29.5 s). Three times the base, scaled for the load, as land-code-gate's full landing.
export const GATE_LANDING = { timeout: scaledWait(3 * BASE.testTimeout) };

export const TEST = "web/x.test.ts";
export const failing = { job: "unit", file: TEST, name: "fails" };
export const failed = { tests: [failing], files: [TEST], jobs: ["unit"], unnamedJobs: [] };
export const out = (r) => r.stdout + r.stderr;

// Each git runs in a process group of its own, bounded (runShort), so a hung git or a
// killed worker leaves nothing behind; a failure throws, naming it (RISA-3625).
const gitIn = (repo, ...a) => {
  const r = runShort("git", ["-C", repo, ...a], { encoding: "utf8", limit: 60 });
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
const commitIn = (repo, files, msg) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-qm", msg);
  return gitIn(repo, "rev-parse", "HEAD");
};

// Every case's start, made once per file: the stub runs, a test on dev, and the branch
// with its own change, its objects packed so each case's copy has fewer files.
function prepare(root) {
  const repo = join(root, "repo");
  // The template's origin url names the folder it was built in: this copy's own origin.
  // Each case's copy then has it rewritten by copyFixture.
  gitIn(repo, "remote", "set-url", "origin", join(root, "origin.git"));
  writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
  commitIn(repo, { [TEST]: "t" }, "a test");
  gitIn(repo, "push", "-q", "origin", "dev");
  gitIn(repo, "checkout", "-qb", "prd/throwaway-x");
  commitIn(repo, { "web/b.ts": "2" }, "work");
  gitIn(repo, "checkout", "-q", "dev");
  gitIn(repo, "repack", "-adq");
}

/**
 * Call once at a test file's top: the prepared repo is made once (beforeAll), and the
 * returned gateRepo(context) gives a case its own copy, removed when the case finishes.
 * @returns {(context: { onTestFinished: (fn: () => void) => void }) => ReturnType<typeof gateCase>}
 */
export function useGateRepos() {
  let prepared;
  beforeAll(() => {
    prepared = copyFixture(landTemplate(), "land-prepared-");
    prepare(prepared);
  });
  afterAll(() => removeTemp(prepared));
  // At most landSlots() cases at once (land-fixture.mjs says why).
  const compileCache = useCompileCache();
  const slots = landSlots();
  beforeEach(() => slots.take());
  afterEach(() => slots.give());
  return (context) => {
    const root = copyFixture(prepared, "land-", ["repo"]);
    context.onTestFinished(() => removeTemp(root));
    return gateCase(root, context.onTestFinished, compileCache(root));
  };
}

// One case's repo and its helpers. `g.tip` is the branch's tip the verdicts and the stub
// PR head read; a case that moves the branch sets it. `g.branch` is prd/throwaway-x until
// `g.hotfix()` renames it hotfix/throwaway-x.
function gateCase(root, onFinished, cache) {
  const repo = join(root, "repo");
  const config = join(root, "config", "risa.json");
  const git = (...a) => gitIn(repo, ...a);
  const commit = (files, msg) => commitIn(repo, files, msg);
  const fileLog = join(root, "ci-file.log");
  // What land-fixture.mjs's useLandRepo puts in process.env per test, here each script's own:
  // the run log and the landing journal outside the repo (its .loops/ isn't ignored), the
  // case's config, the file's compile cache (CACHE), and no services (no landing reads the
  // machine's ~/.risa/services.json).
  const env = (extra = {}) => ({
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
    RISA_LANDING_DIR: join(root, "landing"),
    RISA_CONFIG: config,
    RISA_SERVICES_CONFIG: "",
    ...cache,
    GH_CI: join(root, "gh-ci.mjs"),
    GH_CI_FIXTURE: join(root, "fixture.json"),
    ...extra,
  });
  /**
   * SCRIPT (a path in the repo) with ARGS in the repo, async, in a process group of its own
   * killed when it ends or the case does: spawnSync's { status, stdout, stderr }.
   * @param {string} script @param {string[]} args @param {Record<string, string>} [extra]
   * @returns {Promise<{ status: number | null, stdout: string, stderr: string }>}
   */
  const run = (script, args, extra) =>
    new Promise((resolve, reject) => {
      const child = spawnGroup("bash", [script, ...args], {
        cwd: repo,
        env: env(extra),
        stdio: ["ignore", "pipe", "pipe"],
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
  const fixture = (f) => writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, ...f }));

  const g = {
    root,
    repo,
    config,
    git,
    commit,
    env,
    run,
    fixture,
    branch: "prd/throwaway-x",
    tip: git("rev-parse", "prd/throwaway-x"),
    /** The branch becomes hotfix/throwaway-x, landed with --pr. */
    hotfix: () => {
      git("branch", "-m", g.branch, "hotfix/throwaway-x");
      g.branch = "hotfix/throwaway-x";
    },
    verdict: (kind, over = {}) => ({
      version: 1,
      commit: g.tip,
      runId: "11",
      tier: "components",
      ranTier: "components",
      kind,
      flaky: [],
      brake: { jobs: [], tests: [], files: [] },
      failed: { tests: [], files: [], jobs: [] },
      ...over,
    }),
    on: (v, sha = g.tip) => ({ byCommit: { [sha]: [{ id: 11, tier: v.tier, verdict: v }] } }),
    /** land.sh with FIXTURE's verdicts, as a PR landing by the user unless ARGS say --local or --no-review. */
    land: (f, args = [], extra = {}) => {
      fixture(f);
      const own =
        args.includes("--local") || args.includes("--no-review") ? [] : ["--no-review", "--by-user"];
      const what = g.branch.startsWith("hotfix/") ? [g.branch, "--pr"] : ["throwaway-x"];
      return run("loops/landing/land.sh", [...what, "-m", "feat(throwaway-x): t", ...own, ...args], {
        PR_HEAD: g.tip,
        PR_BRANCH: g.branch,
        CI_FILE_LOG: fileLog,
        RISA_CI_POLL: "0",
        RISA_NOTICES_DIR: join(root, "notices"),
        // No trunk watcher while the gate waits: its 1 s ticks outlast the stub's
        // answer, and only the watcher's own test (RISA_LAND_WATCH=1) asks for it.
        RISA_LAND_WATCH: "off",
        // No 2 s pause between PR head reads after a sync: the stub's head never moves
        // on its own, so each case that syncs spent its six tries asleep (RISA-3862).
        RISA_LAND_HEAD_SLEEP: "0",
        ...extra,
      });
    },
    merged: () =>
      runShort("git", ["-C", repo, "merge-base", "--is-ancestor", "prd/throwaway-x", "dev"], { limit: 60 })
        .status === 0,
    filed: () =>
      existsSync(fileLog)
        ? readFileSync(fileLog, "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l))
        : [],
    /** The branch checked out at its worktree, as a slice's orchestrator has it. */
    worktree: () => git("worktree", "add", "-q", join(repo, ".loops", "throwaway-x"), "prd/throwaway-x"),
    /** A commit of FILES on the branch, which becomes the tip. */
    onBranch: (files, msg) => {
      git("checkout", "-q", g.branch);
      commit(files, msg);
      git("checkout", "-q", "dev");
      g.tip = git("rev-parse", g.branch);
    },
  };
  return g;
}
