// landing/land.sh in the landing queue (landing-queue, slice 3): the landing joins the project's
// queue after the refusals that test nothing, syncs and tests only at the head, asks the
// queue's go before the merge, pushes a local landing itself, and leaves as soon as its
// merge has gone in. On test-support/land-fixture.mjs's throwaway repo with the queue on a file
// (usePreparedLandRepo: RISA_LAND_QUEUE_FILE). The stub gh here answers for two
// PRs (#7 prd/throwaway-x, #8 prd/throwaway-y), a merge pushing the branch to origin's
// dev and logging it; the stubbed CI is wrapped to log each requested run's commit.
// Landings that run together go through one runGroup'd driver script.
// A landing is hundreds of process starts in a row, so the stubs here start as few as they
// can: the sync is one git merge, and gh answers in bash what needs no node (RISA-4660).
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadConfig } from "../config/config.ts";
import { lineInFile } from "./land-line.ts";
import { storeNameOf } from "../fleet/peers.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { recordVerdict } from "../asks/skeptics.ts";
import { runGroup } from "../test-support/test-temp.mjs";
import {
  root,
  repo,
  config,
  queueFile,
  git,
  commit,
  GH_CI,
  usePreparedLandRepo,
} from "../test-support/land-fixture.mjs";

// What every case starts from, made once for the file: the stubs, and the shared file
// committed and pushed to origin's dev.
usePreparedLandRepo(
  () => {
    writeFileSync(join(root, "bin", "gh"), GH);
    writeFileSync(join(root, "bin", "pnpm"), PNPM);
    chmodSync(join(root, "bin", "pnpm"), 0o755);
    writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
    writeFileSync(join(root, "gh-ci-wrap.mjs"), WRAP);
    writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, requested: green }));
    writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
    // No commit, fetch or merge starts git's own housekeeping.
    git("config", "maintenance.auto", "false");
    commit({ [SHARED]: LINES, "web/x.test.ts": "t", "bin/risa": RISA }, "a shared file");
    git("push", "-q", "origin", "dev");
  },
  { queue: true },
);
// Each test runs one to three landings (each dozens of node and git starts), some side
// by side: four times the base (land-unsynced.test.mjs, one landing a test, takes twice).
const TEST_MS = scaledWait(4 * BASE.testTimeout);
vi.setConfig({ testTimeout: TEST_MS, hookTimeout: scaledWait(BASE.hookTimeout) });
/** A landing's or a driver's own limit in seconds, as scaled as its test's and under it. */
const LIMIT = Math.floor((0.9 * TEST_MS) / 1000);
/** Tries every EVERY ms that last MS, scaled: a script's wait on another landing. */
const tries = (ms, every) => Math.ceil(scaledWait(ms) / every);

// The launcher land's sync runs: the merge alone. The sync itself, and what land says of one
// that stops, are land-unsynced-sync.test.mjs's.
const RISA = `#!/usr/bin/env bash
[[ $* == "--no-pin sync --force" ]] || { echo "unexpected risa $*" >&2; exit 1; }
exec git merge -q --no-ff -m "chore(throwaway): merge dev" dev
`;

