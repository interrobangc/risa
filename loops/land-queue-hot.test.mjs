// landing/land.sh's lost lock and hot lane (landing-queue, slice 4): a landing no longer the
// head (a hot entry passed it, or its entry is gone) stops its gate, cancels its run and
// goes back to the queue, by the watcher's tick or at `commit`; `--hot` with `--by-user`
// or `--by-coordinator` joins ahead of every entry but a head that has begun its merge.
// On test-support/land-fixture.mjs's throwaway repo with the queue on a file (useLandRepo({ queue:
// true })). The stub gh answers for three PRs (#7 prd/throwaway-x, #8 prd/throwaway-y,
// #9 prd/throwaway-z), a merge pushing the branch to origin's dev and logging it; with
// MERGE_HOLD set, a merge waits for that file. Landings that run together go through one
// runGroup'd driver script, each with its own env prefix.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { runGroup } from "./test-support/test-temp.mjs";
import { root, repo, queueFile, git, commit, GH_CI, useLandRepo } from "./test-support/land-fixture.mjs";

useLandRepo({ queue: true });
// Three landings a test, one after another behind the queue: six times the base.
vi.setConfig({
  testTimeout: scaledWait(6 * BASE.testTimeout),
  hookTimeout: scaledWait(BASE.hookTimeout),
});

