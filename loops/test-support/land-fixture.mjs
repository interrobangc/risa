// The throwaway repo landing/land.sh's tests share (land*.test.mjs): these scripts
// copied in, a bare origin, a stubbed `gh` and backlog; the RISA_PR_THROWAWAY
// seam stops land before the merge, so nothing is pushed. A test file calls
// useLandRepo() once; root and repo are each test's own.
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";

import { useCompileCache } from "./compile-cache.ts";
import { FIXTURE_CONFIG, sampleFoldersConfig } from "./config-fixture.mjs";
import { BASE, scaledWait } from "./test-limits.mjs";
import { copyFixture, removeTemp, runGroup, runShort, spawnGroup, tempDir } from "./test-temp.mjs";
import { ENTRY_POINTS, backlogFiles, copyBacklog } from "./test-backlog-files.mjs";

const HERE = new URL("..", import.meta.url).pathname;
/** Each test's config (`root/config/`), for RISA_CONFIG: sampleFoldersConfig's. */
export let root, repo, config;
/** With useLandRepo({ queue: true }), each test's landing queue file (RISA_LAND_QUEUE_FILE). */
export let queueFile;
// Each child runs in a process group of its own, bounded (runShort: a short git command needs
// no watchdog's bash starts, RISA-4660), so a hung git or a killed worker leaves nothing
// behind; exec throws on a failure, naming it (RISA-1687).
const exec = (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
  const r = runShort(cmd, args, { encoding: "utf8", limit: 120 });
  if (r.status === 0) return String(r.stdout);
  const why = r.error?.message ?? (r.signal ? `killed by ${r.signal}` : `exit ${r.status}`);
  const said = String(r.stderr ?? "").trim();
  throw Object.assign(new Error(`${cmd} ${args.join(" ")} failed (${why})${said ? `: ${said}` : ""}`), {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout,
    stderr: r.stderr,
  });
};
export const git = (...a) => exec("git", ["-C", repo, ...a]).trim();
export const commit = (files, msg) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git("add", "-A");
  git("commit", "-qm", msg);
  return git("rev-parse", "HEAD");
};

