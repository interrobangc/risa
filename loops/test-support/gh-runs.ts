// GitHub's runs, as the landing tests' stub `gh` answers them. Each answer is written once:
// FAST, in bash, holds those that need no fixture read (a landing's gate asks about ten times, a node
// start each otherwise), and GH_CI, a node program, the rest; asked for one of FAST's, GH_CI asks it.
// GH_RUNS is what a stub `gh` in bash holds: FAST first, then GH_CI.

/** The page of a run. */
const PAGE = "https://example.test/run";
/** A finished run's state, the same wherever a run is told. */
const DONE = { status: "completed", conclusion: "success" };
/** A `run view` of a finished run. */
const VIEW = JSON.stringify({ ...DONE, url: PAGE, attempt: 1 });
/** A run's row in a listing, its id, sha and branch to fill in. */
const ROW = JSON.stringify({
  databaseId: "@ID@",
  headSha: "@SHA@",
  headBranch: "@BRANCH@",
  ...DONE,
  createdAt: "2026-01-01T00:00:00Z",
  url: `${PAGE}/@ID@`,
  workflowName: "CI",
  attempt: 1,
}).replace('"@ID@"', "@ID@");
/** The run asked for on a branch, and the one blame asks for on the trunk's narrowed copy. */
const REQUESTED = 902;
const NARROWED = 900;

/** What gh_fast's shell exits with where it has no answer. */
const NOT_FAST = 64;

/**
 * gh_fast ARGS…: ends the shell with the answer of a call that needs no fixture read, or returns. A read of
 * the fixture or of origin that fails ends it with a failure, never as an empty list.
 */
const FAST = `gh_fast() {
  local at refs sha id row
  case "$1 $2 " in
    "api "*) echo "{}"; exit ;;
    "run view ") [[ -n $GH_RUN_PENDING && -e $GH_RUN_PENDING ]] || { echo '${VIEW}'; exit; } ;;
    "run list ") at=" $* "
      if [[ $at == *" --commit "* ]]; then
        at=\${at#* --commit }; at=\${at%% *}
        [[ -z $GH_RUN_PENDING ]] || return 0
        grep -q "$at" "$GH_CI_FIXTURE"
        case $? in 0) return 0 ;; 1) echo "[]"; exit ;; *) exit 1 ;; esac
      elif [[ $at != *" --branch "* ]]; then echo "[]"; exit; fi
      at=\${at#* --branch }; at=\${at%% *}; id=${REQUESTED}
      [[ $at != *dev-narrowed* ]] || id=${NARROWED}
      refs=$(git ls-remote origin "refs/heads/$at") || exit 1
      sha=\${refs%%[[:space:]]*}
      [[ -n $sha ]] || { echo "[]"; exit; }
      printf %s "$sha" > "$GH_CI_FIXTURE.$id" || exit 1
      row='${ROW}'
      row=\${row//@ID@/$id}; row=\${row//@SHA@/$sha}; echo "[\${row//@BRANCH@/$at}]"; exit ;;
  esac
}
`;

// $GH_CI_FIXTURE holds the verdicts already there
// (byCommit: sha → [{ id, tier, verdict }]), what a requested run returns
// (requested), and the tests dev fails in blame's narrowed run (devFails). While the
// file $GH_RUN_PENDING exists, the requested run is in progress (listed by its commit
// too); `run cancel` logs to $GH_CANCEL_LOG and removes that file, so the next run ends.
export const GH_CI = `import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const pending = () => Boolean(process.env.GH_RUN_PENDING) && existsSync(process.env.GH_RUN_PENDING);
const fixture = JSON.parse(readFileSync(process.env.GH_CI_FIXTURE, "utf8"));
export const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const [cmd, sub, ...rest] = process.argv.slice(2);
const flag = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : null);
const row = (id, sha, branch) => JSON.parse(${JSON.stringify(ROW)}.replaceAll("@ID@", id).replace("@SHA@", sha).replace("@BRANCH@", branch));
const fast = spawnSync("bash", ["-c", ${JSON.stringify(`${FAST}gh_fast "$@"\nexit ${NOT_FAST}`)}, "gh", ...process.argv.slice(2)], { encoding: "utf8" });
if (fast.status !== ${NOT_FAST}) {
  process.stdout.write(fast.stdout);
  process.stderr.write(fast.stderr);
  if (fast.status !== 0) process.exit(1);
} else if (sub === "view") console.log(JSON.stringify({ status: "in_progress", url: "${PAGE}", attempt: 1 }));
else if (sub === "cancel") {
  if (process.env.GH_CANCEL_LOG) appendFileSync(process.env.GH_CANCEL_LOG, rest[0] + "\\n");
  if (process.env.GH_RUN_PENDING) rmSync(process.env.GH_RUN_PENDING, { force: true });
}
else if (sub === "rerun") process.exit(1);
else if (sub === "list") {
  const commit = flag("--commit");
  const rows = (fixture.byCommit[commit] ?? []).map((r) => row(r.id, commit, "ci/" + r.tier + "/x"));
  const live = process.env.GH_CI_FIXTURE + ".${REQUESTED}";
  if (pending() && existsSync(live) && readFileSync(live, "utf8") === commit)
    rows.push({ ...row(${REQUESTED}, commit, "ci/components/prd-throwaway-x"), status: "in_progress", conclusion: "" });
  console.log(JSON.stringify(rows));
} else if (sub === "download") {
  const id = Number(rest[0]);
  let verdict = Object.values(fixture.byCommit).flat().find((r) => r.id === id)?.verdict;
  if (id === ${REQUESTED} && fixture.requested) verdict = { ...fixture.requested, commit: readFileSync(process.env.GH_CI_FIXTURE + ".${REQUESTED}", "utf8") };
  if (id === ${NARROWED}) {
    const sha = readFileSync(process.env.GH_CI_FIXTURE + ".${NARROWED}", "utf8");
    const { target, files } = JSON.parse(git("show", sha + ":.ci-narrowed.json"));
    const tests = fixture.devFails ?? [];
    verdict = { version: 1, commit: sha, target, narrowed: true, narrowedFiles: files, runId: "${NARROWED}", tier: "unit", ranTier: "unit",
      kind: tests.length ? "file" : "green", quarantineList: [], flaky: [], brake: { jobs: [], tests: [], files: [] },
      failed: { tests, files: [...new Set(tests.map((t) => t.file))], jobs: tests.length ? ["unit"] : [], unnamedJobs: [] } };
  }
  if (!verdict) process.exit(1);
  writeFileSync(join(flag("--dir"), "verdict.json"), JSON.stringify(verdict));
}
`;

/**
 * gh_runs ARGS…: a `run …` or `api` call's answer, for a stub `gh` in bash: gh_fast's where it has one,
 * else GH_CI's. A case whose $GH_CI is a program of its own has every call.
 */
export const GH_RUNS = `${FAST}gh_runs() {
  [[ $GH_CI != */gh-ci.mjs ]] || gh_fast "$@"
  exec node "$GH_CI" "$@"
}
`;