const GH = `#!/usr/bin/env bash
branch_of() { case $1 in 7) echo prd/throwaway-x ;; 8) echo prd/throwaway-y ;; 9) echo prd/throwaway-z ;; esac; }
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") while (($#)); do [[ $1 != --head ]] || h=$2; shift; done
    case $h in prd/throwaway-x) echo 7 ;; prd/throwaway-y) echo 8 ;; prd/throwaway-z) echo 9 ;; esac ;;
  "pr merge") b=$(branch_of "$3")
    if [[ -n \${MERGE_HOLD:-} ]]; then for _ in $(seq 1 600); do [[ -e $MERGE_HOLD ]] && break; sleep 0.1; done; fi
    git push -q origin "$b:dev" || exit 1; echo "$b" >> "$GH_MERGE_LOG" ;;
  "pr view") if [[ " $* " != *" state "* ]]; then echo "https://example.test/pr/$3"
    elif grep -qx "$(branch_of "$3")" "$GH_MERGE_LOG" 2>/dev/null; then echo MERGED; else echo OPEN; fi ;;
  "run list" | "run view" | "run download" | "run cancel" | "api -X") exec node "$GH_CI" "$@" ;;
  "api graphql") for a in "$@"; do [[ $a != number=* ]] || n=\${a#number=}; done
    b=$(branch_of "$n"); head=$(git ls-remote origin "refs/heads/$b" | cut -f1)
    printf '{"data":{"repository":{"pullRequest":{"number":%s,"url":"https://example.test/pr/%s","state":"OPEN","headRefName":"%s","headRefOid":"%s","reviews":{"nodes":[]},"reviewThreads":{"nodes":[]},"comments":{"nodes":[]},"reactions":{"nodes":[]}}}}}' "$n" "$n" "$b" "$head" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;

// Drop one branch's entry from the queue file, under its lock: node drop.mjs <file> <branch>.
const DROP = `import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const [file, branch] = process.argv.slice(2);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
for (;;) { try { mkdirSync(file + ".lock"); break; } catch { pause(10); } }
const q = JSON.parse(readFileSync(file, "utf8"));
writeFileSync(file, JSON.stringify({ ...q, entries: q.entries.filter((e) => e.branch !== branch) }));
rmSync(file + ".lock", { recursive: true, force: true });
`;

// The stubbed CI, wrapped: with GATE_HOLD set, every CI call waits for that file; with
// DROP_AT_READ set, the first read of the requested run's verdict (run 902) drops that
// branch's entry from the queue (once: the file DROP_MARK).
const WRAP = `import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const { GATE_HOLD, DROP_AT_READ, DROP_MARK } = process.env;
for (let i = 0; GATE_HOLD && !existsSync(GATE_HOLD) && i < 600; i++) pause(100);
if (DROP_AT_READ && !existsSync(DROP_MARK) && args[0] === "run" && args[1] === "download" && args[2] === "902") {
  writeFileSync(DROP_MARK, "");
  spawnSync(process.execPath, [process.env.DROP_JS, process.env.RISA_LAND_QUEUE_FILE, DROP_AT_READ], { stdio: "inherit" });
}
const r = spawnSync(process.execPath, [process.env.GH_CI_REAL, ...args], { stdio: "inherit" });
process.exit(r.status ?? 1);
`;

const SHARED = "web/s.ts";
const LINES = "a\nb\nc\nd\ne\nf\ng\nh\n";
const green = {
  version: 1,
  commit: "",
  runId: "902",
  tier: "full",
  ranTier: "full",
  kind: "green",
  flaky: [],
  brake: { jobs: [], tests: [], files: [] },
  failed: { tests: [], files: [], jobs: [], unnamedJobs: [] },
};

const queue = () => (existsSync(queueFile) ? JSON.parse(readFileSync(queueFile, "utf8")) : null);
const entries = () => queue()?.entries ?? [];
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);
const merges = () => lines(join(root, "merges.log"));
const cancels = () => lines(join(root, "cancels.log"));
const env = (extra = {}) => ({
  ...process.env,
  PATH: `${join(root, "bin")}:${process.env.PATH}`,
  GH_CI: join(root, "gh-ci-wrap.mjs"),
  GH_CI_REAL: join(root, "gh-ci.mjs"),
  GH_CI_FIXTURE: join(root, "fixture.json"),
  GH_MERGE_LOG: join(root, "merges.log"),
  GH_CANCEL_LOG: join(root, "cancels.log"),
  CI_FILE_LOG: join(root, "ci-file.log"),
  DROP_JS: join(root, "drop.mjs"),
  DROP_MARK: join(root, "dropped"),
  RISA_CI_POLL: "0",
  RISA_LAND_WATCH: "1",
  RISA_LAND_QUEUE_POLL: "0.2",
  RISA_NOTICES_DIR: join(root, "notices"),
  RISA_LEASE_ROOT: join(root, "leases"),
  RISA_LOAD_GATE: "off",
  ...extra,
});
/** One landing, alone: landing/land.sh ARGS. */
const land = (args, extra = {}) =>
  runGroup("bash", ["loops/landing/land.sh", ...args], {
    cwd: repo,
    encoding: "utf8",
    env: env(extra),
    limit: Math.ceil(scaledWait(60_000) / 1000),
  });
/** A driver script run from the repo, R its root: landings side by side. */
const drive = (script, extra = {}) =>
  runGroup("bash", ["-c", script], {
    cwd: repo,
    encoding: "utf8",
    env: env({ R: root, ...extra }),
    limit: Math.ceil(scaledWait(150_000) / 1000),
  });
/** One prd/ landing in a driver, PRE its env prefix, MORE its extra flags; out and rc in $R/<x|y|z>.*. */
const prd = (topic, pre = "", more = "") => {
  const k = topic.slice(-1);
  return `${pre} bash loops/landing/land.sh ${topic} -m "feat(${topic}): t" --no-review --by-user ${more} > "$R/${k}.out" 2>&1; echo $? > "$R/${k}.rc"`;
};
const out = (r) => r.stdout + r.stderr;
const said = (k) => (existsSync(join(root, `${k}.out`)) ? readFileSync(join(root, `${k}.out`), "utf8") : "");
const rc = (k) => Number(readFileSync(join(root, `${k}.rc`), "utf8").trim());
const until = (cond) =>
  `for _ in $(seq 1 ${Math.ceil(scaledWait(60_000) / 50)}); do ${cond} && break; sleep 0.05; done`;
const count = (text, s) => text.split(s).length - 1;
const inDev = (ref, at = "dev") =>
  spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", ref, at]).status === 0;

/** A prd/ branch with FILES, its worktree at .loops/<topic>, pushed (its PR's head). */
const prdBranch = (topic, files) => {
  git("checkout", "-qb", `prd/${topic}`);
  commit(files, `work on ${topic}`);
  git("checkout", "-q", "dev");
  git("worktree", "add", "-q", join(repo, ".loops", topic), `prd/${topic}`);
  git("push", "-q", "origin", `prd/${topic}`);
  return git("rev-parse", `prd/${topic}`);
};
/** Three branches, each changing its own line of one shared file: each lands only synced. */
const three = () => {
  prdBranch("throwaway-x", { [SHARED]: LINES.replace("a\n", "x\n") });
  prdBranch("throwaway-y", { [SHARED]: LINES.replace("h\n", "y\n") });
  prdBranch("throwaway-z", { [SHARED]: LINES.replace("d\n", "z\n") });
};

beforeEach(() => {
  writeFileSync(join(root, "bin", "gh"), GH);
  chmodSync(join(root, "bin", "gh"), 0o755);
  writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(root, "gh-ci-wrap.mjs"), WRAP);
  writeFileSync(join(root, "drop.mjs"), DROP);
  writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, requested: green }));
  writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
  commit({ [SHARED]: LINES }, "a shared file");
  git("push", "-q", "origin", "dev");
});

describe("landing/land.sh's hot lane", () => {
  it("a hot landing passes the head mid-gate: the head cancels its run, waits second and lands after one sync; the waiting one lands last", () => {
    three();
    // x's run stays in progress (its own GH_RUN_PENDING) until its cancel; z's CI waits
    // until x has gone back to the queue, so x's cancel finds its own run.
    writeFileSync(join(root, "pending"), "");
    const r = drive(
      `(${prd("throwaway-x", `GH_RUN_PENDING="$R/pending"`)}) &
