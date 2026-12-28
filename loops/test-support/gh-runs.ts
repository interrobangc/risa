// GitHub's runs, as the landing tests' stub `gh` answers them: GH_CI, a node program that
// reads the case's fixture, and GH_RUNS, the bash in front of it that answers by itself what
// needs no fixture (a landing's gate asks about ten times, a node start each otherwise).

// $GH_CI_FIXTURE holds the verdicts already there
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

/**
 * gh_runs ARGS…: a `run …` or `api -X` call's answer, for a stub `gh` in bash: GH_CI's, without a node
 * start where the fixture isn't asked. A case whose $GH_CI is a program of its own has every call.
 */
export const GH_RUNS = `gh_runs() {
  local at sha id
  if [[ $GH_CI == */gh-ci.mjs ]]; then
    case "$1 $2 " in
      "api -X ") echo "{}"; exit ;;
      "run view ") if [[ -z $GH_RUN_PENDING || ! -e $GH_RUN_PENDING ]]; then
        echo '{"status":"completed","conclusion":"success","url":"https://example.test/run","attempt":1}'; exit; fi ;;
      "run list ") at=" $* "
        if [[ $at == *" --commit "* ]]; then
          at=\${at#* --commit }; at=\${at%% *}
          if [[ -z $GH_RUN_PENDING ]] && ! grep -q "$at" "$GH_CI_FIXTURE"; then echo "[]"; exit; fi
        elif [[ $at != *" --branch "* ]]; then echo "[]"; exit
        else
          at=\${at#* --branch }; at=\${at%% *}; id=902
          [[ $at != *dev-narrowed* ]] || id=900
          sha=$(git ls-remote origin "refs/heads/$at" | cut -f1)
          [[ -n $sha ]] || { echo "[]"; exit; }
          printf %s "$sha" > "$GH_CI_FIXTURE.$id"
          printf '[{"databaseId":%s,"headSha":"%s","headBranch":"%s","status":"completed","conclusion":"success","createdAt":"2026-01-01T00:00:00Z","url":"https://example.test/run/%s","workflowName":"CI","attempt":1}]\\n' "$id" "$sha" "$at" "$id"; exit
        fi ;;
    esac
  fi
  exec node "$GH_CI" "$@"
}
`;