// A `gh` that answers the three calls landing/land.sh makes; the PR's head is $PR_HEAD
// (with $PR_HEAD_REMOTE set, origin's prd/throwaway-x, so a push moves it; and with
// $PR_HEAD_LAG naming a file that holds n, the next n reads after origin's copy moves
// off $PR_HEAD still answer $PR_HEAD, as GitHub lags a push) and Codex has said nothing ("waiting"), unless $PR_COMMENTS holds its
// summary comment (a JSON array of comment nodes; $PR_REACTIONS, the PR's reactions). A merge is logged to
// $GH_MERGE_LOG, and the PR's state (a resume's question) is $GH_PR_STATE, else
// MERGED once that log has a line, else OPEN. $GH_MERGE_FLAKY (a file) scripts the next merges, a line each: `fail <error>` fails one with that error, merging nothing; `after <error>` merges, then fails with it, as GitHub can. A merge fast-forwards origin's dev
// to the branch as pushed, else the local one ($PR_BRANCH, else prd/throwaway-x); with $GH_MERGE_REAL set it writes a two-parent merge of it there, as GitHub does,
// and gives the local dev a commit of its own, so the landing's dev-sync merges origin's. With $GH_NO_PR set the branch has no
// open PR until a \`pr create\` (logged to $GH_CREATE_LOG; $GH_CREATE_FAIL refuses it). A
// \`pr comment\` (landing/pr.sh's Codex ask) succeeds.
export const GH = `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr list") [[ -z "$GH_NO_PR" ]] || grep -qs '^pr create' "$GH_CREATE_LOG" || exit 0; echo 7 ;;
  "pr create") [[ -z "$GH_CREATE_FAIL" ]] || { echo "create refused" >&2; exit 1; }; echo "$*" >> "$GH_CREATE_LOG"; echo https://example.test/pr/7 ;;
  "pr merge") [[ -z "$GH_MERGE_FAIL" ]] || { echo "merge refused" >&2; exit 1; }
    if [[ -s "$GH_MERGE_FLAKY" ]]; then read -r how said < "$GH_MERGE_FLAKY"; tail -n +2 "$GH_MERGE_FLAKY" > "$GH_MERGE_FLAKY.t"; mv "$GH_MERGE_FLAKY.t" "$GH_MERGE_FLAKY"
      [[ $how == after ]] || { echo "$said" >&2; exit 1; }; fi
    pr=\${PR_BRANCH:-prd/throwaway-x}; pushed=$(git ls-remote origin "refs/heads/$pr" | cut -f1); pr=\${pushed:-$pr}
    if [[ -z "$GH_MERGE_REAL" ]]; then git push -q origin "$pr:refs/heads/dev"
    else git fetch -q origin dev && m=$(git commit-tree "$(git merge-tree --write-tree origin/dev "$pr")" -p origin/dev -p "$pr" -m "Merge pull request #7") && git push -q origin "$m:refs/heads/dev" && git commit -q --allow-empty -m "dev's own commit" || exit 1; fi
    [[ -z "$GH_MERGE_LOG" ]] || echo merged >> "$GH_MERGE_LOG"; [[ -z "$GH_BREAK_SYNC" ]] || touch "$(git rev-parse --absolute-git-dir)/REVERT_HEAD"
    [[ $how != after ]] || { echo "$said" >&2; exit 1; } ;;
  "pr comment") ;;
  "pr edit") while (($#)); do [[ $1 != --body ]] || printf '%s' "$2" > "$GH_PR_BODY"; shift; done ;;
  "pr view") if [[ " $* " != *" state "* ]]; then echo https://example.test/pr/7
    elif [[ -n "$GH_PR_STATE" ]]; then echo "$GH_PR_STATE"
    elif [[ -n "$GH_MERGE_LOG" && -s "$GH_MERGE_LOG" ]]; then echo MERGED; else echo OPEN; fi ;;
  "run list" | "run view" | "run download" | "run cancel" | "run rerun" | "api -X") exec node "$GH_CI" "$@" ;;
  "api graphql") head=$PR_HEAD; [[ -z "$PR_HEAD_REMOTE" ]] || head=$(git ls-remote origin refs/heads/prd/throwaway-x | cut -f1)
    if [[ -n "$PR_HEAD_LAG" && $head != "$PR_HEAD" ]] && (( $(cat "$PR_HEAD_LAG") > 0 )); then
      echo $(( $(cat "$PR_HEAD_LAG") - 1 )) > "$PR_HEAD_LAG"; head=$PR_HEAD
    fi
    printf '{"data":{"repository":{"pullRequest":{"number":7,"url":"https://example.test/pr/7","state":"OPEN","headRefName":"prd/throwaway-x","headRefOid":"%s","reviews":{"nodes":[]},"reviewThreads":{"nodes":[]},"comments":{"nodes":%s},"reactions":{"nodes":%s}}}}}' "$head" "\${PR_COMMENTS:-[]}" "\${PR_REACTIONS:-[]}" ;;
  *) echo "unexpected gh $*" >&2; exit 1 ;;
esac
`;

// The stub backlog: `list` prints the items, deriving an item's status as the real
// one does (ready, then landed once dev holds its commit; here its commitRef);
// `ci-file` logs what it was given and whether the branch was already in dev, and
// files everything as B-77; \`prd show\` prints $PRD_ROW (a row's JSON; default a
// standing row, so Codex gates as before), or fails as the backlog does with no row
// (no-row), no registry (no-registry) or a hub that doesn't answer (unread).
// $BACKLOG_EXTRA (a JSON list) adds items to \`list\`'s.
const BACKLOG = (items) => `import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
if (process.argv[2] === "prd" && process.argv[3] === "show") {
  const row = process.env.PRD_ROW ?? JSON.stringify({ name: process.argv[4], flags: ["standing"] });
  const fail = { "no-row": 'no PRD row "' + process.argv[4] + '"', "no-registry": 'backlog/prds.md has no "PRDs" table', unread: "the hub didn't answer" }[row];
  if (fail) { console.error(fail); process.exit(1); }
  console.log(row);
} else if (process.argv[2] === "ci-file") {
  if (process.env.CI_FILE_FAIL) process.exit(1);
  const { findings } = JSON.parse(readFileSync(0, "utf8"));
  const merged = spawnSync("git", ["merge-base", "--is-ancestor", "prd/throwaway-x", "dev"]).status === 0;
  if (process.env.CI_FILE_LOG)
    appendFileSync(process.env.CI_FILE_LOG, JSON.stringify({ merged, push: process.argv.includes("--push"), keys: findings.map((f) => f.key) }) + "\\n");
  console.log(JSON.stringify({ filed: findings.map((f) => ({ key: f.key, id: "B-77", created: true })), removed: [], pushed: !(process.env.CI_FILE_UNPUSHED && process.argv.includes("--push")) }));
} else {
  const items = [...${JSON.stringify(items)}, ...JSON.parse(process.env.BACKLOG_EXTRA ?? "[]")];
  const inDev = (ref) => spawnSync("git", ["merge-base", "--is-ancestor", ref, "dev"]).status === 0;
  for (const it of items) if (it.commitRef && inDev(it.commitRef)) it.status = "landed";
  process.stdout.write(JSON.stringify(items));
}
`;