${until(`grep -q "is the head" "$R/x.out" 2>/dev/null && [[ -e "$R/fixture.json.902" ]]`)}
(${prd("throwaway-y")}) &
${until(`grep -q "at place 1" "$R/y.out" 2>/dev/null`)}
(${prd("throwaway-z", `GATE_HOLD="$R/z-gate"`, "--hot")}) &
${until(`grep -q "at place 1 (head: prd/throwaway-z)" "$R/x.out" 2>/dev/null`)}
bash loops/landing/land.sh --queue > "$R/queue.out" 2>&1
touch "$R/z-gate"
wait`,
    );
    expect(r.status, out(r)).toBe(0);
    expect(rc("z"), said("z")).toBe(0);
    expect(rc("x"), said("x")).toBe(0);
    expect(rc("y"), said("y")).toBe(0);
    expect(merges()).toEqual(["prd/throwaway-z", "prd/throwaway-x", "prd/throwaway-y"]);
    expect(said("z")).toContain("prd/throwaway-z joined fixture's landing queue at place 0 (the head)");
    expect(said("z")).toContain("hot lane: by the user");
    expect(said("x")).toContain(
      "prd/throwaway-x is no longer the landing queue's head (a hot landing passed it): stopping its run",
    );
    expect(cancels().length).toBeGreaterThan(0);
    expect(count(said("x"), "land syncs prd/throwaway-x")).toBe(1);
    expect(said("x").indexOf("stopping its run")).toBeLessThan(said("x").indexOf("land syncs"));
    expect(said("x")).not.toContain("hot lane");
    // While the three waited: the hot entry first, with its mark.
    const listed = readFileSync(join(root, "queue.out"), "utf8").trim().split("\n");
    expect(listed).toHaveLength(3);
    expect(listed[0]).toMatch(/^0 {2}prd\/throwaway-z {2}land {2}\S.* {2}hot \(user\) {2}holding \d+ min$/);
    expect(listed[1]).toMatch(/^1 {2}prd\/throwaway-x {2}land {2}.* {2}waiting \d+ min$/);
    expect(listed[2]).toMatch(/^2 {2}prd\/throwaway-y {2}land {2}.* {2}waiting \d+ min$/);
    expect(listed[1]).not.toContain("hot");
    expect(entries()).toEqual([]);
  });

  it("a head that has begun its merge is not passed: the hot landing lands second", () => {
    const x = prdBranch("throwaway-x", { [SHARED]: LINES.replace("a\n", "x\n") });
    prdBranch("throwaway-y", { [SHARED]: LINES.replace("h\n", "y\n") });
    git("checkout", "-qb", "plan/throwaway-z");
    commit({ "plans/throwaway-z-plan.md": "# Plan: z\n" }, "work on plan/throwaway-z");
    git("checkout", "-q", "dev");
    const r = drive(
      `(${prd("throwaway-x", `MERGE_HOLD="$R/merge-open"`)}) &
