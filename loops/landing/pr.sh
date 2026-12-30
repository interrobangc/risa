#!/usr/bin/env bash
# Open (or update) a branch's PR into dev, for CI, and for Codex's review.
#
#   pr.sh <topic|prd/<topic>|hotfix/<name>> [-m "<subject>"]
#
# For prd/ and hotfix/ branches; plan/ branches land locally and are refused.
# It refuses a branch that isn't synced with dev (trunk-drift.ts, as land does;
# backlog-only commits on dev don't count, nor drift that needs no merge:
# unsynced_safe), except where the landing queue is live (landing/land-line.ts
# queueLive, read as land does): there it prints one line that the queue's head
# syncs the branch before its gate, and goes on. Then:
#   1. pushes the main checkout's dev to origin/dev, fast-forward only, so the
#      PR's base is the dev the branch last synced with; when origin/dev has
#      commits dev lacks it runs dev-sync first, and stops if that stops
#      (landing-lib.sh, push_trunk);
#   2. pushes the branch (never forced);
#   3. opens the PR into dev, or updates the open one: the title is the landing
#      subject (-m, else the one `land` would build); the body lists the
#      topic's ready backlog items, the tier and its CI verdict on the tip (ci_verdict,
#      read only: the landing requests the run), and that plans
#      and the backlog are written outside review. Rerun it after every push.
#      A transient GitHub error (GraphQL's "Something went wrong", an HTTP 5xx,
#      a timeout) on the create or the edit is tried again, 3 tries in all
#      (RISA_PR_RETRY_SLEEP sets the backoff's seconds; the tests' 0); before
#      each new create it looks for the PR again, so a create that succeeded
#      despite its error is reused, never doubled. Any other error stops at once.
# Before the push it runs the project's docBudget hook as land does (lib.sh,
# doc_budget_note, through the seam `ci run` reads): a breach prints the hook's
# lines (the doc, its size, its budget) and refuses before any push or gh call,
# as land would refuse it after its gate (RISA-2657); a hook that didn't run is a
# warning. On a tip the trunk (drift_ref) has moved past it reads the branch's merge
# with the trunk (landing-lib.sh, budget_merge), as land does (RISA-2684). It prints the PR's URL.
# A new push needs a Codex review on every PR type `codexReview` leaves on (a topic's
# wave, a fix topic's, a hotfix's: all by default; codex-type.sh, codex_asked): there
# it first reads whether the PR's verdict carries to the head (landing-lib.sh, pr_verdict):
# one that does is named and nothing is asked (RISA-2252, RISA-2270); otherwise (a
# new PR, a state gh can't read) it comments "@codex review" on the PR once, as
# `review --again` does without waiting (a failed comment warns; the PR stays open),
# says a push needs that review, and `review <topic> --wait` waits for the verdict.
# A type turned off asks nothing: its code review gates it (`risa prompt skeptic
# code`). Nor does a change of docs or tooling alone (landing-lib.sh, review_need, as
# land's gates): it says so in one line, and whether a code review gates it (RISA-4124, RISA-5872).
#
# Test seam: RISA_PR_THROWAWAY=1 (a branch with "throwaway" in its name
# only) never pushes dev and measures the sync against origin/dev instead, so a
# throwaway branch cut from origin/dev can be opened while local dev is ahead.
set -euo pipefail
# shellcheck source=shared/lib.sh
source "$(dirname "$0")/../shared/lib.sh"
# shellcheck source=landing-lib.sh
source "$(dirname "$0")/landing-lib.sh"
# shellcheck source=unsynced.sh
source "$(dirname "$0")/unsynced.sh"
# shellcheck source=codex-type.sh
source "$(dirname "$0")/codex-type.sh"
use_node || true

what="" msg="" tier="" why=""
while (($#)); do
  case $1 in
    -m) msg=${2:?-m "subject"}; shift 2 ;;
    --tier) tier=${2:-}; [[ -n $tier && $tier != -* ]] || die "--tier needs a tier"; shift 2 ;;
    --why) why=${2:-}; [[ -n $why && $why != -* ]] || die "--why needs a reason"; shift 2 ;;
    -*) die "pr: unknown option $1 (-m \"<subject>\", --tier <t>, --why \"<reason>\")" ;;
    *) [[ -z $what ]] || die "pr: one branch or topic"; what=$1; shift ;;
  esac
done
[[ -n $what ]] || what=$(topic_of "$(here_name)")
[[ -n $what ]] || die "which branch? (${prd_cmd} pr <topic|$hotfix_prefix<name>>)"
branch=$(pr_branch "$what")
case $branch in
  "$prd_prefix"* | "$hotfix_prefix"*) ;;
  "$plan_prefix"*) die "$branch lands locally (${prd_cmd} land $branch): plans and docs skip review" ;;
  *) die "$branch: pr takes a $prd_prefix or $hotfix_prefix branch" ;;