// The stub of GitHub's runs. $GH_CI_FIXTURE holds the verdicts already there
// (byCommit: sha → [{ id, tier, verdict }]), what a requested run returns
// (requested), and the tests dev fails in blame's narrowed run (devFails). While the
// file $GH_RUN_PENDING exists, the requested run is in progress (listed by its commit
// too); \`run cancel\` logs to $GH_CANCEL_LOG and removes that file, so the next run ends.
export const GH_CI = `import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const pending = () => Boolean(process.env.GH_RUN_PENDING) && existsSync(process.env.GH_RUN_PENDING);
const fixture = JSON.parse(readFileSync(process.env.GH_CI_FIXTURE, "utf8"));
export const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const [cmd, sub, ...rest] = process.argv.slice(2);
const flag = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : null);
const row = (id, headSha, headBranch) => ({ databaseId: id, headSha, headBranch, status: "completed", conclusion: "success",
  createdAt: "2026-01-01T00:00:00Z", url: "https://example.test/run/" + id, workflowName: "CI", attempt: 1 });
if (cmd === "api") console.log("{}");
else if (sub === "view") console.log(JSON.stringify(pending() ? { status: "in_progress", url: "https://example.test/run", attempt: 1 } : { status: "completed", conclusion: "success", url: "https://example.test/run", attempt: 1 }));
else if (sub === "cancel") {
  if (process.env.GH_CANCEL_LOG) appendFileSync(process.env.GH_CANCEL_LOG, rest[0] + "\\n");
  if (process.env.GH_RUN_PENDING) rmSync(process.env.GH_RUN_PENDING, { force: true });
}
else if (sub === "rerun") process.exit(1);
else if (sub === "list") {
  const commit = flag("--commit"), ref = flag("--branch");
  if (commit) {
    const rows = (fixture.byCommit[commit] ?? []).map((r) => row(r.id, commit, "ci/" + r.tier + "/x"));
    const live = process.env.GH_CI_FIXTURE + ".902";
    if (pending() && existsSync(live) && readFileSync(live, "utf8") === commit)
      rows.push({ ...row(902, commit, "ci/components/prd-throwaway-x"), status: "in_progress", conclusion: "" });
    console.log(JSON.stringify(rows));
  }
  else if (!ref) console.log("[]");
  else {
    const sha = git("ls-remote", "origin", "refs/heads/" + ref).split(/\\s+/)[0];
    const id = ref.includes("dev-narrowed") ? 900 : 902;
    if (sha) writeFileSync(process.env.GH_CI_FIXTURE + "." + id, sha);
    console.log(JSON.stringify(sha ? [row(id, sha, ref)] : []));
  }
} else if (sub === "download") {
  const id = Number(rest[0]);
  let verdict = Object.values(fixture.byCommit).flat().find((r) => r.id === id)?.verdict;
  if (id === 902 && fixture.requested) verdict = { ...fixture.requested, commit: readFileSync(process.env.GH_CI_FIXTURE + ".902", "utf8") };
  if (id === 900) {
    const sha = readFileSync(process.env.GH_CI_FIXTURE + ".900", "utf8");
    const { target, files } = JSON.parse(git("show", sha + ":.ci-narrowed.json"));
    const tests = fixture.devFails ?? [];
    verdict = { version: 1, commit: sha, target, narrowed: true, narrowedFiles: files, runId: "900", tier: "unit", ranTier: "unit",
      kind: tests.length ? "file" : "green", quarantineList: [], flaky: [], brake: { jobs: [], tests: [], files: [] },
      failed: { tests, files: [...new Set(tests.map((t) => t.file))], jobs: tests.length ? ["unit"] : [], unnamedJobs: [] } };
  }
  if (!verdict) process.exit(1);
  writeFileSync(join(flag("--dir"), "verdict.json"), JSON.stringify(verdict));
}
`;