// A list of every run is empty, with no node start, unless a hold has the call wait (WRAP).
const GH = `#!/usr/bin/env bash
branch_of() { case $1 in 7) echo prd/throwaway-x ;; 8) echo prd/throwaway-y ;; esac; }
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") while (($#)); do [[ $1 != --head ]] || h=$2; shift; done
    case $h in prd/throwaway-x) echo 7 ;; prd/throwaway-y) echo 8 ;; esac ;;
  "pr merge") b=$(branch_of "$3"); git push -q origin "$b:dev" || exit 1; echo "$b" >> "$GH_MERGE_LOG" ;;
  "pr view") if [[ " $* " != *" state "* ]]; then echo "https://example.test/pr/$3"
    elif grep -qx "$(branch_of "$3")" "$GH_MERGE_LOG" 2>/dev/null; then echo MERGED; else echo OPEN; fi ;;
  "run list") [[ " $* " != *" --commit "* && " $* " != *" --branch "* && -z $CI_HOLD$GATE_HOLD ]] || exec node "$GH_CI" "$@"
    echo "[]" ;;
  "run view" | "run download" | "run cancel" | "api -X") exec node "$GH_CI" "$@" ;;
  "pr comment") [[ -z "$CODEX_DIR" ]] || git ls-remote origin "refs/heads/$(branch_of "$5")" | cut -f1 > "$CODEX_DIR/asked-$5" ;;
  "api graphql") for a in "$@"; do [[ $a != number=* ]] || n=\${a#number=}; done
    b=$(branch_of "$n"); head=$(git ls-remote origin "refs/heads/$b" | cut -f1)
    if [[ -n "$CODEX_DIR" ]]; then
      of=asked; [[ -e "$CODEX_DIR/asked-$n" ]] || of=clean
      sha=$(<"$CODEX_DIR/$of-$n"); pr=$(<"$CODEX_DIR/$of.json")
      pr=\${pr//@SHA@/$sha}; printf '%s' "\${pr//@HEAD@/$head}"; exit 0
    fi
    printf '{"data":{"repository":{"pullRequest":{"number":%s,"url":"https://example.test/pr/%s","state":"OPEN","headRefName":"%s","headRefOid":"%s","reviews":{"nodes":[]},"reviewThreads":{"nodes":[]},"comments":{"nodes":[]},"reactions":{"nodes":[]}}}}}' "$n" "$n" "$b" "$head" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;

// With $CODEX_DIR set, PR #7 as Codex left it: clean.json, its clean summary on the sha in
// clean-7, until a `pr comment` (an "@codex review") writes the head it asked about to
// asked-7; then asked.json, Codex having reviewed that head, clean or with one open finding, or
// (CREDITS) answered that it is out of credits.
// gh fills in @SHA@ (the reviewed sha) and @HEAD@ (the PR's head).
const codexPr = (at, finding = false, credits = false) => {
  const codex = { login: "chatgpt-codex-connector" };
  const state = JSON.stringify({ code_review: { commit_sha: "@SHA@", status: "completed" } });
  const body = credits
    ? "You have reached your Codex usage limits for code reviews."
    : `<!-- codex-review-state:v1 ${state} -->`;
  const bug = { author: codex, body: "P1 a bug", url: "https://example.test/t1" };
  const thread = { id: "T1", isResolved: false, isOutdated: false, path: SHARED, line: 1 };
  const pullRequest = {
    number: 7,
    url: "https://example.test/pr/7",
    state: "OPEN",
    headRefName: "prd/throwaway-x",
    headRefOid: "@HEAD@",
    reviews: { nodes: [] },
    reviewThreads: { nodes: finding ? [{ ...thread, comments: { nodes: [bug] } }] : [] },
    comments: { nodes: [{ author: codex, body, createdAt: at, updatedAt: at }] },
    reactions: { nodes: [] },
  };
  return JSON.stringify({ data: { repository: { pullRequest } } });
};

// The stubbed CI, wrapped: a read of the requested run's verdict (run 902) logs that
// run's commit. With CI_HOLD set, once a merge is logged any CI call waits for that file
// (the first landing's install step writes it), so the second's merge can't pass the
// first's install. With GATE_HOLD set, every CI call waits for that file. With QUEUE_DROP set, that read deletes every queue entry first.
const WRAP = `import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const { CI_HOLD, GATE_HOLD, GH_MERGE_LOG } = process.env;
for (let i = 0; GATE_HOLD && !existsSync(GATE_HOLD) && i < ${tries(60_000, 100)}; i++) pause(100);
for (let i = 0; CI_HOLD && existsSync(GH_MERGE_LOG) && !existsSync(CI_HOLD) && i < ${tries(60_000, 100)}; i++) pause(100);
const read = args[0] === "run" && args[1] === "download" && args[2] === "902";
if (read && process.env.QUEUE_DROP) {
  const file = process.env.RISA_LAND_QUEUE_FILE;
  for (;;) { try { mkdirSync(file + ".lock"); break; } catch { pause(10); } }
  const q = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...q, entries: [] }));
  rmSync(file + ".lock", { recursive: true, force: true });
}
// In this process: a call GH_CI refuses exits there, logging nothing.
await import(process.env.GH_CI_REAL);
if (read)
  appendFileSync(process.env.GH_REQUEST_LOG, readFileSync(process.env.GH_CI_FIXTURE + ".902", "utf8") + "\\n");
`;

// The install stub: it copies the queue file as the install starts, then waits (at most
// 30 s, scaled) for the second landing to say it is the head, and writes CI_HOLD.
const PNPM = `#!/usr/bin/env bash
if [[ $1 == install && -n \${HOLD_DIR:-} ]]; then
  cp "$RISA_LAND_QUEUE_FILE" "$HOLD_DIR/at-install.json"
  for _ in $(seq 1 ${tries(30_000, 100)}); do
    if grep -q "prd/throwaway-y is the head" "$HOLD_DIR/y.out" 2>/dev/null; then touch "$HOLD_DIR/y-head-seen"; break; fi
    sleep 0.1
  done
  touch "$CI_HOLD"
fi
exit 0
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

const project = () => storeNameOf(loadConfig({ env: process.env }).config);
const queue = () => (existsSync(queueFile) ? JSON.parse(readFileSync(queueFile, "utf8")) : null);
const entries = () => queue()?.entries ?? [];
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);
const requests = () => lines(join(root, "requests.log"));
const merges = () => lines(join(root, "merges.log"));
const originDev = () => git("ls-remote", "origin", "refs/heads/dev").split(/\s+/)[0];
const inDev = (ref, at = "dev") =>
  spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", ref, at]).status === 0;
/** Join the queue as another landing would (a fresh lease), from another machine. */
const joinAs = (branch) =>
  lineInFile(queueFile)("landing.edit", {
    project: project(),
    edit: "join",
    args: { branch, kind: "land", machine: "other-machine", session: null, hot: false, hotBy: null },
  });