esac
topic=$(branch_name "$branch")
dir=$(land_dir "$branch")
# ref: what is judged, measured and pushed (landing-lib.sh); the pull request's head stays the branch.
ref=$(landing_ref "$branch") || exit 1
export -n RISA_LANDING_TREE # not the project's hooks' to see
pr_seam "$branch"

git -C "$main" rev-parse --verify --quiet "$ref" >/dev/null || die "no branch $ref"
(($(git -C "$main" rev-list --count "$drift_ref..$ref") > 0)) || die "nothing to review: $branch has no commits that $drift_ref lacks"
# Whether the landing queue is live, read as land.sh reads it (landing/land-line.ts
# queueLive; no queue call).
queue_live=""
if node --input-type=module -e 'const { queueLive } = await import(process.argv[1]); process.exit(queueLive() ? 0 : 1)' \
  "$(cd "$(dirname "$0")" && pwd)/land-line.ts" 2>/dev/null; then
  queue_live=1
fi
drift=$(node "$loops_lib_dir/landing/trunk-drift.ts" drift "$main" "$ref" "$drift_ref" ${drift_skipped[@]+"${drift_skipped[@]}"}) || drift=""
if [[ -n $drift ]] && ! unsynced_safe "$ref" "$drift_ref"; then
  [[ -n $queue_live ]] ||
    die "$drift_ref has moved since $branch last synced: run \`${prd_cmd} sync\` in $dir, then \`${prd_cmd} pr\` again: the CI gate tests the synced tip"
  echo "$drift_ref has moved since $branch last synced: the landing queue's head syncs it before its gate"
fi
[[ $ref != "$branch" || ! -d $dir || -z $(git -C "$dir" status --porcelain) ]] ||
  echo "note: $dir has uncommitted changes; only the commits go up"

proposed=$(propose_tier "$drift_ref" "$ref" "$tier" "$branch") || die "unknown tier $tier (none, static, unit, integration, components, full)"
{ read -r proposal; read -r proposal_why; read -r tier_status; } <<< "$proposed"
tier=${tier:-$proposal}
# --tier none, which the diff refuses, opens with --why as a tier below the
# proposal does: a forced landing at none passes both (RISA-1738).
[[ $tier_status != refused || -n $why ]] ||
  die "--tier none skips the gate, and this diff proposes $proposal ($proposal_why): add --why \"<reason>\", or declare $proposal"
[[ $tier_status != below || -n $why ]] ||
  die "--tier $tier is below the proposal, $proposal ($proposal_why): add --why \"<reason>\", or declare $proposal"
tierline="$tier (proposed $proposal: $proposal_why)"
[[ $tier_status == ok ]] || tierline+="; below the proposal because: $why"
# The doc budget land will hold it to (RISA-1575): a breach refuses here, before
# any push or gh call, not late at land (RISA-2657). On a tip the trunk has moved
# past, it reads the merge with the trunk, as land does (RISA-2684).
doc_budget_note "$ref" --refuse --merge "$drift_ref" ||
  die "$branch grows a doc past its budget (the config's docBudget hook), which land refuses: trim it, commit, then \`${prd_cmd} pr\` again; no PR was opened or updated"

repo=$(gh_repo) || die "gh couldn't name origin's repository (gh auth status?)"
if [[ ${RISA_PR_THROWAWAY:-} != 1 ]]; then push_trunk; fi
git_push_retry -C "$main" push --quiet origin "refs/heads/$ref:refs/heads/$branch" ||
  die "couldn't push $branch to origin: $push_err (it is never forced: if origin's copy has moved, find out why first)"
tip=$(git -C "$main" rev-parse --short "$ref")
echo "pushed $branch ($tip)"

