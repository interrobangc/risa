#!/usr/bin/env bash
# The "ready to land" report for a PRD branch: a link to try it, what it
# addresses (from the backlog), what it changes, and whether it can land.
# The orchestrator shows it to the user when a wave is green; anyone can run it
# at any time.
#
#   ready.sh [topic]      topic defaults to the worktree you're in
#
# The "Pull request" section names the open PR from prd/<topic> into dev and
# Codex's verdict on it (landing/codex-review.ts). READY_PR_BRANCH=<branch> looks for
# the PR from that branch instead (a test hook: a throwaway PR's head).
#
# The project's docBudget hook runs as land runs it (landing-lib.sh, doc_budget_note): a
# breach is a warning under the heading, not a blocker (land refuses it).
#
# Exits 0 when the branch can land, 1 when something still blocks it.
set -euo pipefail
# shellcheck source=shared/lib.sh
source "$(dirname "$0")/../shared/lib.sh"
# shellcheck source=landing-lib.sh
source "$(dirname "$0")/landing-lib.sh"
# shellcheck source=unsynced.sh
source "$(dirname "$0")/unsynced.sh"

# wait_note WHAT COMMAND… → COMMAND, its output and exit its own; still running after 10 s, one
# line on stderr names WHAT it waits for (RISA-4673). Fd 3 is the report's stderr, so a caller's
# 2>/dev/null doesn't hide the line.
exec 3>&2
wait_note() {
  local what=$1 rc=0 note
  shift
  (
    trap 'kill "${nap:-}" 2>/dev/null; exit 0' TERM
    sleep 10 3>&- &
    nap=$!
    wait "$nap" && echo "ready: still waiting on $what after 10 s" >&3
  ) >/dev/null 2>&1 &
  note=$!
  "$@" 3>&- || rc=$?
  kill "$note" 2>/dev/null || true
  wait "$note" 2>/dev/null || true
  return "$rc"
}

topic=${1:-$(n=$(here_name); [[ -n $n ]] && topic_of "$n")}
[[ -n $topic ]] || die "which PRD? (${prd_cmd} ready <topic>)"
branch=$prd_prefix$topic dir=$loops/$topic
git -C "$main" rev-parse --verify --quiet "$branch" >/dev/null || die "no branch $branch"
tip=$(git -C "$main" rev-parse --short "$branch")
ahead=$(git -C "$main" rev-list --count "$trunk..$branch")
drift=$(node "$loops_lib_dir/landing/trunk-drift.ts" drift "$main" "$branch" "$trunk" ${drift_skipped[@]+"${drift_skipped[@]}"})

blockers=()
((ahead > 0)) || blockers+=("nothing to land: $branch has no commits that $trunk lacks")
synced="up to date with it"
if [[ -n $drift ]] && unsynced_safe "$branch" "$trunk"; then
  synced="behind it only by changes that need no merge"
  drift=""
fi
[[ -z $drift ]] || blockers+=("$trunk has newer work ($(wc -l <<< "$drift" | tr -d ' ') file(s) changed): run \`${prd_cmd} sync\` in $dir, then check again")
if [[ -d $dir ]]; then
  [[ -z $(git -C "$dir" status --porcelain) ]] || blockers+=("uncommitted changes in $dir")
else
  blockers+=("no worktree at $dir, so the checks can't be confirmed (${prd_cmd} start $topic)")
fi