const env = (extra = {}) => ({
  ...process.env,
  PATH: `${join(root, "bin")}:${process.env.PATH}`,
  GH_CI: join(root, "gh-ci-wrap.mjs"),
  GH_CI_REAL: join(root, "gh-ci.mjs"),
  GH_CI_FIXTURE: join(root, "fixture.json"),
  GH_REQUEST_LOG: join(root, "requests.log"),
  GH_MERGE_LOG: join(root, "merges.log"),
  CI_FILE_LOG: join(root, "ci-file.log"),
  RISA_CI_POLL: "0",
  RISA_LAND_WATCH: "off",
  RISA_LAND_QUEUE_POLL: "0.2",
  RISA_NOTICES_DIR: join(root, "notices"),
  RISA_LEASE_ROOT: join(root, "leases"),
  RISA_LOAD_GATE: "off",
  // The store's clones under the test's own root, never ~/.risa/inbox-store (RISA-1946).
  RISA_INBOX_STORE: join(root, "clones"),
  ...extra,
});
/** One landing, alone: landing/land.sh ARGS. */
const land = (args, extra = {}) =>
  runGroup("bash", ["loops/landing/land.sh", ...args], {
    cwd: repo,
    encoding: "utf8",
    env: env(extra),
    limit: LIMIT,
  });
/** A driver script run from the repo, R its root: landings side by side. An earlier
 * drive's outputs go first, so a wait on $R/x.out reads this one's landing (RISA-3748). */
const drive = (script, extra = {}) =>
  runGroup("bash", ["-c", `rm -f "$R"/*.out "$R"/*.rc\n${script}`], {
    cwd: repo,
    encoding: "utf8",
    env: env({ R: root, ...extra }),
    limit: LIMIT,
  });
const prd = (topic) =>
  `bash loops/landing/land.sh ${topic} -m "feat(${topic}): t" --no-review --by-user > "$R/${topic.slice(-1)}.out" 2>&1; echo $? > "$R/${topic.slice(-1)}.rc"`;
const out = (r) => r.stdout + r.stderr;
const said = (k) => (existsSync(join(root, `${k}.out`)) ? readFileSync(join(root, `${k}.out`), "utf8") : "");
const rc = (k) => Number(readFileSync(join(root, `${k}.rc`), "utf8").trim());
const until = (cond) => `for _ in $(seq 1 ${tries(30_000, 50)}); do ${cond} && break; sleep 0.05; done`;

/** A prd/ branch with FILES, its worktree at .loops/<topic>, pushed (its PR's head). */
const prdBranch = (topic, files) => {
  git("checkout", "-qb", `prd/${topic}`);
  commit(files, `work on ${topic}`);
  git("checkout", "-q", "dev");
  git("worktree", "add", "-q", join(repo, ".loops", topic), `prd/${topic}`);
  git("push", "-q", "origin", `prd/${topic}`);
  return git("rev-parse", `prd/${topic}`);
};
/** A local branch (plan/ or hotfix/) with FILES. */
const localBranch = (name, files) => {
  git("checkout", "-qb", name);
  commit(files, `work on ${name}`);
  git("checkout", "-q", "dev");
};
/** Commit FILES to origin's dev from a clone of its own, its index alone checked out (the main
 * checkout's dev stays); with push false, only commit it there (`git -C "$R/elsewhere" push -q origin HEAD:dev` later). */
const toOrigin = (files, msg = "elsewhere", push = true) => {
  const clone = join(root, "elsewhere");
  const there = (...args) => execFileSync("git", ["-C", clone, ...args]);
  execFileSync("git", ["clone", "-qn", join(root, "origin.git"), clone]);
  there("read-tree", "HEAD");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(clone, path)), { recursive: true });
    writeFileSync(join(clone, path), text);
  }
  there("add", "--", ...Object.keys(files));
  there("-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-qm", msg);
  if (push) there("push", "-q", "origin", "HEAD:dev");
};