[[ -n $msg ]] || msg=$(land_subject "$branch")
items=$(backlog_run list --all --prd "$topic" --status ready --json |
  node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8"));
    console.log(r.map(i=>`- ${i.id} (${i.type}): ${i.title}`).join("\n"))')
[[ -n $items ]] || items="- none marked ready for \`$topic\`"
body=$(
  cat <<BODY
Lands \`$branch\` in \`$trunk\` ($tip).

**Backlog items:**
$items

**Tier:** $tierline

**CI:** $(ci_verdict "$branch" "$tier" "$drift_ref" "$ref")

Plans, PRDs and the backlog are written outside review (a plan branch merges onto \`$trunk\` locally; with \`inbox.planning\` they live in the inbox store), so review the code here, not \`plans/\` or docs prose.

Opened by \`${prd_cmd} pr\`; it merges with \`${prd_cmd} land\` on the dev keeper's word once its reviews are clean.
BODY
)

# gh_once ARGS… → runs gh ARGS: its stdout in $out; on failure its stderr is shown
# and kept in $err.
gh_once() {
  local f
  f=$(mktemp "${TMPDIR:-/tmp}/risa-pr-gh.XXXXXX")
  out=$(host_cli gh "$@" 2>"$f") && { rm -f "$f"; return 0; }
  err=$(<"$f")
  rm -f "$f"
  [[ -z $err ]] || printf '%s\n' "$err" >&2
  return 1
}
# retry_after TRY → true, after a backoff, when the last gh error ($err) was
# transient (GraphQL's "Something went wrong", an HTTP 5xx, a timeout) and TRY
# is below pr_tries; false for any other error and on the last try.
pr_tries=3
retry_after() {
  (($1 < pr_tries)) || return 1
  gh_transient "$err" || return 1
  echo "a transient GitHub error: trying again ($(($1 + 1))/$pr_tries)" >&2
  sleep "${RISA_PR_RETRY_SLEEP:-$((2 * $1))}"
}

number=$(pr_for "$branch") || die "gh couldn't list $branch's PRs"
try=1
if [[ -n $number ]]; then
  until gh_once pr edit "$number" -R "$repo" --title "$msg" --body "$body"; do
    retry_after "$try" || die "couldn't update PR #$number"
    try=$((try + 1))
  done
  url=$(host_cli gh pr view "$number" -R "$repo" --json url -q .url 2>/dev/null)
  echo "updated PR #$number: $url"
else
  # reuse_pr WHY → true, with $number and $out (its URL) set, when $branch has an
  # open PR: a create can succeed despite its error, or a concurrent run can open
  # it first; reuse that PR, never open a second.
  reuse_pr() {
    number=$(pr_for "$branch") || die "gh couldn't list $branch's PRs"
    [[ -n $number ]] || return 1
    out=$(host_cli gh pr view "$number" -R "$repo" --json url -q .url 2>/dev/null)
    echo "PR #$number $1"
  }
  until gh_once pr create -R "$repo" --base "$trunk" --head "$branch" --title "$msg" --body "$body"; do
    # Another run opened it between the lookup and this create (RISA-2462).
    if grep -qi "pull request already exists" <<<"$err"; then
      reuse_pr "was opened by another run" && break
      die "couldn't open a PR from $branch into $trunk"
    fi
    retry_after "$try" || die "couldn't open a PR from $branch into $trunk"
    try=$((try + 1))
    reuse_pr "was opened despite GitHub's error" && break
  done
  url=$out
  echo "opened $url"
fi
# What the change is decides first (landing-lib.sh, review_need, the rule land's gates take): ordinary
# docs and moves of the Risa pin are owed no review, prompts, skills, role docs and tooling the code
# review alone (RISA-4124, RISA-5778, RISA-5872).
owed=$(review_need "$drift_ref" "$ref")
if [[ $owed == none ]]; then
  echo "no review: the diff against $drift_ref is only ordinary docs or a move of the Risa pin, which land lands without one"
  exit 0
fi
# Which PR types ask Codex is the config's `codexReview`, every type by default
# (codex-type.sh, RISA-4567); land's gate reads the same.
if [[ $owed == code\ * ]] || ! codex_asked; then
  [[ $owed != code\ * ]] || codex_why=${owed#code }
  echo "no Codex review: turned off by $codex_why; the code review gates it (\`${prd_cmd} prompt skeptic code\`, then \`${prd_cmd} skeptic run --kind code\`)"
  exit 0
fi
# A verdict that is clean on the head (landing/codex-review.ts's carried: over plain dev
# merges and docs-only commits) needs no new review: say which, and ask nothing
# (RISA-2252, RISA-2270). A new PR, or a state gh can't read, has none: ask.
carries=""
[[ -z $number ]] || carries=$(pr_verdict "$number" 2>/dev/null | CODEX_MJS="$loops_lib_dir/landing/codex-review.ts" node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const { verdictLine } = await import(process.env.CODEX_MJS);
  let v;
  try { v = JSON.parse(readFileSync(0, "utf8")); } catch { process.exit(0); }
  if (v.state === "clean") console.log(verdictLine(v));') || carries=""
if [[ -n $carries ]]; then
  echo "no new Codex review needed: the verdict carries ($carries)"
else
  which=$url
  [[ -z $number ]] || which="PR #$number"
  if host_cli gh pr comment -R "$repo" "${number:-$url}" --body "@codex review" >/dev/null; then
    echo "asked Codex to review $which"
  else
    echo "warning: couldn't ask Codex to review $which: run \`${prd_cmd} review ${branch#"$prd_prefix"} --again\`" >&2
  fi
  echo "a new push needs a Codex review (a clean verdict carries over a plain dev merge); ${prd_cmd} review ${branch#"$prd_prefix"} --wait (in the background) waits for it, and asks for it when the verdict doesn't carry"
fi
