// landing/land.sh's tooling gate reads a passing check already recorded (RISA-1980): at tier
// none, with the landing queue live, a tooling change whose worktree's check record
// (checked_file, `check`'s) names the same tip runs no tooling tests and says it read
// the record. Which record counts is landing/tip-checks.test.mjs's, on values; here a landing reads
// each kind of record, and one runs the tests past one. On test-support/land-fixture.mjs's throwaway
// repo with the queue on a file, as land-queue-tooling.test.mjs.
//
// The cases run concurrently (RISA-3869): landings of land.sh end to end, some with
// a job before them, or runs of the job's runner, all node and git starts with no fixed wait to cut. Each has its own copy
// of the prepared repo (useLandCases), its own `expect`, and its landing and job run async.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, vi } from "vitest";

import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { GH_CI, GH_RUNS, useLandCases } from "./test-support/land-fixture.mjs";
import { lineWith } from "./test-support/line-with.ts";

const LANDING = { timeout: scaledWait(4 * BASE.testTimeout) };
const BRANCH = "prd/throwaway-x";

const GH = `#!/usr/bin/env bash
${GH_RUNS}case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") echo 7 ;;
  "pr merge") git push -q origin prd/throwaway-x:dev || exit 1; echo prd/throwaway-x >> "$GH_MERGE_LOG" ;;
  "pr view") if [[ " $* " != *" state "* ]]; then echo https://example.test/pr/7
    elif [[ -s "$GH_MERGE_LOG" ]]; then echo MERGED; else echo OPEN; fi ;;
  "run list" | "run view" | "run download" | "run cancel" | "api -X") gh_runs "$@" ;;
  "api graphql") head=$(git ls-remote origin refs/heads/prd/throwaway-x | cut -f1)
    printf '{"data":{"repository":{"pullRequest":{"number":7,"url":"https://example.test/pr/7","state":"OPEN","headRefName":"prd/throwaway-x","headRefOid":"%s","reviews":{"nodes":[]},"reviewThreads":{"nodes":[]},"comments":{"nodes":[]},"reactions":{"nodes":[]}}}}}' "$head" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;
const TOOLING = `#!/usr/bin/env bash
echo "$(git rev-parse HEAD)" >> "$TOOLING_LOG"
[[ -z $TOOLING_CAP ]] || : > "$RISA_CHECK_CAPPED"
[[ -z $TOOLING_FAIL ]]
`;

const RUNNER = fileURLToPath(new URL("./checks/tooling-job.ts", import.meta.url));
const JOB = fileURLToPath(new URL("./commands/job-front.ts", import.meta.url));
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);
const out = (r) => r.stdout + r.stderr;
/** Sets COMMANDS in CONFIG's commands (undefined: the key goes). */
const setCommands = (
  /** @type {string} */ config,
  /** @type {Record<string, string | undefined>} */ commands,
) => {
  const c = JSON.parse(readFileSync(config, "utf8"));
  writeFileSync(config, JSON.stringify({ ...c, commands: { ...c.commands, ...commands } }));
};
/** Sets the toolingTests command in CONFIG. */
const setTooling = (/** @type {string} */ config, /** @type {string} */ toolingTests) =>
  setCommands(config, { toolingTests });
/** A project whose one check, behind its test database's start, is its tooling tests too. */
const START = "echo started";
const CHECK = 'bash "$TOOLING_SH"';
const startedProject = (/** @type {string} */ config) =>
  setCommands(config, { toolingTests: undefined, check: CHECK, datastoreStart: START });

// Every case's start, made once per file: the stubs, and prd/throwaway-x changing a tooling
// file, pushed.
const landCase = useLandCases((c) => {
  writeFileSync(join(c.root, "bin", "gh"), GH);
  writeFileSync(join(c.root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(c.root, "tooling.sh"), TOOLING);
  writeFileSync(join(c.root, "fixture.json"), JSON.stringify({ byCommit: {} }));
  writeFileSync(join(c.repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
  setTooling(c.config, 'bash "$TOOLING_SH"');
  c.branch({ "loops/throwaway-tool.sh": "#!/usr/bin/env bash\necho tool\n" });
  c.git("push", "-q", "origin", BRANCH);
});

/**
 * A case's repo (CONTEXT's own copy), the branch's worktree at .loops/throwaway-x, and the
 * helpers over them.
 * @param {import("vitest").TestContext} context
 */
function tooling(context) {
  const c = landCase(context);
  const { root, repo, config, git, commit } = c;
  const wt = join(repo, ".loops", "throwaway-x");
  git("worktree", "add", "-q", wt, BRANCH);
  const inWt = (/** @type {string[]} */ ...a) => git("-C", wt, ...a);
  const tip = () => git("rev-parse", BRANCH);
  const log = join(root, "tooling.log");
  const env = (extra = {}) =>
    c.env({
      // Off the fixture's seam: the landing merges, and the queue is live on a file.
      RISA_PR_THROWAWAY: "",
      RISA_LAND_QUEUE_FILE: join(root, "land-queue.json"),
      GH_CI: join(root, "gh-ci.mjs"),
      GH_CI_FIXTURE: join(root, "fixture.json"),
      GH_MERGE_LOG: join(root, "merges.log"),
      TOOLING_SH: join(root, "tooling.sh"),
      TOOLING_LOG: log,
      RISA_CI_POLL: "0",
      RISA_LAND_WATCH: "off",
      RISA_LAND_HEAD_SLEEP: "0",
      RISA_LAND_QUEUE_POLL: "0.2",
      RISA_NOTICES_DIR: join(root, "notices"),
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_LOAD_GATE: "off",
      ...extra,
    });
  return {
    root,
    config,
    git,
    commit,
    wt,
    inWt,
    tip,
    ran: () => lines(log),
    merges: () => lines(join(root, "merges.log")),
    land: (extra = {}) =>
      c.run(
        "bash",
        [
          "loops/landing/land.sh",
          "throwaway-x",
          "-m",
          "feat(throwaway-x): t (B-1)",
          "--no-review",
          "--by-user",
        ],
        { env: env(extra) },
      ),
    /** Writes the worktree's check record (`check`'s file, lib.sh's checked_file) as LINE. */
    record: async (/** @type {string} */ line) => {
      const script = 'source loops/shared/lib.sh && checked_file "$1"';
      const r = await c.run("bash", ["-c", script, "_", wt], { env: env() });
      if (r.status !== 0) throw new Error(`checked_file: exit ${r.status}: ${r.stderr}`);
      writeFileSync(r.stdout.trim(), `${line}\n`);
    },
    /**
     * The project's tooling tests (the config's toolingTests) as a job in the worktree (or
     * CWD), as `risa job run` runs them (or CMD), with EXTRA in its env; then the tooling
     * log emptied, so `ran()` counts only the landing's runs. Its result.
     * @param {Record<string, string>} [extra]
     */
    toolingJob: async (
      extra = {},
      {
        cwd = wt,
        cmd = ["bash", "-c", 'bash "$TOOLING_SH"'],
        args = ["run", "--timeout", "60", "--", ...cmd],
      } = {},
    ) => {
      const r = await c.run(process.execPath, [JOB, ...args], {
        cwd,
        env: env({ RISA_JOBS_DIR: join(root, "jobs"), ...extra }),
      });
      writeFileSync(log, "");
      return r;
    },
    /**
     * The same command by the runner alone that a job puts round it (checks/tooling-job.ts), with EXTRA
     * in its env: its result.
     * @param {Record<string, string>} [extra]
     */
    toolingRun: (extra = {}, { cwd = wt, cmd = ["bash", "-c", 'bash "$TOOLING_SH"'] } = {}) =>
      c.run(process.execPath, [RUNNER, "--", ...cmd], { cwd, env: env(extra) }),
    /** The worktree's tooling-run record file. */
    runFile: () =>
      join(
        inWt("rev-parse", "--absolute-git-dir"),
        `${JSON.parse(readFileSync(config, "utf8")).name}-tooling-run`,
      ),
    /** Writes FILE in the worktree, uncommitted. */
    change: (/** @type {string} */ file) =>
      writeFileSync(join(wt, "loops", file), `#!/usr/bin/env bash\necho ${file}\n`),
    /** Commits the worktree's changes and pushes; the tip. */
    commitWt: () => {
      inWt("add", "-A");
      inWt("commit", "-qm", "more work");
      git("push", "-q", "origin", BRANCH);
      return tip();
    },
  };
}

