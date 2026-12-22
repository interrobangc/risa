// landing/land.sh's tooling gate reads a passing check already recorded (RISA-1980): at tier
// none, with the landing queue live, a tooling change whose worktree's check record
// (checked_file, `check`'s) names the same tip runs no tooling tests and says it read
// the record; a changed tip runs them, and a tip lacking the trunk is synced first (RISA-2813). On test-support/land-fixture.mjs's throwaway repo with the queue on a file, as
// land-queue-tooling.test.mjs.
//
// The cases run concurrently (RISA-3869): each is a landing of land.sh end to end, most with
// a job before it, all node and git starts with no fixed wait to cut. Each has its own copy
// of the prepared repo (useLandCases), its own `expect`, and its landing and job run async.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, vi } from "vitest";

import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { GH_CI, useLandCases } from "./test-support/land-fixture.mjs";

const LANDING = { timeout: scaledWait(4 * BASE.testTimeout) };
const BRANCH = "prd/throwaway-x";

const GH = `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") echo 7 ;;
  "pr merge") git push -q origin prd/throwaway-x:dev || exit 1; echo prd/throwaway-x >> "$GH_MERGE_LOG" ;;
  "pr view") if [[ " $* " != *" state "* ]]; then echo https://example.test/pr/7
    elif [[ -s "$GH_MERGE_LOG" ]]; then echo MERGED; else echo OPEN; fi ;;
  "run list" | "run view" | "run download" | "run cancel" | "api -X") exec node "$GH_CI" "$@" ;;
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
    land: () =>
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
        { env: env() },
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
    /** The worktree's tooling-run record file (lib.sh's tooling_record_file). */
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
    /** The trunk moves past the branch, on a file the branch doesn't touch, and is pushed. */
    trunkMoves: () => {
      commit({ "web/b.ts": "2" }, "the trunk moves");
      git("push", "-q", "origin", "dev");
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
    expect(out(r)).toContain(`read the passing quick check recorded on ${tip.slice(0, 7)}`);
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });

  it.for([
    ["quick", (/** @type {string} */ base) => `quick ${base} --capped slice hand-off`],
    ["full", () => "full --capped"],
  ])(
    "a capped %s pass recorded on the tip runs them and says so: it left tests to CI (RISA-2174)",
    async ([, rest], context) => {
      const { expect } = context;
      const c = tooling(context);
      const { git, ran, merges, land, record } = c;
      const tip = c.tip();
      await record(`${tip} ${rest(git("rev-parse", "dev"))}`);
      const r = await land();
      expect(r.status, out(r)).toBe(0);
      expect(ran()).toEqual([tip]);
      expect(out(r)).toContain("was capped");
      expect(merges()).toEqual(["prd/throwaway-x"]);
    },
  );

  it("a quick pass on a tip with a merge since the trunk runs them: its check began at the merge", async (context) => {
    const { expect } = context;
    const c = tooling(context);
    const { git, commit, inWt, ran, land, record } = c;
    git("checkout", "-q", "-b", "slice/throwaway-x-1", "dev");
    commit({ "loops/throwaway-other.sh": "#!/usr/bin/env bash\necho other\n" }, "a slice");
    git("checkout", "-q", "dev");
    inWt("merge", "-q", "--no-ff", "-m", "merge the slice", "slice/throwaway-x-1");
    git("push", "-q", "origin", BRANCH);
    const tip = c.tip();
    await record(`${tip} quick ${git("rev-parse", "dev")} after the slice`);
    const r = await land();
    expect(r.status, out(r)).toBe(0);
    expect(ran()).toEqual([tip]);
    expect(out(r)).not.toContain("read the passing");
  });

  it("a record on another tip runs them", async (context) => {
    const { expect } = context;
    const c = tooling(context);
    const { git, ran, merges, land, record } = c;
    const tip = c.tip();
    await record(`${git("rev-parse", "dev")} full`);
    const r = await land();
    expect(r.status, out(r)).toBe(0);
    expect(ran()).toEqual([tip]);
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });

  it("a full pass on the tip, the trunk moved past it, syncs and runs them on the synced tip (RISA-2813)", async (context) => {
    const { expect } = context;
    const c = tooling(context);
    const { git, ran, land, record, trunkMoves } = c;
    const tip = c.tip();
    await record(`${tip} full`);
    trunkMoves();
    const r = await land();
    expect(r.status, out(r)).toBe(0);
    expect(ran(), out(r)).toEqual([c.tip()]);
    expect(git("rev-parse", `${ran()[0]}^1`)).toBe(tip);
  });

  it("a quick pass on a tip the trunk moved past runs them: its diff began at the old trunk", async (context) => {
    const { expect } = context;
    const c = tooling(context);
    const { git, ran, land, record, trunkMoves } = c;
    const tip = c.tip();
    await record(`${tip} quick ${git("rev-parse", "dev")} hand-off`);
    trunkMoves();
    const r = await land();
    expect(ran(), out(r)).toHaveLength(1);
    expect(out(r)).not.toContain("read the passing");
  });
});

describe.concurrent(
  "landing/land.sh's tooling gate reads a passing tooling run by its tree (RISA-2374, RISA-2426)",
  LANDING,
  () => {
    it("a pass on an uncommitted tree, then committed unchanged, isn't run again", async (context) => {
      const { expect } = context;
      const { ran, merges, land, toolingJob, change, commitWt } = tooling(context);
      change("throwaway-more.sh");
      expect((await toolingJob()).status).toBe(0);
      const tip = commitWt();
      const r = await land();
      expect(r.status, out(r)).toBe(0);
      expect(ran()).toEqual([]);
      expect(out(r)).toContain(`run recorded on ${tip.slice(0, 7)}'s tree`);
      expect(merges()).toEqual(["prd/throwaway-x"]);
    });

    it("a pass on a tree that differs from the tip's by one file runs them", async (context) => {
      const { expect } = context;
      const { ran, land, toolingJob, change, commitWt } = tooling(context);
      change("throwaway-more.sh");
      expect((await toolingJob()).status).toBe(0);
      change("throwaway-later.sh");
      const tip = commitWt();
      const r = await land();
      expect(r.status, out(r)).toBe(0);
      expect(ran()).toEqual([tip]);
    });

    it("a pass on the tip's tree, the trunk moved past it, syncs and runs them on the synced tip (RISA-2813)", async (context) => {
      const { expect } = context;
      const c = tooling(context);
      const { git, ran, land, toolingJob, change, commitWt, trunkMoves } = c;
      change("throwaway-more.sh");
      expect((await toolingJob()).status).toBe(0);
      const tip = commitWt();
      trunkMoves();
      const r = await land();
      expect(r.status, out(r)).toBe(0);
      expect(ran(), out(r)).toEqual([c.tip()]);
      expect(git("rev-parse", `${ran()[0]}^1`)).toBe(tip);
    });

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

    it.for([
      ["failed", { TOOLING_FAIL: "1" }, 1],
      ["capped", { TOOLING_CAP: "1" }, 0],
    ])("a %s run on the tip's tree isn't read", async ([, extra, status], context) => {
      const { expect } = context;
      const { ran, land, toolingJob, change, commitWt } = tooling(context);
      change("throwaway-more.sh");
      expect((await toolingJob(extra)).status).toBe(status);
      const tip = commitWt();
      const r = await land();
      expect(r.status, out(r)).toBe(0);
      expect(ran()).toEqual([tip]);
      expect(out(r)).not.toContain("not run again");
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
    commitWt();
    const r = await land();
    expect(r.status, out(r)).toBe(0);
    expect(ran(), out(r)).toEqual([]);
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });

  it("a script that hides the check's failure isn't recorded", async (context) => {
    const { expect } = context;
    const { config, toolingJob, runFile } = tooling(context);
    startedProject(config);
    const r = await toolingJob({ TOOLING_FAIL: "1" }, { cmd: ["sh", "-c", `${START} && ${CHECK} || true`] });
    expect(r.status, out(r)).toBe(0);
    expect(existsSync(runFile())).toBe(false);
  });

  it.for([
    ["full", false, 0],
    ["full --capped", false, 1],
    ["full", true, 1],
  ])("a `%s` record on a commit since amended (edited: %s) runs %i", async ([mode, edit, runs], context) => {
    const { expect } = context;
    const { git, inWt, tip, ran, land, record, change } = tooling(context);
    await record(`${tip()} ${mode}`);
    if (edit) change("throwaway-later.sh");
    inWt("add", "-A");
    inWt("commit", "-q", "--amend", "-m", "the same work, reworded");
    git("push", "-qf", "origin", BRANCH);
    const r = await land();
    expect(r.status, out(r)).toBe(0);
    expect(ran(), out(r)).toHaveLength(runs);
  });
});

