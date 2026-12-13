// landing/land.sh's tooling gate reads a passing check already recorded (RISA-1980): at tier
// none, with the landing queue live, a tooling change whose worktree's check record
// (checked_file, `check`'s) names the same tip runs no tooling tests and says it read
// the record; a changed tip runs them, and a tip lacking the trunk is synced first (RISA-2813). On test-support/land-fixture.mjs's throwaway repo with the queue on a file, as
// land-queue-tooling.test.mjs; every child the test starts runs through runGroup.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { runGroup } from "./test-support/test-temp.mjs";
import { root, repo, config, GH_CI, useLandRepo } from "./test-support/land-fixture.mjs";

useLandRepo({ queue: true });
vi.setConfig({
  testTimeout: scaledWait(4 * BASE.testTimeout),
  hookTimeout: scaledWait(BASE.hookTimeout),
});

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

const run = (cmd, args, opts = {}) => {
  const r = runGroup(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], limit: 60, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: exit ${r.status}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const git = (...a) => run("git", ["-C", repo, ...a]);
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);
const ran = () => lines(join(root, "tooling.log"));
const merges = () => lines(join(root, "merges.log"));
const env = () => ({
  ...process.env,
  PATH: `${join(root, "bin")}:${process.env.PATH}`,
  GH_CI: join(root, "gh-ci.mjs"),
  GH_CI_FIXTURE: join(root, "fixture.json"),
  GH_MERGE_LOG: join(root, "merges.log"),
  TOOLING_SH: join(root, "tooling.sh"),
  TOOLING_LOG: join(root, "tooling.log"),
  RISA_CI_POLL: "0",
  RISA_LAND_WATCH: "off",
  RISA_LAND_QUEUE_POLL: "0.2",
  RISA_NOTICES_DIR: join(root, "notices"),
  RISA_LEASE_ROOT: join(root, "leases"),
  RISA_LOAD_GATE: "off",
});
const land = () =>
  runGroup(
    "bash",
    ["loops/landing/land.sh", "throwaway-x", "-m", "feat(throwaway-x): t (B-1)", "--no-review", "--by-user"],
    {
      cwd: repo,
      encoding: "utf8",
      env: env(),
      limit: 90,
    },
  );
const out = (r) => r.stdout + r.stderr;
const wt = () => join(repo, ".loops", "throwaway-x");

/** prd/throwaway-x changing a tooling file, its worktree at .loops/throwaway-x, pushed; its tip. */
const prdBranch = () => {
  git("checkout", "-qb", "prd/throwaway-x");
  const path = join(repo, "loops/throwaway-tool.sh");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "#!/usr/bin/env bash\necho tool\n");
  git("add", "-A");
  git("commit", "-qm", "work on throwaway-x");
  git("checkout", "-q", "dev");
  git("worktree", "add", "-q", wt(), "prd/throwaway-x");
  git("push", "-q", "origin", "prd/throwaway-x");
  return git("rev-parse", "prd/throwaway-x");
};
/** Writes the worktree's check record (`check`'s file, lib.sh's checked_file) as LINE. */
const record = (line) => {
  const file = run("bash", ["-c", 'source loops/shared/lib.sh && checked_file "$1"', "_", wt()], {
    cwd: repo,
    env: env(),
  });
  writeFileSync(file, `${line}\n`);
};

const JOB = fileURLToPath(new URL("./dispatch/job.mjs", import.meta.url));
/**
 * The project's tooling tests (the config's toolingTests) as a job in the worktree (or
 * CWD), as `risa job run` runs them (or CMD), with EXTRA in its env; then the tooling
 * log emptied, so `ran()` counts only the landing's runs. Its status, or with WHOLE its
 * result.
 * @param {Record<string, string>} [extra]
 */