describe.concurrent("landing/land.sh's tooling gate reads a passing check record", LANDING, () => {
  it("a quick pass recorded on the tip, which holds the trunk, isn't run again", async (context) => {
    const { expect } = context;
    const c = tooling(context);
    const { git, ran, merges, land, record } = c;
    const tip = c.tip();
    await record(`${tip} quick ${git("rev-parse", "dev")} hotfix hand-off`);
    const r = await land();
    expect(r.status, out(r)).toBe(0);
    expect(ran()).toEqual([]);
    expect(out(r)).toEqual(lineWith("not run again", "quick", tip.slice(0, 7)));
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });

  it("a quick pass on a tip with a merge since the trunk runs them: its check began at the merge; a full pass recorded on a commit since amended, its tree the same, doesn't (RISA-4624)", async (context) => {
    const { expect } = context;
    const c = tooling(context);
    const { git, commit, inWt, ran, merges, land, record } = c;
    git("checkout", "-q", "-b", "slice/throwaway-x-1", "dev");
    commit({ "loops/throwaway-other.sh": "#!/usr/bin/env bash\necho other\n" }, "a slice");
    git("checkout", "-q", "dev");
    inWt("merge", "-q", "--no-ff", "-m", "merge the slice", "slice/throwaway-x-1");
    git("push", "-q", "origin", BRANCH);
    const tip = c.tip();
    await record(`${tip} quick ${git("rev-parse", "dev")} after the slice`);
    // Red, so nothing lands and the same branch goes on.
    const red = await land({ TOOLING_FAIL: "1" });
    expect(red.status, out(red)).toBe(5);
    expect(ran()).toEqual([tip]);
    expect(out(red)).not.toContain("not run again");
    expect(merges()).toEqual([]);

    await record(`${tip} full`);
    inWt("commit", "-q", "--amend", "-m", "the same work, reworded");
    git("push", "-qf", "origin", BRANCH);
    expect(c.tip()).not.toBe(tip);
    const r = await land();
    expect(r.status, out(r)).toBe(0);
    expect(ran(), out(r)).toEqual([tip]);
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });
});