if ((${#blockers[@]})); then
  echo "# $branch isn't ready to land yet"
  echo
  for b in "${blockers[@]}"; do echo "- ✗ $b"; done
else
  echo "# $branch is ready to land"
  echo
  echo "\`$branch\` at \`$tip\`: $ahead commit(s) ahead of \`$trunk\`, $synced."
  if proposed=$(propose_tier "$trunk" "$branch" 2>/dev/null); then
    { read -r ptier; read -r pwhy; } <<< "$proposed"
    echo
    echo "Proposed tier: **$ptier** ($pwhy)."
    [[ $ptier == none ]] || echo "CI: $(wait_note "CI's verdict (GitHub)" ci_verdict "$branch" "$ptier" "$trunk")"
  fi
fi
# The doc budget land will hold it to (RISA-1575): its lines and a warning, no blocker.
budget=$(doc_budget_note "$branch")
if [[ -n $budget ]]; then
  echo
  sed 's/^/- ⚠ /' <<< "$budget"
fi

echo
echo "## Try it"
echo
port=$([[ -d $dir ]] && web_port "$dir" || true)
# A serve-started server with no web_port fact (tribble's hook prints none, so the
# browser checks don't ask for a built server): the config's stack.portEnv file's
# WEB_PORT, as bye reads it (RISA-3343).
if [[ -z $port && -d $dir ]] && port_env=$(config_get stack.portEnv 2>/dev/null) && [[ -n $port_env ]]; then
  port=$(env_get "$dir/$port_env" WEB_PORT)
fi
if [[ -z $port ]]; then
  echo "- No dev server (this worktree has no stack)."
elif [[ -n $(server_pids "$port") ]]; then
  echo "- **http://localhost:$port** (running)"
else
  echo "- http://localhost:$port (not running: \`${prd_cmd} serve $topic\`)"
fi
landing_hook try | sed 's/^/- /'

# The branch's last landing (RISA-3297): the newest first-parent merge on the
# trunk whose second parent is on the branch's own first-parent chain; both land
# paths make one. Mere ancestry isn't enough: another topic's merge before the fork
# reaches the branch too. After a landing the PR is merged and its items no longer
# ready, so the report names them.
landing=""
own=$(git -C "$main" rev-list --first-parent "$branch" 2>/dev/null || true)
while IFS=' ' read -r m p2; do
  [[ -n $p2 ]] || continue
  if grep -qxF "$p2" <<< "$own"; then landing=$m; break; fi
done < <(git -C "$main" rev-list --first-parent --merges -n 50 --format='%H %P' "$trunk" 2>/dev/null | awk '!/^commit /{print $1, $3}' || true)

echo
echo "## Pull request"
echo
pr_head=${READY_PR_BRANCH:-$branch}
if ! command -v gh >/dev/null 2>&1; then
  echo "- No PR check: \`gh\` isn't installed."
elif ! pr=$(wait_note "GitHub's open PRs" pr_for "$pr_head" 2>/dev/null); then
  echo "- Couldn't ask GitHub for the PR (\`gh auth status\`)."
elif [[ -z $pr && -n $landing ]]; then
  echo "- landed as \`${landing:0:7}\`"
  merged=$(wait_note "GitHub's merged PRs" host_cli gh pr list -R "$(gh_repo)" --head "$pr_head" --state merged --json number,mergeCommit 2>/dev/null |
    LANDING=$landing node -e '
      let prs = [];
      try { prs = JSON.parse(require("fs").readFileSync(0, "utf8") || "[]"); } catch {}
      const pr = prs.find((p) => p.mergeCommit?.oid === process.env.LANDING);
      if (pr) console.log(pr.number);
    ' || true)
  [[ -z $merged ]] || echo "- https://github.com/$(gh_repo)/pull/$merged"
elif [[ -z $pr ]]; then
  echo "- no PR yet: \`${prd_cmd} pr $topic\`"
else
  echo "- https://github.com/$(gh_repo)/pull/$pr"
  echo "- $(wait_note "GitHub's review state" pr_verdict "$pr" --line 2>/dev/null || echo "codex: couldn't read the review state")"
fi

echo
echo "## What it addresses"
echo
wait_note "the backlog's items" backlog_run list --all --prd "$topic" --json | MAIN=$main LANDING=$landing node -e '
  const { spawnSync } = require("child_process");
  const items = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const groups = [["Bugs fixed", "bug"], ["Features", "feature"], ["Changes", "change"], ["Chores", "chore"], ["Plans", "plan"], ["Questions", "question"]];
  const ready = items.filter((i) => i.status === "ready");
  const open = items.filter((i) => ["in-progress", "triaged", "inbox"].includes(i.status));
  // With nothing ready and a last landing M: the items it landed, by their commit in M^1..M.
  // One git for them all (RISA-4673): three per item took minutes on a topic with hundreds landed.
  const { MAIN: main, LANDING: m } = process.env;
  const brought = ready.length || !m ? [] : spawnSync("git", ["-C", main, "rev-list", `${m}^1..${m}`],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout.split("\n").filter(Boolean);
  const inLanding = (c) => c.length >= 4 && brought.some((sha) => sha.startsWith(c));
  const landed = items.filter((i) => ["landed", "staging", "live"].includes(i.status) && i.commit && inLanding(i.commit));
  const shown = ready.length ? ready : landed;
  if (landed.length) console.log(`Landed in \`${m.slice(0, 7)}\`:\n`);
  else if (!ready.length) console.log("No backlog item is marked done in this branch (`'"$backlog_cmd"' done B-<n>`).");
  for (const [label, type] of groups) {
    const rows = shown.filter((i) => i.type === type);
    if (!rows.length) continue;
    console.log(`**${label}**\n`);
    for (const r of rows) console.log(`- ${r.id} ${r.title}`);
    console.log();
  }
  const other = shown.filter((i) => !groups.some(([, t]) => t === i.type));
  for (const r of other) console.log(`- ${r.id} (${r.type}) ${r.title}`);
  if (open.length) {
    console.log(`**Still open in this PRD** (not finished by this landing)\n`);
    for (const r of open) console.log(`- ${r.id} ${r.title} (${r.status})`);
  }
'

echo
echo "## What changed"
echo
git -C "$main" log --first-parent --format='- %s (`%h`)' "$trunk..$branch" | grep -v "merge $trunk into" | head -30 || true
echo
git -C "$main" diff --shortstat "$trunk...$branch"
changed=$(git -C "$main" diff --name-only "$trunk...$branch")
notes=()
while IFS= read -r n; do [[ -z $n ]] || notes+=("$n"); done < <(landing_hook notes <<< "$changed")
grep -qE '(^|/)package\.json$|^pnpm-lock\.yaml$' <<< "$changed" && notes+=("changes **dependencies or scripts**: land runs the install in the main checkout when it is on dev, at the landed tip and clean of those files, else posts a notice to run it by hand")
if ((${#notes[@]})); then
  echo
  for n in "${notes[@]}"; do echo "- ⚠ $n"; done
fi

echo
if ((${#blockers[@]})); then
  exit 1
fi
echo "## To land it"
echo
echo "Say **\"land $topic\"** to the orchestrator, or run \`${prd_cmd} land $topic\`."