const toolingJob = (extra = {}, { cwd = wt(), cmd = ["bash", "-c", 'bash "$TOOLING_SH"'] } = {}) => {
  const r = runGroup(process.execPath, [JOB, "run", "--timeout", "60", "--", ...cmd], {
    cwd,
    encoding: "utf8",
    env: { ...env(), RISA_JOBS_DIR: join(root, "jobs"), ...extra },
    limit: 70,
  });
  writeFileSync(join(root, "tooling.log"), "");
  return r;
};
/** The worktree's tooling-run record file (lib.sh's tooling_record_file). */
const runFile = () =>
  join(
    run("git", ["-C", wt(), "rev-parse", "--absolute-git-dir"]),
    `${JSON.parse(readFileSync(config, "utf8")).name}-tooling-run`,
  );
/** Writes FILE in the worktree, uncommitted. */
const change = (/** @type {string} */ file) =>
  writeFileSync(join(wt(), "loops", file), `#!/usr/bin/env bash\necho ${file}\n`);
/** Commits the worktree's changes and pushes; the tip. */
const commitWt = () => {
  run("git", ["-C", wt(), "add", "-A"]);
  run("git", ["-C", wt(), "commit", "-qm", "more work"]);
  git("push", "-q", "origin", "prd/throwaway-x");
  return git("rev-parse", "prd/throwaway-x");
};

/** The trunk moves past the branch, on a file the branch doesn't touch, and is pushed. */
const trunkMoves = () => {
  writeFileSync(join(repo, "web/b.ts"), "2");
  git("add", "-A");
  git("commit", "-qm", "the trunk moves");
  git("push", "-q", "origin", "dev");
};

beforeEach(() => {
  writeFileSync(join(root, "bin", "gh"), GH);
  writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(root, "tooling.sh"), TOOLING);
  writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {} }));
  writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
  const c = JSON.parse(readFileSync(config, "utf8"));
  writeFileSync(
    config,
    JSON.stringify({ ...c, commands: { ...c.commands, toolingTests: 'bash "$TOOLING_SH"' } }),
  );
});

describe("landing/land.sh's tooling gate reads a passing check record", () => {
  it("a quick pass recorded on the tip, which holds the trunk, isn't run again", () => {
    const tip = prdBranch();
    record(`${tip} quick ${git("rev-parse", "dev")} hotfix hand-off`);
    const r = land();
    expect(r.status, out(r)).toBe(0);
    expect(ran()).toEqual([]);
    expect(out(r)).toContain(`read the passing quick check recorded on ${tip.slice(0, 7)}`);
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });

  it.each([
    ["quick", (/** @type {string} */ base) => `quick ${base} --capped slice hand-off`],
    ["full", () => "full --capped"],
  ])(
    "a capped %s pass recorded on the tip runs them and says so: it left tests to CI (RISA-2174)",
    (_, rest) => {
      const tip = prdBranch();
      record(`${tip} ${rest(git("rev-parse", "dev"))}`);
      const r = land();
      expect(r.status, out(r)).toBe(0);
      expect(ran()).toEqual([tip]);
      expect(out(r)).toContain("was capped");
      expect(merges()).toEqual(["prd/throwaway-x"]);
    },
  );

  it("a quick pass on a tip with a merge since the trunk runs them: its check began at the merge", () => {
    prdBranch();
    git("checkout", "-q", "-b", "slice/throwaway-x-1", "dev");
    writeFileSync(join(repo, "loops/throwaway-other.sh"), "#!/usr/bin/env bash\necho other\n");
    git("add", "-A");
    git("commit", "-qm", "a slice");
    git("checkout", "-q", "dev");
    run("git", ["-C", wt(), "merge", "-q", "--no-ff", "-m", "merge the slice", "slice/throwaway-x-1"]);
    git("push", "-q", "origin", "prd/throwaway-x");
    const tip = git("rev-parse", "prd/throwaway-x");
    record(`${tip} quick ${git("rev-parse", "dev")} after the slice`);
    const r = land();
    expect(r.status, out(r)).toBe(0);
    expect(ran()).toEqual([tip]);
    expect(out(r)).not.toContain("read the passing");
  });

  it("a record on another tip runs them", () => {
    const tip = prdBranch();
    record(`${git("rev-parse", "dev")} full`);
    const r = land();
    expect(r.status, out(r)).toBe(0);
    expect(ran()).toEqual([tip]);
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });

  it("a full pass on the tip, the trunk moved past it, syncs and runs them on the synced tip (RISA-2813)", () => {
    const tip = prdBranch();
    record(`${tip} full`);
    trunkMoves();
    const r = land();
    expect(r.status, out(r)).toBe(0);
    expect(ran(), out(r)).toEqual([git("rev-parse", "prd/throwaway-x")]);
    expect(git("rev-parse", `${ran()[0]}^1`)).toBe(tip);
  });

  it("a quick pass on a tip the trunk moved past runs them: its diff began at the old trunk", () => {
    const tip = prdBranch();
    record(`${tip} quick ${git("rev-parse", "dev")} hand-off`);
    trunkMoves();
    const r = land();
    expect(ran(), out(r)).toHaveLength(1);
    expect(out(r)).not.toContain("read the passing");
  });
});