// A `pglite:` hub (landing/land-fence.test.mjs) makes the landing queue live, and PGlite's folder
// belongs to one process while the landing, its holder and each queue call are separate
// ones: on such a hub the queue goes on a file in the test's root (RISA_LAND_QUEUE_FILE).
// Synchronous, so a test's own limit can't cut it short: Vitest only compares the time once
// it returns. Its limit here alone bounds a hung landing: 80 s, scaled for the load (400 s at
// most), under the longest limit of a test that calls it (lease-priority.test.mjs's 90 s,
// scaled alike), so past it no test could have passed (RISA-3928).
export const landWith = (extra, ...args) => {
  const env = {
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    RISA_PR_THROWAWAY: "1",
    PR_HEAD: git("rev-parse", "prd/throwaway-x"),
    ...extra,
  };
  if (env.RISA_HUB_URL?.startsWith("pglite:") && !env.RISA_LAND_QUEUE_FILE)
    env.RISA_LAND_QUEUE_FILE = join(root, "land-queue.json");
  return runGroup("bash", ["loops/landing/land.sh", "throwaway-x", "-m", "docs(throwaway-x): t", ...args], {
    cwd: repo,
    encoding: "utf8",
    env,
    limit: Math.ceil(scaledWait(80_000) / 1000),
  });
};
export const land = (...args) => landWith({}, ...args);

/**
 * Each test's throwaway repo: call once at the top of a test file. With QUEUE, the
 * landing queue is live on a file in the test's root (RISA_LAND_QUEUE_FILE, the queue's
 * test seam: the landings, their holders and each queue call are separate processes).
 * @param {{ queue?: boolean }} [opts]
 */
export function useLandRepo({ queue = false } = {}) {
  useRepoFrom(landTemplate, { queue });
}

/**
 * useLandRepo, with PREPARE's commits and files made once per test file: PREPARE runs
 * on a copy of the template (root, repo and git are that copy's, its origin its own),
 * and each test copies the prepared one, so a setup every test shares isn't repeated.
 * @param {() => void} prepare
 * @param {{ queue?: boolean }} [opts]
 */
export function usePreparedLandRepo(prepare, { queue = false } = {}) {
  let prepared;
  useRepoFrom(
    () => {
      prepared = realpathSync(tempDir("land-prepared-"));
      cpSync(landTemplate(), prepared, { recursive: true });
      root = prepared;
      repo = join(prepared, "repo");
      try {
        pointOrigin(prepared);
        prepare();
        packObjects(repo);
      } finally {
        root = repo = undefined;
      }
      return prepared;
    },
    { queue },
  );
  afterAll(() => removeTemp(prepared));
}

/**
 * usePreparedLandRepo for a file whose cases run concurrently (describe.concurrent,
 * RISA-3630): PREPARE gets a case on the prepared copy, made once per file, and the
 * returned function gives each case (its test context) its own copy, removed when it
 * finishes. A case's helpers read only its own root, repo and env, never this module's
 * root/repo or process.env, and its landings run async (spawnGroup), so cases overlap;
 * at most landSlots() cases hold a copy at once. The file's cases share a compile cache.
 * @param {(c: LandCase) => void} prepare
 * @returns {(context: { onTestFinished: (fn: () => void) => void, task?: { timeout: number } }) => LandCase}
 */
export function useLandCases(prepare) {
  let prepared;
  beforeAll(() => {
    prepared = realpathSync(tempDir("land-prepared-"));
    cpSync(landTemplate(), prepared, { recursive: true });
    pointOrigin(prepared);
    prepare(landCase(prepared, () => {}));
    packObjects(join(prepared, "repo"));
  });
  afterAll(() => removeTemp(prepared));
  const compileCache = useCompileCache();
  const slots = landSlots();
  beforeEach(() => slots.take());
  afterEach(() => slots.give());
  return (context) => {
    const dir = copyFixture(prepared, "land-", ["repo"]);
    context.onTestFinished(() => removeTemp(dir));
    return landCase(dir, context.onTestFinished, {
      cache: compileCache(dir),
      limitMs: context.task?.timeout,
    });
  };
}