describe("landing/land.sh in the landing queue: prd/ landings", () => {
  it("two landings land in the order they joined; the second syncs and tests once, at the head, after the first left", () => {
    const x = prdBranch("throwaway-x", { [SHARED]: LINES.replace("a\n", "x\n"), "web/package.json": "{}" });
    prdBranch("throwaway-y", { [SHARED]: LINES.replace("h\n", "y\n") });
    // The first's gate waits until the second has joined behind it.
    const r = drive(
      `(${prd("throwaway-x")}) &
${until(`grep -q throwaway-x "$RISA_LAND_QUEUE_FILE" 2>/dev/null`)}
(${prd("throwaway-y")}) &
${until(`grep -q "at place 1" "$R/y.out" 2>/dev/null`)}
touch "$R/gate-open"
wait`,
      { HOLD_DIR: root, CI_HOLD: join(root, "installed"), GATE_HOLD: join(root, "gate-open") },
    );
    expect(r.status, out(r)).toBe(0);
    expect(rc("x"), said("x")).toBe(0);
    expect(rc("y"), said("y")).toBe(0);
    expect(merges()).toEqual(["prd/throwaway-x", "prd/throwaway-y"]);
    expect(said("x")).toContain("prd/throwaway-x joined fixture's landing queue at place 0 (the head)");
    expect(said("y")).toContain(
      "prd/throwaway-y joined fixture's landing queue at place 1 (head: prd/throwaway-x)",
    );
    // The second synced once, at the head, and CI ran once on each tip: the second's synced.
    expect(said("y").match(/land syncs prd\/throwaway-y/g)).toHaveLength(1);
    expect(said("y").indexOf("is the head")).toBeLessThan(said("y").indexOf("land syncs"));
    const y = git("rev-parse", "prd/throwaway-y");
    expect(requests()).toEqual([x, y]);
    expect(inDev(x, y)).toBe(true);
    expect(originDev()).toBe(y);
    // The first had left while its install step ran, and the second was the head before it exited.
    expect(
      JSON.parse(readFileSync(join(root, "at-install.json"), "utf8")).entries.map((e) => e.branch),
    ).not.toContain("prd/throwaway-x");
    expect(existsSync(join(root, "y-head-seen"))).toBe(true);
    expect(entries()).toEqual([]);
  });

  it("a gate's refusal at the head leaves the queue, and the landing behind it lands", () => {
    // In a file the branch changed: one in a file it didn't is blame's unknown (RISA-1851).
    const failed = {
      tests: [{ job: "unit", file: "web/b.ts", name: "fails" }],
      files: ["web/b.ts"],
      jobs: ["unit"],
    };
    const x = prdBranch("throwaway-x", { "web/b.ts": "2" });
    prdBranch("throwaway-y", { "web/c.ts": "3" });
    const red = { ...green, commit: x, runId: "11", kind: "file", failed: { ...failed, unnamedJobs: [] } };
    writeFileSync(
      join(root, "fixture.json"),
      JSON.stringify({ byCommit: { [x]: [{ id: 11, tier: "full", verdict: red }] }, requested: green }),
    );
    // The first's gate waits until the second has joined behind it.
    const r = drive(
      `(${prd("throwaway-x")}) &
${until(`grep -q throwaway-x "$RISA_LAND_QUEUE_FILE" 2>/dev/null`)}
(${prd("throwaway-y")}) &
${until(`grep -q "at place 1" "$R/y.out" 2>/dev/null`)}
touch "$R/gate-open"
wait`,
      { GATE_HOLD: join(root, "gate-open") },
    );
    expect(r.status, out(r)).toBe(0);
    expect(rc("x"), said("x")).toBe(2);
    expect(said("x")).toContain("the components gate refused prd/throwaway-x: nothing landed");
    expect(rc("y"), said("y")).toBe(0);
    expect(said("y")).toContain("at place 1 (head: prd/throwaway-x)");
    expect(merges()).toEqual(["prd/throwaway-y"]);
    expect(entries()).toEqual([]);
  });

  it("a landing whose entry is gone before its merge is refused at commit and pushes nothing", () => {
    prdBranch("throwaway-x", { "web/b.ts": "2" });
    const before = originDev();
    const r = land(["throwaway-x", "-m", "feat(throwaway-x): t", "--no-review", "--by-user"], {
      QUEUE_DROP: "1",
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("lost the landing queue's lock before its merge: nothing landed; land again");
    expect(merges()).toEqual([]);
    expect(originDev()).toBe(before);
  });
});

describe("landing/land.sh in the landing queue: the hub stops answering after the gate (RISA-4339)", () => {
  const landX = (extra = {}) =>
    land(["throwaway-x", "-m", "feat(throwaway-x): t", "--no-review", "--by-user"], extra);
  const asks = () => lines(join(root, "commit-asks.log"));
  /** The queue file's calls, the first DOWN asks for the merge's go failing to connect. */
  const downFor = (down) => {
    const file = "loops/queueing/line-file.ts";
    const real = readFileSync(join(repo, file), "utf8");
    expect(real).toContain("export function fileCall(");
    commit(
      {
        [file]: `${real.replace("export function fileCall(", "function realCall(")}
import { appendFileSync } from "node:fs";
import { HubDown } from "../store/hub-db.ts";
export const fileCall = (file: string, rules: any) => (op: string, args?: any) => {
  if (args?.edit === "commit") {
    const log = ${JSON.stringify(join(root, "commit-asks.log"))};
    appendFileSync(log, "ask\\n");
    if (readFileSync(log, "utf8").split("\\n").length - 1 <= ${down}) throw new HubDown("CONNECT_TIMEOUT");
  }
  return realCall(file, rules)(op, args);
};
`,
      },
      "a hub that stops answering",
    );
    git("push", "-q", "origin", "dev");
  };

  it("lands once the hub is back, on the one CI run", () => {
    downFor(7);
    const x = prdBranch("throwaway-x", { "web/b.ts": "2" });
    const r = landX();
    expect(r.status, out(r)).toBe(0);
    expect(asks()).toHaveLength(8);
    expect(requests()).toEqual([x]);
    expect(merges()).toEqual(["prd/throwaway-x"]);
    expect(entries()).toEqual([]);
  });

  it("stops at the bound and merges nothing", () => {
    downFor(1e6);
    prdBranch("throwaway-x", { "web/b.ts": "2" });
    const before = originDev();
    const r = landX({ RISA_LAND_HUB_WAIT: "0.02" });
    expect(r.status, out(r)).toBe(75);
    expect(asks().length).toBeGreaterThan(1);
    expect(merges()).toEqual([]);
    expect(originDev()).toBe(before);
    expect(entries()).toEqual([]);
  });

  it("refuses when the head is lost while the journal's first step waits, leaving no journal", () => {
    const file = "loops/landing/land-journal.ts";
    const real = readFileSync(join(repo, file), "utf8");
    commit(
      {
        [file]: `${real}
import { writeFileSync as put } from "node:fs";
if (process.argv[2] === "step") {
  process.stderr.write("the hub answers again\\n");
  put(process.env.RISA_LAND_QUEUE_FILE!, JSON.stringify({ seq: 9, entries: [], notes: [] }));
}
`,
      },
      "a journal step that waited",
    );
    git("push", "-q", "origin", "dev");
    prdBranch("throwaway-x", { "web/b.ts": "2" });
    const r = landX();
    expect(r.status, out(r)).toBe(1);
    expect(merges()).toEqual([]);
    expect(existsSync(join(root, "landing", "prd-throwaway-x.json"))).toBe(false);
  });
});

describe("landing/land.sh in the landing queue: a conflict at the head keeps its place (RISA-2274)", () => {
  // Keep minutes: the default hour.
  it.each([
    ["within the bound joins ahead of an entry that queued after it first did", undefined, ["b", "x", "c"]],
  ])("%s", (_, keep, want) => {
    const wt = join(repo, ".loops", "throwaway-x");
    prdBranch("throwaway-x", { [SHARED]: LINES.replace("a\n", "x\n") });
    // The conflict reaches origin's dev while A waits behind Q, after its entry's trial
    // merge (RISA-2723), so it stops at the head.
    toOrigin({ [SHARED]: LINES.replace("a\n", "o\n") }, "a conflicting change", false);
    const q = joinAs("prd/throwaway-q");
    const first = drive(
      `(${prd("throwaway-x")}) &
${until(`grep -q "throwaway-x joined" "$R/x.out" 2>/dev/null`)}
git -C "$R/elsewhere" push -q origin HEAD:dev
node --input-type=module -e '
const { lineInFile } = await import(process.cwd() + "/loops/landing/land-line.ts");
lineInFile(process.env.RISA_LAND_QUEUE_FILE)("landing.edit", { project: process.env.P, edit: "leave", args: { id: Number(process.env.Q) } });
'
wait`,
      { P: project(), Q: String(q.id), ...(keep ? { RISA_LAND_QUEUE_KEEP: keep } : {}) },
    );
    expect(first.status, out(first)).toBe(0);
    expect(rc("x"), said("x")).not.toBe(0);
    expect(said("x")).toContain("keeps its place in the landing queue until");
    expect(entries()).toEqual([]);
    // B goes to the head while A is away; C queues after it.
    expect(joinAs("prd/throwaway-b").place).toBe(0);
    joinAs("prd/throwaway-c");
    // The orchestrator resolves the conflict and pushes.
    spawnSync("git", ["-C", wt, "merge", "--abort"]);
    spawnSync("git", ["-C", wt, "merge", "-q", "dev"]);
    writeFileSync(join(wt, SHARED), LINES.replace("a\n", "x\n"));
    execFileSync("git", ["-C", wt, "commit", "-qam", "merge dev"]);
    execFileSync("git", ["-C", wt, "push", "-q", "origin", "prd/throwaway-x"]);
    // A joins again; once its place is read, B and C leave and A lands.
    const r = drive(
      `(${prd("throwaway-x")}) &
${until(`grep -q "throwaway-x joined" "$R/x.out" 2>/dev/null`)}
node --input-type=module -e '
const { lineInFile } = await import(process.cwd() + "/loops/landing/land-line.ts");
const { writeFileSync } = await import("node:fs");
const c = lineInFile(process.env.RISA_LAND_QUEUE_FILE), project = process.env.P;
const all = c("landing.list", { project });
writeFileSync(process.env.R + "/order.json", JSON.stringify(all.map((e) => e.branch.slice(-1))));
for (const e of all) if (!e.branch.endsWith("-x")) c("landing.edit", { project, edit: "leave", args: { id: e.id } });
'
wait`,
      { P: project() },
    );
    expect(r.status, out(r)).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "order.json"), "utf8"))).toEqual(want);
    expect(rc("x"), said("x")).toBe(0);
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });
});