describe.concurrent(
  "landing/land.sh's tooling gate reads a passing tooling run by its tree (RISA-2374, RISA-2426)",
  LANDING,
  () => {
    it("a run stopped halfway, even killed, leaves no pass to read, an older one on the same tree included", async (context) => {
      const { expect } = context;
      const c = tooling(context);
      const { root, config, toolingJob, runFile } = c;
      const up = join(root, "up");
      const command = `[ -z "$HOLD" ] && exit 0; trap "" TERM; touch "${up}"; until [ -e "${root}/never" ] || [ ! -d "${root}" ]; do sleep 0.05; done`;
      setTooling(config, command);
      const jobs = { RISA_JOBS_DIR: join(root, "jobs"), RISA_JOB_POLL_MS: "50", RISA_JOB_KILL_GRACE: "1" };
      expect((await toolingJob(jobs, { cmd: ["bash", "-c", command] })).status).toBe(0);
      expect(lines(runFile()).join()).toContain(" pass ");
      const running = toolingJob({ ...jobs, HOLD: "1" }, { cmd: ["bash", "-c", command] });
      await vi.waitUntil(() => existsSync(up), { timeout: scaledWait(30_000), interval: 50 });
      const ids = readdirSync(jobs.RISA_JOBS_DIR).flatMap((f) => /^(\w.*)\.json$/.exec(f)?.[1] ?? []);
      const id = ids.find((i) => !existsSync(join(jobs.RISA_JOBS_DIR, `${i}.exit`)));
      const stopped = await toolingJob(jobs, { args: ["stop", String(id)] });
      expect(stopped.status, out(stopped)).toBe(0);
      expect((await running).status).not.toBe(0);
      expect(lines(runFile()).join()).not.toContain(" pass ");
    });

    it("a failed run, a capped one and one whose command won't spawn are recorded as no pass, and leave no temp dir", async (context) => {
      const { expect } = context;
      const { root, config, toolingRun, change, runFile } = tooling(context);
      change("throwaway-more.sh");
      const tmp = join(root, "tmp");
      mkdirSync(tmp);
      const said = () => lines(runFile()).join();
      expect((await toolingRun({ TMPDIR: tmp })).status).toBe(0);
      expect(said()).toMatch(/^\S+ pass /);
      expect((await toolingRun({ TMPDIR: tmp, TOOLING_CAP: "1" })).status).toBe(0);
      expect(said()).toMatch(/^\S+ capped /);
      expect((await toolingRun({ TMPDIR: tmp, TOOLING_FAIL: "1" })).status).toBe(1);
      expect(said()).toMatch(/^\S+ fail /);
      setTooling(config, "risa-no-such-tool");
      const r = await toolingRun({ TMPDIR: tmp }, { cmd: ["risa-no-such-tool"] });
      expect(r.status, out(r)).toBe(127);
      expect(said()).toMatch(/^\S+ fail risa-no-such-tool$/);
      expect(readdirSync(tmp)).toEqual([]);
    });
  },
);

describe.concurrent("a full check run before the commit counts by its tree (RISA-4624)", LANDING, () => {
  it("one run behind the datastore's start, then committed unchanged, isn't run again", async (context) => {
    const { expect } = context;
    const { config, ran, merges, land, toolingJob, change, commitWt } = tooling(context);
    startedProject(config);
    change("throwaway-more.sh");
    expect((await toolingJob({}, { cmd: ["sh", "-c", `${START} && ${CHECK}`] })).status).toBe(0);
    const tip = commitWt();
    const r = await land();
    expect(r.status, out(r)).toBe(0);
    expect(ran(), out(r)).toEqual([]);
    expect(out(r)).toEqual(lineWith("not run again", `${tip.slice(0, 7)}'s tree`));
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });
});

describe.concurrent("a tooling run with no record (RISA-2432)", LANDING, () => {
  it("a run from a subfolder and a script that hides the check's failure aren't recorded; a record that won't write says so, and the run still passes", async (context) => {
    const { expect } = context;
    const { config, wt, toolingRun, runFile } = tooling(context);
    const sub = await toolingRun({}, { cwd: join(wt, "loops") });
    expect(sub.status, out(sub)).toBe(0);
    expect(existsSync(runFile())).toBe(false);

    startedProject(config);
    const cmd = ["sh", "-c", `${START} && ${CHECK} || true`];
    const hides = await toolingRun({ TOOLING_FAIL: "1" }, { cmd });
    expect(hides.status, out(hides)).toBe(0);
    expect(existsSync(runFile())).toBe(false);

    mkdirSync(runFile());
    const r = await toolingRun();
    expect(r.status, out(r)).toBe(0);
    expect(out(r)).toEqual(lineWith("not written", runFile()));
  });
});