describe("landing/land.sh's tooling gate reads a passing tooling run by its tree (RISA-2374, RISA-2426)", () => {
  it("a pass on an uncommitted tree, then committed unchanged, isn't run again", () => {
    prdBranch();
    change("throwaway-more.sh");
    expect(toolingJob().status).toBe(0);
    const tip = commitWt();
    const r = land();
    expect(r.status, out(r)).toBe(0);
    expect(ran()).toEqual([]);
    expect(out(r)).toContain(`run recorded on ${tip.slice(0, 7)}'s tree`);
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });

  it("a pass on a tree that differs from the tip's by one file runs them", () => {
    prdBranch();
    change("throwaway-more.sh");
    expect(toolingJob().status).toBe(0);
    change("throwaway-later.sh");
    const tip = commitWt();
    const r = land();
    expect(r.status, out(r)).toBe(0);
    expect(ran()).toEqual([tip]);
  });

  it("a pass on the tip's tree, the trunk moved past it, syncs and runs them on the synced tip (RISA-2813)", () => {
    prdBranch();
    change("throwaway-more.sh");
    expect(toolingJob().status).toBe(0);
    const tip = commitWt();
    trunkMoves();
    const r = land();
    expect(r.status, out(r)).toBe(0);
    expect(ran(), out(r)).toEqual([git("rev-parse", "prd/throwaway-x")]);
    expect(git("rev-parse", `${ran()[0]}^1`)).toBe(tip);
  });

  it.each([
    ["failed", { TOOLING_FAIL: "1" }, 1],
    ["capped", { TOOLING_CAP: "1" }, 0],
  ])("a %s run on the tip's tree isn't read", (_, extra, status) => {
    prdBranch();
    change("throwaway-more.sh");
    expect(toolingJob(extra).status).toBe(status);
    const tip = commitWt();
    const r = land();
    expect(r.status, out(r)).toBe(0);
    expect(ran()).toEqual([tip]);
    expect(out(r)).not.toContain("not run again");
  });
});

describe("the tooling-run record fails loudly (RISA-2432)", () => {
  it("a record that won't write says so in the job's output; the run still passes", () => {
    prdBranch();
    mkdirSync(runFile());
    const r = toolingJob();
    expect(r.status, out(r)).toBe(0);
    expect(out(r)).toContain(`tooling record: not written to ${runFile()}`);
  });

  it("a tooling command that won't spawn records a fail and leaves no temp dir", () => {
    prdBranch();
    const c = JSON.parse(readFileSync(config, "utf8"));
    writeFileSync(
      config,
      JSON.stringify({ ...c, commands: { ...c.commands, toolingTests: "risa-no-such-tool" } }),
    );
    const tmp = join(root, "tmp");
    mkdirSync(tmp);
    const r = toolingJob({ TMPDIR: tmp }, { cmd: ["risa-no-such-tool"] });
    expect(r.status, out(r)).toBe(127);
    expect(readFileSync(runFile(), "utf8")).toMatch(/^\S+ fail risa-no-such-tool$/m);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it("a run from a subfolder isn't recorded as the top's", () => {
    prdBranch();
    const r = toolingJob({}, { cwd: join(wt(), "loops") });
    expect(r.status, out(r)).toBe(0);
    expect(existsSync(runFile())).toBe(false);
  });
});