describe.concurrent("the tooling-run record fails loudly (RISA-2432)", LANDING, () => {
  it("a record that won't write says so in the job's output; the run still passes", async (context) => {
    const { expect } = context;
    const { toolingJob, runFile } = tooling(context);
    mkdirSync(runFile());
    const r = await toolingJob();
    expect(r.status, out(r)).toBe(0);
    expect(out(r)).toContain(`tooling record: not written to ${runFile()}`);
  });

  it("a tooling command that won't spawn records a fail and leaves no temp dir", async (context) => {
    const { expect } = context;
    const { root, config, toolingJob, runFile } = tooling(context);
    setTooling(config, "risa-no-such-tool");
    const tmp = join(root, "tmp");
    mkdirSync(tmp);
    const r = await toolingJob({ TMPDIR: tmp }, { cmd: ["risa-no-such-tool"] });
    expect(r.status, out(r)).toBe(127);
    expect(readFileSync(runFile(), "utf8")).toMatch(/^\S+ fail risa-no-such-tool$/m);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it("a run from a subfolder isn't recorded as the top's", async (context) => {
    const { expect } = context;
    const { wt, toolingJob, runFile } = tooling(context);
    const r = await toolingJob({}, { cwd: join(wt, "loops") });
    expect(r.status, out(r)).toBe(0);
    expect(existsSync(runFile())).toBe(false);
  });
});