describe("landing/land.sh in the landing queue: a sync at the head stales Codex's clean verdict (RISA-2245)", () => {
  const codexDir = () => join(root, "codex");
  /** prd/throwaway-x, Codex clean on CLEAN (its tip by default), and origin's dev moved under its file;
   * the review land asks for then has a FINDING, meets no CREDITS, or is clean. */
  const staled = ({ clean, finding = false, credits = false } = {}) => {
    const tip = prdBranch("throwaway-x", { [SHARED]: LINES.replace("a\n", "x\n") });
    mkdirSync(codexDir());
    writeFileSync(join(codexDir(), "clean.json"), codexPr("2026-01-01T00:00:00Z"));
    writeFileSync(join(codexDir(), "asked.json"), codexPr("2030-01-02T00:00:00Z", finding, credits));
    writeFileSync(join(codexDir(), "clean-7"), clean ?? tip);
    toOrigin({ [SHARED]: LINES.replace("h\n", "o\n") }, "merged elsewhere");
    return tip;
  };
  const landX = (extra = {}) =>
    land(["throwaway-x", "-m", "feat(throwaway-x): t"], {
      CODEX_DIR: codexDir(),
      RISA_REVIEW_POLL: "0",
      ...extra,
    });
  const asked = () => join(codexDir(), "asked-7");

  it("asks Codex to review the synced head, waits in its place, and lands on a clean verdict", () => {
    staled();
    const r = landX();
    expect(r.status, out(r)).toBe(0);
    const x = git("rev-parse", "prd/throwaway-x");
    expect(out(r)).toContain("land syncs prd/throwaway-x");
    expect(readFileSync(asked(), "utf8").trim()).toBe(x);
    expect(merges()).toEqual(["prd/throwaway-x"]);
    expect(originDev()).toBe(x);
    expect(entries()).toEqual([]);
  });

  it("refuses on a finding in that review, naming the step, and merges nothing", () => {
    staled({ finding: true });
    const r = landX();
    expect(r.status, out(r)).not.toBe(0);
    expect(existsSync(asked())).toBe(true);
    expect(r.stderr).toContain(
      "the re-review land asked for after its sync isn't clean (Codex found findings",
    );
    expect(merges()).toEqual([]);
    expect(entries()).toEqual([]);
  });

  it("lands a fix topic's builder on its code review when Codex runs out of credits in that review (RISA-4689)", () => {
    const tip = staled({ credits: true });
    const store = join(root, "skeptic");
    const go = { kind: "code", verdict: "go", why: "read", topic: "throwaway-x", tip, round: 1 };
    recordVerdict(store, go);
    const r = landX({
      PRD_ROW: JSON.stringify({ name: "throwaway-x", flags: ["standing", "builder"] }),
      RISA_SKEPTIC_DIR: store,
    });
    expect(r.status, out(r)).toBe(0);
    expect(existsSync(asked())).toBe(true);
    expect(r.stdout).toContain(`carried from ${tip.slice(0, 7)}`);
    expect(merges()).toEqual(["prd/throwaway-x"]);
  });

  it("refuses a verdict already stale before the sync as before, asking Codex nothing", () => {
    staled({ clean: git("rev-parse", "dev") });
    const r = landX();
    expect(r.status, out(r)).not.toBe(0);
    expect(r.stderr).toMatch(/Codex's verdict on PR #7 isn't clean \(codex: stale/);
    expect(existsSync(asked())).toBe(false);
    expect(merges()).toEqual([]);
  });
});

describe("landing/land.sh in the landing queue: local landings", () => {
  const plan = () => localBranch("plan/throwaway-p", { "plans/throwaway-p-plan.md": "# Plan: p\n" });
  const landPlan = (extra = {}, ...args) =>
    land(["plan/throwaway-p", "-m", "docs(throwaway-p): t", ...args], extra);

  it.each([
    ["a plan/ landing", () => plan(), () => landPlan()],
    [
      "a hotfix/ --local landing",
      () => localBranch("hotfix/throwaway-h", { "README.md": "fixed" }),
      () => land(["hotfix/throwaway-h", "--local", "-m", "fix(throwaway-h): t"]),
    ],
  ])("%s takes the queue, merges, pushes the trunk to origin and leaves", (_, make, go) => {
    make();
    const r = go();
    expect(r.status, out(r)).toBe(0);
    expect(r.stderr).toContain("joined fixture's landing queue at place 0 (the head)");
    expect(out(r)).toContain("pushed dev to origin");
    expect(out(r)).not.toContain("publish it with");
    expect(originDev()).toBe(git("rev-parse", "dev"));
    expect(git("log", "-1", "--format=%s", "dev")).toMatch(/^(docs|fix)\(throwaway-/);
    expect(entries()).toEqual([]);
  });

  it("a store topic's plan landing with nothing committed never joins", () => {
    const store = join(root, "store.git");
    spawnSync("git", ["init", "-q", "--bare", store]);
    const cfg = JSON.parse(readFileSync(config, "utf8"));
    writeFileSync(config, JSON.stringify({ ...cfg, inbox: { repo: store, planning: true } }, null, 2));
    const REAL = new URL("../commands/backlog-front.ts", import.meta.url).pathname;
    commit(
      {
        "loops/commands/backlog-front.ts": `import { spawnSync } from "node:child_process";
const a = process.argv.slice(2);
if (a[0] === "plans" && a[1] === "status") console.log("saved");
else if (a[0] === "plans") process.exit(spawnSync("node", [${JSON.stringify(REAL)}, ...a], { stdio: "inherit" }).status ?? 1);
else console.log("[]");
`,
      },
      "the stub backlog",
    );
    git("worktree", "add", "-q", "-b", "plan/throwaway-p", join(repo, ".loops", "plan-throwaway-p"), "dev");
    const r = landPlan();
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).toContain("plan/throwaway-p has nothing more to land");
    expect(out(r)).not.toContain("landing queue");
    expect(queue()).toBe(null);
    const clones = readdirSync(join(root, "clones"));
    expect(clones).toHaveLength(1);
    expect(
      execFileSync("git", ["-C", join(root, "clones", clones[0]), "remote", "get-url", "origin"], {
        encoding: "utf8",
      }).trim(),
    ).toBe(store);
  });

  it("a push origin refuses once (a backlog commit landed meanwhile) syncs, pushes again and origin holds the merge", () => {
    plan();
    const backlog = JSON.parse(readFileSync(config, "utf8")).paths.backlog;
    const hooks = join(root, "hooks");
    mkdirSync(hooks);
    const clone = join(root, "elsewhere");
    execFileSync("git", ["clone", "-q", join(root, "origin.git"), clone]);
    writeFileSync(
      join(hooks, "post-merge"),
      `#!/usr/bin/env bash
[[ -e "${root}/moved" ]] && exit 0
touch "${root}/moved"
cd "${clone}" && unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE && git pull -q origin dev &&
  mkdir -p "$(dirname "${backlog}")" && echo "- an item" >> "${backlog}" && git add -A &&
  git -c user.email=t@example.com -c user.name=T commit -qm "backlog: an item" && git push -q origin HEAD:dev
`,
    );
    chmodSync(join(hooks, "post-merge"), 0o755);
    git("config", "core.hooksPath", hooks);
    const r = landPlan();
    expect(r.status, out(r)).toBe(0);
    expect(existsSync(join(root, "moved"))).toBe(true);
    expect(out(r)).toContain("origin refused the push of dev: dev-sync, then one push more");
    expect(out(r)).toContain("pushed dev to origin");
    expect(inDev("plan/throwaway-p", originDev())).toBe(true);
    expect(entries()).toEqual([]);
  });

  it("a push origin refuses twice keeps the merge local, still finishes, says so, prints the publish line and notes the coordinator", () => {
    plan();
    const hook = join(root, "origin.git", "hooks", "pre-receive");
    writeFileSync(hook, "#!/usr/bin/env bash\necho 'refused by the test' >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    const before = originDev();
    const r = landPlan();
    expect(r.status, out(r)).toBe(0);
    expect(inDev("plan/throwaway-p")).toBe(true);
    expect(originDev()).toBe(before);
    expect(existsSync(join(repo, ".loops", ".skeptic", ".landed-throwaway-p"))).toBe(true);
    expect(r.stdout).toContain("Landed in the local dev only: the merge is in the main checkout's dev only");
    expect(r.stdout).toContain("publish it with");
    expect(entries()).toEqual([]);
    const notes = queue().notes;
    expect(notes).toHaveLength(1);
    expect(notes[0].text).toContain("plan/throwaway-p");
    expect(notes[0].text).toContain("origin has not got");
  });

  it("--queue lists the waiting entries in order, then says the queue is empty", () => {
    const a = joinAs("prd/throwaway-a");
    joinAs("prd/throwaway-b");
    let r = land(["--queue"]);
    expect(r.status, out(r)).toBe(0);
    const listed = r.stdout.trim().split("\n");
    expect(listed).toHaveLength(2);
    expect(listed[0]).toMatch(/^0 {2}prd\/throwaway-a {2}land {2}other-machine {2}holding \d+ min$/);
    expect(listed[1]).toMatch(/^1 {2}prd\/throwaway-b {2}land {2}other-machine {2}waiting \d+ min$/);
    for (const e of entries())
      lineInFile(queueFile)("landing.edit", { project: project(), edit: "leave", args: { id: e.id } });
    expect(a.id).toBeGreaterThan(0);
    r = land(["--queue"]);
    expect(r.stdout.trim()).toBe("the landing queue is empty (this project lands through it)");
  });

  // RISA-2720: a doc over its budget refuses at the landing's entry, naming the doc, its
  // size and its budget, before the landing joins the queue (another's entry keeps it live).
  it("refuses an over-budget doc before joining the queue", () => {
    prdBranch("throwaway-x", { "docs/x.md": "far too long for ten bytes\n" });
    const hook = join(root, "budget.sh");
    writeFileSync(
      hook,
      [
        's=$(git -C "$6" cat-file -s "$4:docs/x.md" 2>/dev/null || echo 0)',
        '[ "$s" -le 10 ] || { echo "docs/x.md: $s B, over its 10 B"; exit 1; }',
        "",
      ].join("\n"),
    );
    const raw = JSON.parse(readFileSync(config, "utf8"));
    raw.hooks = { ...raw.hooks, docBudget: `sh ${hook}` };
    writeFileSync(config, JSON.stringify(raw));
    const other = joinAs("prd/throwaway-a");
    const before = git("rev-parse", "dev");
    const r = land(["throwaway-x", "-m", "feat(throwaway-x): t", "--no-review", "--by-user"]);
    expect(r.status, out(r)).not.toBe(0);
    expect(out(r)).toContain("docs/x.md: 27 B, over its 10 B");
    expect(r.stderr).toContain("prd/throwaway-x grows a doc that is over its budget");
    expect(out(r)).not.toMatch(/at place \d/);
    expect(entries().map((e) => e.id)).toEqual([other.id]);
    expect(git("rev-parse", "dev")).toBe(before);
  });

  // RISA-2723: a merge with the trunk that conflicts, and a synced tip its code review's
  // go doesn't carry to, refuse at the landing's entry, before it joins the queue.
  describe("a topic wave's entry", () => {
    const TOPIC = "throwaway-x";
    const go = (tip) =>
      recordVerdict(join(root, "skeptic"), {
        kind: "code",
        verdict: "go",
        why: "read it",
        topic: TOPIC,
        tip,
        round: 1,
      });
    const landX = () =>
      land(["throwaway-x", "-m", "feat(throwaway-x): t", "--no-review"], {
        RISA_SKEPTIC_DIR: join(root, "skeptic"),
        PRD_ROW: JSON.stringify({ name: TOPIC, flags: [] }),
      });
    /** Refused before joining: no place given, and only another's entry left. */
    const notJoined = (r, other) => {
      expect(r.status, out(r)).not.toBe(0);
      expect(out(r)).not.toMatch(/at place \d/);
      expect(entries().map((e) => e.id)).toEqual([other.id]);
    };

    it("refuses a merge with origin's trunk that conflicts, naming the files and the synced tip's round", () => {
      go(prdBranch(TOPIC, { [SHARED]: LINES.replace("a\n", "x\n") }));
      toOrigin({ [SHARED]: LINES.replace("a\n", "o\n") }, "a conflicting change");
      const other = joinAs("prd/throwaway-a");
      const r = landX();
      notJoined(r, other);
      expect(r.stderr).toContain(`the merge with origin/dev conflicts in ${SHARED}`);
      expect(r.stderr).toContain("sync --force");
      expect(r.stderr).toContain(`prompt skeptic code --topic ${TOPIC} --tip <the synced tip> --round 1`);
    });

    it("refuses a synced tip its go doesn't carry to, naming the round", () => {
      const wt = join(repo, ".loops", TOPIC);
      go(prdBranch(TOPIC, { [SHARED]: LINES.replace("a\n", "x\n") }));
      commit({ [SHARED]: LINES.replace("a\n", "o\n") }, "a conflicting change");
      git("push", "-q", "origin", "dev");
      spawnSync("git", ["-C", wt, "merge", "-q", "dev"]);
      writeFileSync(join(wt, SHARED), LINES.replace("a\n", "x\n"));
      execFileSync("git", ["-C", wt, "commit", "-qam", "merge dev"]);
      execFileSync("git", ["-C", wt, "push", "-q", "origin", `prd/${TOPIC}`]);
      const other = joinAs("prd/throwaway-a");
      const r = landX();
      notJoined(r, other);
      expect(r.stderr).toContain(`--tip ${git("rev-parse", `prd/${TOPIC}`)} --round 1`);
    });
  });

  describe("a hub that can't answer", () => {
    const DOWN = (p) =>
      `land: ${p}'s landing queue is on the hub, and the hub can't be asked (HubDown: no answer): the landing waits for the hub; land again once it answers`;
    beforeEach(() => {
      commit(
        {
          "loops/landing/land-queue-cli.ts": `if (process.argv[2] === "enter") { process.stderr.write(${JSON.stringify(DOWN("fixture"))} + "\\n"); process.exit(75); }\n`,
        },
        "a queue command that can't reach the hub",
      );
      git("push", "-q", "origin", "dev");
    });

    it("refuses a plan/ landing with exit 75 and the fence's line; --force --by-user lands and says the queue was skipped", () => {
      plan();
      const before = git("rev-parse", "dev");
      let r = landPlan();
      expect(r.status).toBe(75);
      expect(r.stderr).toContain(DOWN("fixture"));
      expect(git("rev-parse", "dev")).toBe(before);
      r = landPlan({}, "--force", "--by-user");
      expect(r.status, out(r)).toBe(0);
      expect(inDev("plan/throwaway-p")).toBe(true);
      expect(r.stdout).toContain(
        `Landed without the landing queue: the landing queue was skipped (--force --by-user): ${DOWN("fixture")}`,
      );
    });
  });

  it("a --force --by-user landing waits its turn behind the head", () => {
    plan();
    const head = joinAs("prd/throwaway-other");
    const r = drive(
      `(bash loops/landing/land.sh plan/throwaway-p -m "docs(throwaway-p): t" --force --by-user > "$R/p.out" 2>&1; echo $? > "$R/p.rc") &
${until(`grep -q "at place 1" "$R/p.out" 2>/dev/null`)}
sleep 0.5
git merge-base --is-ancestor plan/throwaway-p dev && echo "merged too soon"
node loops/landing/land-queue-cli.ts leave --id ${head.id}
wait`,
    );
    expect(r.status, out(r)).toBe(0);
    expect(r.stdout).not.toContain("merged too soon");
    expect(rc("p"), said("p")).toBe(0);
    expect(said("p")).toContain("at place 1 (head: prd/throwaway-other)");
    expect(inDev("plan/throwaway-p")).toBe(true);
    expect(entries()).toEqual([]);
  });

  it("not live (no queue file, no hub), pushes the trunk to origin, makes no queue call and --queue says there's no hub", () => {
    delete process.env.RISA_LAND_QUEUE_FILE;
    plan();
    let r = landPlan();
    expect(r.status, out(r)).toBe(0);
    expect(out(r)).not.toContain("landing queue");
    expect(out(r)).not.toContain("publish it with");
    expect(originDev()).toBe(git("rev-parse", "dev"));
    r = land(["--queue"]);
    expect(r.stdout.trim()).toBe("no queue: this project has no hub");
  });
});