${until(`grep -q "is the head" "$R/x.out" 2>/dev/null`)}
(${prd("throwaway-y")}) &
${until(`grep -q "at place 1" "$R/y.out" 2>/dev/null`)}
${until(`grep -q '"mergingAt": "' "$RISA_LAND_QUEUE_FILE" 2>/dev/null`)}
(bash loops/landing/land.sh plan/throwaway-z -m "docs(throwaway-z): t" --hot --by-coordinator > "$R/z.out" 2>&1; echo $? > "$R/z.rc") &
${until(`grep -q "joined" "$R/z.out" 2>/dev/null`)}
touch "$R/merge-open"
wait`,
    );
    expect(r.status, out(r)).toBe(0);
    expect(rc("x"), said("x")).toBe(0);
    expect(rc("z"), said("z")).toBe(0);
    expect(rc("y"), said("y")).toBe(0);
    expect(said("z")).toContain(
      "plan/throwaway-z joined fixture's landing queue at place 1 (head: prd/throwaway-x)",
    );
    expect(said("z")).toContain("hot lane: by a coordinator");
    expect(said("x")).not.toContain("stopping its run");
    expect(merges()).toEqual(["prd/throwaway-x", "prd/throwaway-y"]);
    // z's merge holds x's, and y's synced tip holds z's: x, then z, then y.
    git("fetch", "-q", "origin", "dev");
    const zMerge = git("log", "--merges", "--format=%H %s", "origin/dev")
      .split("\n")
      .find((l) => l.includes("docs(throwaway-z)"))
      ?.split(" ")[0];
    expect(zMerge).toBeTruthy();
    expect(inDev(x, zMerge)).toBe(true);
    expect(inDev(zMerge, "prd/throwaway-y")).toBe(true);
    expect(entries()).toEqual([]);
  });
});

describe("landing/land.sh's lost lock", () => {
  it("a head whose entry is deleted mid-gate cancels its run, joins at the back and lands", () => {
    prdBranch("throwaway-x", { [SHARED]: LINES.replace("a\n", "x\n") });
    prdBranch("throwaway-y", { [SHARED]: LINES.replace("h\n", "y\n") });
    writeFileSync(join(root, "pending"), "");
    // y's CI waits until x has gone back to the queue, so x's cancel finds its own run.
    const r = drive(
      `(${prd("throwaway-x", `GH_RUN_PENDING="$R/pending"`)}) &
${until(`grep -q "is the head" "$R/x.out" 2>/dev/null && [[ -e "$R/fixture.json.902" ]]`)}
(${prd("throwaway-y", `GATE_HOLD="$R/y-gate"`)}) &
${until(`grep -q "at place 1" "$R/y.out" 2>/dev/null`)}
node "$DROP_JS" "$RISA_LAND_QUEUE_FILE" prd/throwaway-x
${until(`grep -q "at place 1 (head: prd/throwaway-y)" "$R/x.out" 2>/dev/null`)}
touch "$R/y-gate"
wait`,
    );
    expect(r.status, out(r)).toBe(0);
    expect(rc("x"), said("x")).toBe(0);
    expect(rc("y"), said("y")).toBe(0);
    expect(said("x")).toContain(
      "prd/throwaway-x's entry is gone from the landing queue (dropped): stopping its run",
    );
    expect(cancels().length).toBeGreaterThan(0);
    expect(merges()).toEqual(["prd/throwaway-y", "prd/throwaway-x"]);
    expect(entries()).toEqual([]);
  });

  it("with the watcher off, a refused commit goes back to the queue and pushes nothing before it holds the lock again", () => {
    prdBranch("throwaway-x", { [SHARED]: LINES.replace("a\n", "x\n") });
    prdBranch("throwaway-y", { [SHARED]: LINES.replace("h\n", "y\n") });
    // x's first read of its verdict drops its entry; its CI waits until y has joined.
    const r = drive(
      `(${prd("throwaway-x", `GATE_HOLD="$R/x-gate" DROP_AT_READ=prd/throwaway-x`)}) &
${until(`grep -q "is the head" "$R/x.out" 2>/dev/null`)}
(${prd("throwaway-y")}) &
${until(`grep -q "at place 1" "$R/y.out" 2>/dev/null`)}
touch "$R/x-gate"
wait`,
      { RISA_LAND_WATCH: "off" },
    );
    expect(r.status, out(r)).toBe(0);
    expect(existsSync(join(root, "dropped"))).toBe(true);
    expect(rc("x"), said("x")).toBe(0);
    expect(rc("y"), said("y")).toBe(0);
    expect(said("x")).toContain(
      "prd/throwaway-x lost the landing queue's lock before its merge: back to the landing queue",
    );
    expect(said("x")).not.toContain("stopping its run");
    // y landed while x waited behind it, and x's tip holds y's: nothing of x went first.
    expect(merges()).toEqual(["prd/throwaway-y", "prd/throwaway-x"]);
    expect(inDev(git("rev-parse", "prd/throwaway-y"), "prd/throwaway-x")).toBe(true);
    expect(entries()).toEqual([]);
  });
});

describe("landing/land.sh's hot flags", () => {
  it("refuses --hot alone naming both words, and --by-coordinator without --hot", () => {
    let r = land(["throwaway-x", "--hot"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--by-user");
    expect(r.stderr).toContain("--by-coordinator");
    r = land(["throwaway-x", "--by-coordinator"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--by-coordinator goes with --hot");
    expect(queue()).toBe(null);
  });
});