/**
 * How many concurrent landing cases run at once: half the cores, at least 2 and at most
 * 5. A landing keeps most of a core busy, and a case slowed by its siblings on a small
 * runner (CI's four cores, whose load reads low) would meet its time limit. A case takes
 * its slot in beforeEach, so a wait counts against the hook's limit, not the case's;
 * Vitest starts at most maxConcurrency (5) at once, so a wait is about one case long.
 */
export function landSlots(size = Math.max(2, Math.min(5, Math.floor(availableParallelism() / 2)))) {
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
}

/**
 * @typedef {{ status: number | null, stdout: string, stderr: string }} LandRun
 * @typedef {ReturnType<typeof landCase>} LandCase
 */

// One case's throwaway repo under ROOT and its helpers, each reading only ROOT: what
// useRepoFrom puts in process.env per test is here each script's own env. CACHE is the
// case's compile cache env (useCompileCache), none for the prepared copy: cases copy it.
// LIMITMS is the case's own limit, already scaled (a hook's for a copy made in one).
function landCase(root, onFinished, { cache = {}, limitMs = scaledWait(BASE.hookTimeout) } = {}) {
  // A run gets what is left of 90% of the case's limit, so a stuck one, the case's second
  // too, ends with its output in the case's hands before Vitest times the case out (RISA-3928).
  const runsEnd = performance.now() + 0.9 * limitMs;
  const repo = join(root, "repo");
  const config = join(root, "config", "risa.json");
  const git = (...a) => exec("git", ["-C", repo, ...a]).trim();
  const commit = (files, msg) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    git("add", "-A");
    git("commit", "-qm", msg);
    return git("rev-parse", "HEAD");
  };
  /** @param {Record<string, string>} [extra] */
  const env = (extra = {}) => {
    const e = {
      ...process.env,
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      RISA_RUN_LOG: join(root, "run-log.jsonl"),
      RISA_LANDING_DIR: join(root, "landing"),
      RISA_CONFIG: config,
      RISA_SERVICES_CONFIG: "",
      ...cache,
      RISA_PR_THROWAWAY: "1",
      PR_HEAD: git("rev-parse", "prd/throwaway-x"),
      ...extra,
    };
    if (e.RISA_HUB_URL?.startsWith("pglite:") && !e.RISA_LAND_QUEUE_FILE)
      e.RISA_LAND_QUEUE_FILE = join(root, "land-queue.json");
    return e;
  };
  /**
   * CMD with ARGS, async, in a process group of its own killed when it ends or the case
   * does, with opts.env (the case's env() unless given) in opts.cwd (the repo unless given).
   * @param {string} cmd @param {string[]} args
   * @param {{ env?: Record<string, string | undefined>, cwd?: string }} [opts]
   * @returns {Promise<LandRun>}
   */
  const run = (cmd, args, opts = {}) =>
    new Promise((resolve, reject) => {
      const child = spawnGroup(cmd, args, {
        cwd: opts.cwd ?? repo,
        env: opts.env ?? env(),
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
   * landing/land.sh with EXTRA in its env (run above).
   * @param {Record<string, string>} extra @param {...string} args
   */
  const landWith = (extra, ...args) =>
    run("bash", ["loops/landing/land.sh", "throwaway-x", "-m", "docs(throwaway-x): t", ...args], {
      env: env(extra),
    });
  return {
    root,
    repo,
    config,
    git,
    commit,
    env,
    run,
    landWith,
    /** @param {...string} args */
    land: (...args) => landWith({}, ...args),
    /** @param {Record<string, string>} files */
    branch: (files) => {
      git("checkout", "-qb", "prd/throwaway-x");
      commit(files, "work");
      git("checkout", "-q", "dev");
    },
  };
}

function useRepoFrom(source, { queue }) {
  // The repo is built once per run (landTemplate); each test copies it into its
  // own root and points the copy's origin at the copy's bare repo.
  let template, servicesConfig, outerCache;
  const compileCache = useCompileCache();
  beforeAll(() => {
    template = source();
  });
  beforeEach(() => {
    root = realpathSync(tempDir("land-"));
    repo = join(root, "repo");
    cpSync(template, root, { recursive: true });
    pointOrigin(root);
    // The run log outside the throwaway repo, whose .loops/ isn't ignored: a log
    // there would be committed by a test's `git add -A`.
    process.env.RISA_RUN_LOG = join(root, "run-log.jsonl");
    // The landing journal outside it too, for the same reason.
    process.env.RISA_LANDING_DIR = join(root, "landing");
    // The scripts land runs read the config through RISA_CONFIG (they pass process.env on).
    config = process.env.RISA_CONFIG = join(root, "config", "risa.json");
    // No services (jobs/service-config.ts): no landing reads the machine's real
    // ~/.risa/services.json or asks for a restart. land-services.test.mjs sets its own.
    servicesConfig = process.env.RISA_SERVICES_CONFIG;
    process.env.RISA_SERVICES_CONFIG = "";
    // The scripts a test spawns share the file's compile cache (compile-cache.ts).
    const cache = compileCache(root);
    outerCache = Object.keys(cache).map((name) => [name, process.env[name]]);
    Object.assign(process.env, cache);
    if (queue) queueFile = process.env.RISA_LAND_QUEUE_FILE = join(root, "land-queue.json");
  });
  afterEach(() => {
    if (queue) delete process.env.RISA_LAND_QUEUE_FILE;
    queueFile = undefined;
    for (const [name, value] of outerCache)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    process.env.RISA_CONFIG = FIXTURE_CONFIG;
    if (servicesConfig === undefined) delete process.env.RISA_SERVICES_CONFIG;
    else process.env.RISA_SERVICES_CONFIG = servicesConfig;
    removeTemp(root);
  });
}

// The copy at DIR's repo/ fetches from and pushes to DIR's own origin.git: its
// .git/config's origin url rewritten in place, as `git remote set-url` would, without a
// git process per test.
const ORIGIN_URL = /(\[remote "origin"\]\n(?:\t[^\n]*\n)*?\turl = )[^\n]*/;
function pointOrigin(dir) {
  const file = join(dir, "repo", ".git", "config");
  const text = readFileSync(file, "utf8");
  if (!ORIGIN_URL.test(text)) throw new Error(`land-fixture: no origin url in ${file}`);
  writeFileSync(
    file,
    text.replace(ORIGIN_URL, (_, head) => head + join(dir, "origin.git")),
  );
}

// REPO's objects in one pack, not one file each: every test copies the repo and
// removes it, and a few hundred loose objects were half of that copy's files.
const packObjects = (dir) => exec("git", ["-C", dir, "repack", "-adq"]);

// What buildTemplate copies from this checkout, beside this file's own code:
// loops/ and ci/ without their tests, db/ (the hub's migrations, which the landing
// queue's operations read on a live hub), the backlog/ modules but the command (a stub),
// and bin/risa, the launcher land's drift sync runs.
const TEMPLATE_DIRS = ["loops", "ci", "db"];
const TEMPLATE_FILES = ["bin/risa"];
// landing/land.sh runs loops/landing/landings.ts too (a store topic's landing report).
const TEMPLATE_ROOTS = [...ENTRY_POINTS, "loops/landing/landings.ts"];
const TEMPLATE_BACKLOG = backlogFiles({ roots: TEMPLATE_ROOTS });
const copied = (src) => !src.endsWith(".test.mjs");
const TEMPLATE_NAME = /^land-template-[0-9a-f]{16}$/;
// A template no run has used for a day is an older checkout's: the next build removes it.
const TEMPLATE_STALE_MS = 24 * 60 * 60 * 1000;

/** The template's key: a hash of every file buildTemplate copies or runs (RISA-1306). */
export function templateKey() {
  const hash = createHash("sha256");
  const top = join(HERE, "..");
  const add = (file) => {
    hash.update(`${relative(top, file)}\0${statSync(file).mode & 0o111}\0`);
    hash.update(readFileSync(file));
    hash.update("\0");
  };
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(dir, ent.name);
      if (ent.isDirectory()) walk(path);
      else if (ent.isFile() && copied(path)) add(path);
    }
  };
  for (const sub of TEMPLATE_DIRS) walk(join(top, sub));
  for (const file of TEMPLATE_FILES) add(join(top, file));
  for (const file of TEMPLATE_BACKLOG) add(join(top, "backlog", file));
  return hash.digest("hex").slice(0, 16);
}

/**
 * The land template for KEY under BASE (the run's temp root), built by BUILD the
 * first time any test file asks: into a temp dir of its own, then renamed into
 * place, so a racing builder that loses the rename uses the winner's. It is never
 * removed by a test file; one no run has used for a day goes at the next build.
 * @param {{ base?: string, key?: string, build?: (dir: string) => void }} [opts]
 * @returns {string} the template's path
 */
export function landTemplate({ base = tmpdir(), key = templateKey(), build = buildTemplate } = {}) {
  const dir = join(base, `land-template-${key}`);
  if (existsSync(dir)) {
    const now = new Date();
    utimesSync(dir, now, now);
    return realpathSync(dir);
  }
  const tmp = tempDir("land-template-build-");
  try {
    build(tmp);
    renameSync(tmp, dir);
  } catch (e) {
    // Lost the race: the winner's template is complete, so ours goes.
    if (!existsSync(dir)) throw e;
  } finally {
    removeTemp(tmp);
  }
  pruneTemplates(base, dir);
  return realpathSync(dir);
}

/** Remove BASE's land templates other than KEEP that no run has used for a day. */
function pruneTemplates(base, keep) {
  for (const name of readdirSync(base)) {
    const path = join(base, name);
    if (!TEMPLATE_NAME.test(name) || path === keep) continue;
    try {
      if (Date.now() - statSync(path).mtimeMs > TEMPLATE_STALE_MS) removeTemp(path);
    } catch {
      // Another run removed it first.
    }
  }
}

// What every test starts from, built under DIR: the config, the stub gh, the
// bare origin and the repo with its base commit pushed, on dev. Git's sample hooks are
// removed from both (their hooks/ dirs stay: tests add hooks there) and the repo's
// objects packed, so each test's copy has fewer files to copy and remove.
function buildTemplate(dir) {
  root = dir;
  repo = join(dir, "repo");
  sampleFoldersConfig(join(dir, "config"));
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "gh"), GH);
  chmodSync(join(dir, "bin", "gh"), 0o755);
  exec("git", ["init", "-q", "--bare", "-b", "dev", join(dir, "origin.git")]);
  exec("git", ["init", "-q", "-b", "dev", repo]);
  for (const hooks of [join(dir, "origin.git", "hooks"), join(repo, ".git", "hooks")])
    for (const name of readdirSync(hooks)) if (name.endsWith(".sample")) rmSync(join(hooks, name));
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  git("config", "core.hooksPath", "/dev/null");
  git("remote", "add", "origin", join(dir, "origin.git"));
  for (const sub of TEMPLATE_DIRS)
    cpSync(join(HERE, "..", sub), join(repo, sub), { recursive: true, filter: copied });
  // cpSync keeps the mode, so the launcher stays executable.
  for (const file of TEMPLATE_FILES) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    cpSync(join(HERE, "..", file), join(repo, file));
  }
  // The plan's home, which the plan check and the cross gate read through.
  copyBacklog(repo, { cli: false, roots: TEMPLATE_ROOTS });
  // A stubbed backlog: what `backlog list --prd throwaway-x --json` would print.
  const items = [
    {
      id: "B-1",
      type: "feature",
      status: "ready",
      title: "A throwaway feature",
      commitRef: "prd/throwaway-x",
    },
    { id: "B-2", type: "bug", status: "triaged", title: "A follow-up bug" },
    { id: "B-3", type: "feature", status: "landed", title: "An earlier wave" },
  ];
  commit(
    {
      "web/a.ts": "1",
      "README.md": "r",
      // A CI workflow, so the CI gate runs: a project with none lands without one (RISA-3192).
      ".github/workflows/ci.yml": "name: CI\n",
      "loops/commands/backlog-front.ts": BACKLOG(items),
    },
    "base",
  );
  git("push", "-q", "origin", "dev");
  git("checkout", "-qb", "feature");
  git("checkout", "-q", "dev");
  packObjects(repo);
  root = repo = undefined;
}

export const branch = (files) => {
  git("checkout", "-qb", "prd/throwaway-x");
  commit(files, "work");
  git("checkout", "-q", "dev");
};
