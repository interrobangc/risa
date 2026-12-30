#!/usr/bin/env bash
# What landing's scripts share, and dev-sync, on loops/shared/lib.sh: sourced after it, or alone (it
# sources lib.sh then). Source it; don't run it.
#
# Its callers: pr.sh, ready.sh, review.sh and land.sh here, the shells shell-lib.ts and check-prepare.ts
# start, loops/commands/arms-checkout.ts (dev-sync, sync and check) and the backlog's pickup
# (backlog/inbox/backlog-inbox.ts). What the trunk changed is asked of trunk-drift.ts.

# shellcheck source=../shared/lib.sh
declare -F env_get >/dev/null || source "$(dirname "${BASH_SOURCE[0]}")/../shared/lib.sh"

# drift_skipped → the files trunk-drift.ts's drift skips: config.ts's DRIFT_SKIP_KEYS, from dump's _driftSkipKeys
# lines; land's carry check reads the same keys (ci-paths.ts's driftSkipped, RISA-3065).
drift_skipped=()
while IFS= read -r _k; do
  _b=$(config_get "$_k" 2>/dev/null) && [[ -n $_b ]] && drift_skipped+=("$_b")
done < <(config_get _driftSkipKeys)
unset _b _k

# not_files FILE… → stdin without the lines that are exactly one of FILEs (none
# named: all of it). Never fails.
not_files() {
  if (($#)); then grep -vxF -f <(printf '%s\n' "$@") || true; else cat; fi
}

# docs_re → the files a clean Codex verdict carries over: Markdown (`*.md`
# anywhere, plans included). Which reviews a change is owed is review_need's to say.
# landing/codex-review.ts takes it too (--docs), for commits after Codex's approval.
docs_re='\.md$'
# docs_only BASE TIP → succeeds when BASE...TIP changes something and every
# file it changes is docs (docs_re). An empty diff is not docs only.
# --no-renames lists both sides of a rename, so a code file renamed to .md
# isn't docs only. The rule is landing/trunk-drift.ts's; anything but 0 is no.
docs_only() { node "$loops_lib_dir/landing/trunk-drift.ts" docs-only "$main" "$1" "$2" "$docs_re"; }
# review_need BASE TIP → the reviews BASE...TIP is owed by what it is (landing/review-need.ts): `none`,
# `code <what turns Codex off>` or `codex`, which is also the answer when it can't be asked.
review_need() { node "$loops_lib_dir/landing/review-need.ts" "$main" "$1" "$2" || echo codex; }

# The tier and the CI verdict.

# no_ci_workflow MAIN TRUNK BRANCH → whether the project has no CI workflow (RISA-3192): no
# .yml or .yaml under .github/workflows/ in MAIN's repo on the TRUNK ref nor on BRANCH's tip. A
# tree that can't be read is a workflow (fail closed). Land, `check` on a builder's branch and
# landing/ci-check.ts read it.
no_ci_workflow() {
  local ref files
  for ref in "$2" "$3"; do
    files=$(git -C "$1" ls-tree -r --name-only "$ref" -- .github/workflows/ 2> /dev/null) || return 1
    ! grep -qE '\.ya?ml$' <<< "$files" || return 1
  done
}

# propose_tier BASE TIP [DECLARED] [BRANCH] → three lines from check-plan.mjs: the tier
# this diff (BASE...TIP, which check-plan.mjs computes) should wait for, why, and
# ok | below | refused for the declared tier. The branch (BRANCH, else TIP when it names
# one) gets the wave cap (check-plan.mjs --branch); a prd/ branch whose registry row is
# standing, or whose rows can't be read, proposes as today (--standing).
propose_tier() {
  local branch=${4:-} rows wave=()
  [[ -n $branch ]] || ! git -C "$main" show-ref --verify --quiet "refs/heads/$2" || branch=$2
  if [[ -n $branch ]]; then
    wave=(--branch "$branch")
    if [[ $branch == "$prd_prefix"* ]] && { ! rows=$(cd "$main" && backlog_run prd list --json 2>/dev/null) ||
      node -e 'let rows; try { rows = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch { process.exit(0); }
        process.exit(rows.find((r) => r.topic === process.argv[1])?.flags?.includes("standing") ? 0 : 1)' \
        "${branch#"$prd_prefix"}" <<<"$rows"; }; then
      wave+=(--standing)
    fi
  fi
  node "$loops_lib_dir/check-plan.mjs" --propose --repo "$main" --base "$1" --head "$2" \
    ${3:+--declared "$3"} "${wave[@]}"
}

# ci_verdict BRANCH TIER BASE [REF] → one line for reports: the CI verdict at TIER or
# higher on BRANCH's tip, or REF's (ci gate --peek: it reads only, and requests no run),
# "none needed (tier none)", or "no verdict read" when CI couldn't be asked.
ci_verdict() {
  local line
  if [[ $2 == none ]]; then echo "none needed (tier none)"; return 0; fi
  line=$(cd "$main" && node "$loops_lib_dir/../ci/ci.mjs" gate "$1" --sha "$(git -C "$main" rev-parse "${4:-$1}")" --tier "$2" \
    --base "$(git -C "$main" rev-parse "$3")" --peek 2>&1 | grep -m1 -E '^(verdict|no )' || true)
  echo "${line:-no verdict read}"
}

# quarantine_lines REF LIST → LIST's entries at REF, sorted: each line is
# <file><TAB><test's full name><TAB><id>, and # lines are comments.
quarantine_lines() {
  git -C "$main" show "$1:$2" 2>/dev/null | grep -v '^[[:space:]]*\(#\|$\)' | sort -u || true
}

# trunk_unquarantined BRANCH [REF] → the test files whose quarantine lines dev (or
# REF) dropped since BRANCH last merged it, where BRANCH's copy isn't REF's: a
# skipped merge would run BRANCH's old, unfixed file unquarantined (RISA-1287), so
# `sync` merges for these. Empty with no quarantine list (paths.quarantine).
trunk_unquarantined() {
  local list base ref=${2:-$trunk} f
  list=$(config_get paths.quarantine 2>/dev/null) || return 0
  base=$(git -C "$main" merge-base "$1" "$ref") || return 0
  git -C "$main" diff --quiet "$base" "$ref" -- "$list" && return 0
  comm -23 <(quarantine_lines "$base" "$list") <(quarantine_lines "$ref" "$list") | cut -f1 | sort -u |
    while IFS= read -r f; do
      [[ -n $f ]] || continue
      git -C "$main" diff --quiet "$1" "$ref" -- "$f" || echo "$f"
    done
}

# The doc budget and the project's landing hook.

# budget_merge [BRANCH TRUNK] → the sha of a commit merging TRUNK (drift_ref by
# default) into BRANCH (branch by default), for the doc budget to read (RISA-1838),
# the main checkout untouched: git merge-tree --write-tree and commit-tree on git
# 2.38 or newer, else a merge in a temporary worktree, removed after. Fails (no
# sha) when the merge conflicts or can't be built: the tip is read then, and the
# landing's own merge judges the conflict. landing/land.sh's doc budget and `risa pr`
# (doc_budget_note --merge, RISA-2684) both read this one (RISA-2706).
budget_merge() {
  local b=${1:-$branch} d=${2:-$drift_ref} v major minor tree tmp sha rc=0
  local -x GIT_AUTHOR_NAME=risa GIT_AUTHOR_EMAIL=risa@localhost GIT_COMMITTER_NAME=risa GIT_COMMITTER_EMAIL=risa@localhost
  v=$(git version) || return 1
  v=${v#git version }
  IFS=. read -r major minor _ <<< "$v"
  if ((major > 2 || (major == 2 && ${minor%%[!0-9]*} >= 38))); then
    tree=$(git -C "$main" merge-tree --write-tree --no-messages "$b" "$d" 2>/dev/null) || return 1
    git -C "$main" commit-tree "${tree%%$'\n'*}" -p "$b" -p "$d" -m "doc budget: merge $d into $b"
    return
  fi
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/risa-land-budget.XXXXXX") || return 1
  if git -C "$main" -c core.hooksPath=/dev/null worktree add -q --detach "$tmp/merge" "$b" 2>/dev/null &&
    git -C "$tmp/merge" -c core.hooksPath=/dev/null merge -q --no-ff --no-verify \
      -m "doc budget: merge $d into $b" "$d" >/dev/null 2>&1; then
    sha=$(git -C "$tmp/merge" rev-parse HEAD) || rc=1
  else
    rc=1
  fi
  git -C "$main" worktree remove --force "$tmp/merge" 2>/dev/null || git -C "$main" worktree prune 2>/dev/null || true
  rm -rf "$tmp"
  ((rc == 0)) && echo "$sha"
}

# doc_budget_note BRANCH [--refuse] [--merge REF] → the doc budget land would hold
# BRANCH to, ahead of the landing (RISA-1575: `risa pr` and `risa ready`): with
# hooks.docBudget set, runs it as landing/land.sh does (doc_budget_hook, TRUNK BRANCH
# MAIN) and prints its lines (the doc, its bytes, its budget), then a one-line
# warning on a breach (exit 1) or a hook that didn't run. Never fails, land is
# where it refuses; with --refuse (`risa pr`, RISA-2657) a breach prints the
# hook's lines and returns 1, for the caller to refuse on. With --merge REF (the
# ref land measures the sync against, its drift_ref) and REF not in BRANCH, it
# reads BRANCH's merge with REF (budget_merge) against REF, as land does on an
# unsynced tip (RISA-2684), naming the merge in a line first; a merge that can't
# be built reads the tip. No hook: nothing.
doc_budget_note() {
  has_hook docBudget || return 0
  local out rc=0 refuse="" with="" name=$1 head=$1 base=$trunk m
  shift
  while (($#)); do
    case $1 in
      --refuse) refuse=1; shift ;;
      --merge) with=${2:?--merge REF}; shift 2 ;;
      *) die "doc_budget_note: unknown argument $1" ;;
    esac
  done
  if [[ -n $with ]] && ! git -C "$main" merge-base --is-ancestor "$with" "$head" 2>/dev/null &&
    m=$(budget_merge "$head" "$with") && [[ -n $m ]]; then
    echo "doc budget: read on the merge of $head with $with (${m:0:8}, built only to measure), as land reads an unsynced tip"
    base=$with head=$m
  fi
  out=$(doc_budget_hook "$base" "$head" "$main" 2>&1) || rc=$?
  [[ -z $out ]] || printf '%s\n' "$out"
  if ((rc == 1)); then
    [[ -z $refuse ]] || return 1
    echo "warning: $name grows a doc past its budget (the config's docBudget hook): trim it before land"
  elif ((rc)); then
    echo "warning: the doc budget (the config's docBudget hook) failed to run (exit $rc): fix it before land"
  fi
  return 0
}

# landing_hook ARG… → the project's landing hook (hooks.landing: how to try a
# landing, what the main checkout needs after one), its lines on stdout; nothing
# when the config sets none. Never fails.
landing_hook() {
  config_get hooks.landing >/dev/null 2>&1 || return 0
  run_hook landing "$@" || true
}

# GitHub pull requests. Every call goes through `gh` (host_cli), against origin's repository.

# host_cli gh ARG… → gh run through the host layer
# (host.ts): its output and its exit. No other core script runs it.
host_cli() { node "$loops_lib_dir/config/host.ts" "$@"; }

# gh_transient TEXT → true when TEXT (a gh command's stderr) is a transient GitHub
# error worth trying again: GraphQL's "Something went wrong", an HTTP 5xx, a timeout.
# landing/pr.sh's create and edit and landing/land.sh's merge retry on it.
gh_transient() {
  grep -Eqi 'Something went wrong|HTTP 5[0-9][0-9]|\b5[0-9][0-9] (Internal|Bad Gateway|Service|Gateway)|timed? ?out|timeout' <<<"$1"
}

# pr_branch WHAT → the branch a command means: prd/, plan/ and hotfix/ branches
# (or any other with a slash) as given, else a topic's prd/<topic>.
pr_branch() { case $1 in */*) echo "$1" ;; *) echo "$prd_prefix$1" ;; esac; }

# gh_repo → origin's owner/name (cached per shell).
gh_repo() {
  [[ -n ${_gh_repo:-} ]] || _gh_repo=$(cd "$main" && host_cli gh repo view --json nameWithOwner -q .nameWithOwner) || return 1
  echo "$_gh_repo"
}

# pr_for BRANCH → the number of BRANCH's open PR into dev, or nothing.
pr_for() {
  local repo
  repo=$(gh_repo) || return 1
  host_cli gh pr list -R "$repo" --head "$1" --base "$trunk" --state open --json number -q '.[0].number // empty'
}

# pr_state NUMBER → the PR's state as GraphQL JSON (landing/codex-query.ts's PR_QUERY):
# head, reviews, review threads, comments and reactions.
pr_state() {
  local repo query
  repo=$(gh_repo) || return 1
  query=$(ts_node --input-type=module -e "import { PR_QUERY } from '$loops_lib_dir/landing/codex-query.ts'; process.stdout.write(PR_QUERY)")
  host_cli gh api graphql -F owner="${repo%%/*}" -F name="${repo#*/}" -F number="$1" -f query="$query"
}

# pr_verdict NUMBER [--line|--text] → Codex's verdict on the PR's head (JSON,
# one line, or the line and the findings); a clean one carries over dev merges
# and over docs-only commits after the approval (docs_re, as landing/land.sh passes it).
pr_verdict() {
  local state
  state=$(pr_state "$1") || return 1
  ts_node "$loops_lib_dir/landing/codex-review.ts" --repo="$main" --trunk="$trunk" --docs="$docs_re" ${2:+"$2"} <<< "$state"
}

# pr_seam BRANCH → sets drift_ref, what a PR's branch must be synced with: dev,
# or origin/dev under the live-test seam RISA_PR_THROWAWAY=1 (landing/pr.sh and
# landing/land.sh: they then never push dev, and land stops before the merge). The seam
# takes only a branch with "throwaway" in its name.
pr_seam() {
  drift_ref=$trunk
  [[ ${RISA_PR_THROWAWAY:-} == 1 ]] || return 0
  [[ $1 == *throwaway* ]] || die "RISA_PR_THROWAWAY=1 is for throwaway branches only (a name with \"throwaway\" in it)"
  fetch_trunk || die "couldn't fetch origin/$trunk"
  drift_ref=origin/$trunk
  echo "RISA_PR_THROWAWAY: $trunk is never pushed; $1 is measured against $drift_ref"
}

# land_dir BRANCH → the worktree a prd/, plan/ or hotfix/ branch lives in.
land_dir() {
  case $1 in
    "$plan_prefix"*) echo "$loops/plan-${1#"$plan_prefix"}" ;;
    "$hotfix_prefix"*) echo "$loops/hotfix-${1#"$hotfix_prefix"}" ;;
    *) echo "$loops/${1#*/}" ;;
  esac
}

# landing_ref BRANCH [apart] → what git reads of BRANCH, pushes and merges: the branch of a landing's own worktree
# (RISA_LANDING_TREE, set by check-and-land: landing-tree.ts), which starts at the commit that lands; else
# BRANCH itself. A folder that isn't there, or is on another branch, is refused: 1, said on stderr.
landing_ref() {
  local ref
  [[ -n ${RISA_LANDING_TREE:-} ]] || { echo "$1"; return 0; }
  # The name is landing-ref.ts's to give.
  ref=$(ts_node -e 'import(process.argv[1]).then((m) => console.log(m.landingRef(process.argv[2])))' \
    "$loops_lib_dir/landing/landing-ref.ts" "$1") || return 1
  local on
  on=$([[ -d $RISA_LANDING_TREE ]] && git -C "$RISA_LANDING_TREE" branch --show-current 2>/dev/null) || on=none
  # On no branch while its checks run, which are then told whose it is by name (check-side.ts): for a caller
  # that only reads (`apart`), never one that pushes or merges.
  [[ $on == "$ref" || (${2:-} == apart && -z $on && ${RISA_LANDING_BRANCH:-} == "$1") ]] || {
    echo "RISA_LANDING_TREE names $RISA_LANDING_TREE, which isn't the worktree of a landing of $1: nothing landed" >&2
    return 1
  }
  echo "$ref"
}

# land_subject BRANCH → the subject `land` gives a branch without -m:
# feat(<topic>): land prd/<topic> (B-1, B-2), fix(…) when every ready item is a
# bug or for a hotfix, docs(…) for a plan branch. A hotfix's own item (its
# session record's) is among the ids.
land_subject() {
  local topic=${1#*/} ids type
  ids=$(backlog_run list --all --prd "$topic" --status ready --json |
    node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8"));
      const t=r.length&&r.every(i=>i.type==="bug")?"fix":"feat";
      console.log(t+"\t"+r.map(i=>i.id).join(", "))')
  type=${ids%%$'\t'*}; ids=${ids#*$'\t'}
  [[ $1 == "$plan_prefix"* ]] && type=docs
  if [[ $1 == "$hotfix_prefix"* ]]; then
    type=fix
    # A hotfix's item (its session record's item: prd.sh hotfix --item, or the one an
    # agent-started hotfix filed, RISA-2156), so its landing commit cites it.
    local item
    item=$(ts_node "$loops_lib_dir/sessions/sessions.ts" get "hotfix-${topic//\//-}" item 2>/dev/null) || item=""
    [[ -z $item || ", $ids, " == *", $item, "* ]] || ids=${ids:+$ids, }$item
  fi
  echo "$type($topic): land $1${ids:+ ($ids)}"
}

# Pushing dev, and dev-sync.

inbox_path=${backlog_files[1]}

# git_push_retry ARG… → `git ARG…` (a push), tried again up to three times in all
# (backoff 2 s, then 5 s; RISA_PUSH_RETRY_SLEEP overrides both) when it fails with a
# transient connection error; a rejection (non-fast-forward) is never retried, since
# pushes are never forced. On failure $push_err holds git's reason. With no ssh of the
# operator's (GIT_SSH_COMMAND, GIT_SSH, core.sshCommand), ssh runs in batch mode with timeouts, so a dead
# connection fails in about a minute and a missing agent at once (RISA-1681, RISA-1647;
# ci/ci-io.mjs sets the same for ci's own pushes). landing/pr.sh, push_trunk and land's
# push of a branch it synced (RISA-3822) call it.
git_push_retry() {
  local try=1 f out waits=(2 5)
  # The operator's own ssh wins: GIT_SSH_COMMAND, GIT_SSH, or core.sshCommand in the repo
  # the push runs in (the env var would override it, losing a configured identity).
  local at=()
  [[ ${1:-} != -C ]] || at=(-C "$2")
  [[ -n ${GIT_SSH_COMMAND:-} || -n ${GIT_SSH:-} ]] || [[ -n $(git ${at[@]+"${at[@]}"} config core.sshCommand 2>/dev/null) ]] ||
    export GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=4"
  f=$(mktemp "${TMPDIR:-/tmp}/risa-push.XXXXXX")
  push_err=
  while :; do
    if git "$@" 2>"$f"; then rm -f "$f"; return 0; fi
    out=$(<"$f")
    # git's reason: a hook's remote: lines, then the fatal: or [rejected] line (else the last).
    push_err=$(grep '^remote: *[^ ]' <<<"$out" | sed 's/^remote: *//' | paste -sd ';' - || true)
    push_err+=${push_err:+; }$(grep -m1 -E '^fatal:|\[(remote )?rejected\]' <<<"$out" ||
      grep -v '^[[:space:]]*$' <<<"$out" | tail -n 1 || true)
    push_err=$(sed 's/^[[:space:]]*//' <<<"$push_err")
    if ((try >= 3)) || grep -q -e '\[rejected\]' -e 'non-fast-forward' <<<"$out" ||
      ! grep -Eqi 'Could not read from remote repository|Connection .*(closed|reset|timed out)|Operation timed out|early EOF' <<<"$out"; then
      [[ -z $out ]] || printf '%s\n' "$out" >&2
      rm -f "$f"
      return 1
    fi
    echo "a push failed (${push_err}): trying again ($((try + 1))/3)" >&2
    sleep "${RISA_PUSH_RETRY_SLEEP:-${waits[try - 1]}}"
    try=$((try + 1))
  done
}

# fetch_trunk → fetch origin's trunk into the main checkout (dev_sync, push_trunk,
# pr_seam, landing/land.sh). Another process fetching the same ref at that moment
# fails it with git's "cannot lock ref": that tries again, 5 tries 0.5 s apart
# (RISA-1586, RISA-1934); any other failure fails at once. git's stderr passes on.
fetch_trunk() {
  local err try
  for try in 1 2 3 4 5; do
    err=$(git -C "$main" fetch --quiet origin "$trunk" 2>&1 >/dev/null) && return 0
    [[ $err == *"cannot lock ref"* ]] && ((try < 5)) || {
      printf '%s\n' "$err" >&2
      return 1
    }
    sleep 0.5
  done
}

# push_trunk → push the main checkout's dev to origin/dev, fast-forward only
# (never forced), under the backlog lock. When origin/dev has commits dev lacks
# it runs dev-sync first; a conflict there stops the push.
push_trunk() {
  local there
  fetch_trunk || die "couldn't fetch origin/$trunk"
  there=$(git -C "$main" rev-parse --verify --quiet "refs/remotes/origin/$trunk" || true)
  if [[ -n $there ]] && ! git -C "$main" merge-base --is-ancestor "$there" "refs/heads/$trunk"; then
    (dev_sync "a push of $trunk") || die "origin/$trunk has commits $trunk lacks and dev-sync stopped: nothing was pushed"
  fi
  with_backlog_lock _push_trunk
}

# land_push_trunk → push_trunk for a landing, just before its merge. The landing's
# checks saw dev as it was, so a pickup that brings anything but the files
# drift_skipped names refuses (nothing has landed; a sync and rerun judge it) unless
# landing/land.sh's land_pickup_ok passes the picked-up dev through an unsynced landing's
# refusals and its merge's typecheck (RISA-1519).
land_push_trunk() {
  local before after moved
  before=$(git -C "$main" rev-parse "refs/heads/$trunk")
  push_trunk
  after=$(git -C "$main" rev-parse "refs/heads/$trunk")
  [[ $before != "$after" ]] || return 0
  moved=$(git -C "$main" diff --name-only "$before" "$after" | not_files ${drift_skipped[@]+"${drift_skipped[@]}"})
  [[ -n $moved ]] || return 0
  if declare -F land_pickup_ok >/dev/null && land_pickup_ok "$after"; then
    echo "origin/$trunk brought changes this landing's checks didn't see (${moved%%$'\n'*}…): $branch takes them as an unsynced landing would (its merge's checks passed), landing on"
    return 0
  fi
  die "origin/$trunk brought changes this landing's checks didn't see (${moved%%$'\n'*}…): nothing landed; run \`${prd_cmd} sync\`, then land again"
}

_push_trunk() {
  local here there
  here=$(git -C "$main" rev-parse "refs/heads/$trunk")
  there=$(git -C "$main" rev-parse --verify --quiet "refs/remotes/origin/$trunk" || true)
  if [[ $here == "$there" ]]; then echo "origin/$trunk is up to date"; return 0; fi
  [[ -z $there ]] || git -C "$main" merge-base --is-ancestor "$there" "$here" ||
    die "origin/$trunk has diverged from the main checkout's $trunk (it has commits $trunk lacks): bring them in (${prd_cmd} dev-sync), then rerun"
  git_push_retry -C "$main" push --quiet origin "refs/heads/$trunk:refs/heads/$trunk" || die "couldn't push $trunk to origin: $push_err"
  echo "pushed $trunk to origin (${there:0:7}..${here:0:7})"
}

# backlog_commit SHA → true when SHA is a backlog commit: one parent, the
# Backlog-Tool: trailer, and only the backlog files changed.
backlog_commit() {
  local files
  (($(git -C "$main" rev-list --parents -n 1 "$1" | wc -w) == 2)) || return 1
  [[ -n $(git -C "$main" log -1 --format='%(trailers:key=Backlog-Tool,valueonly)' "$1" | tr -d '[:space:]') ]] || return 1
  files=$(git -C "$main" diff-tree --no-commit-id --name-only -r "$1")
  [[ -n $files && -z $(not_files "${backlog_files[@]}" <<< "$files") ]]
}

# held_elsewhere SHA → true when another ref (a branch, remote-tracking ref, tag
# or stash) or a detached worktree holds SHA: the amend rule's test
# (backlog/storage/amend.ts). Replaying such a commit would give it a new id.
held_elsewhere() {
  local sha others
  others=$(git -C "$main" for-each-ref --contains "$1" --format='%(refname)' | grep -vxF "refs/heads/$trunk" || true)
  [[ -z $others ]] || return 0
  while read -r sha; do
    git -C "$main" merge-base --is-ancestor "$1" "$sha" 2>/dev/null && return 0
  done < <(git -C "$main" worktree list --porcelain | awk '/^HEAD /{h=$2} /^detached$/{print h}')
  return 1
}

# dev_sync BRANCH → bring the main checkout's dev up to origin/dev: fast-forward
# when dev is behind; replay dev's own commits when every one is a backlog commit
# no other ref holds (unpushed, so nothing shared is rewritten); otherwise a merge
# commit (chore(dev): merge origin/dev after BRANCH). It never stops on the inbox:
# a conflict only in plans/inbox.md is resolved by the inbox merge, and uncommitted
# inbox lines stay uncommitted on top of the update. It refuses a checkout off dev
# or mid-merge, rebase or cherry-pick, a conflict in any other file, and any
# uncommitted change to another file the update touches (git read-tree -m -u),
# before changing anything, and moves dev under the backlog lock.
# DEV_SYNC_THERE=SHA: the caller just fetched and pushed SHA to origin/dev (an inbox
# push): it stands for origin/dev, with no second fetch (RISA-3996).
dev_sync() {
  local gd f there=${DEV_SYNC_THERE:-}
  unset DEV_SYNC_THERE
  [[ $(git -C "$main" branch --show-current) == "$trunk" ]] || die "dev-sync: the main checkout ($main) isn't on $trunk"
  gd=$(git -C "$main" rev-parse --absolute-git-dir)
  for f in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do
    [[ ! -e $gd/$f ]] || die "dev-sync: the main checkout is in the middle of a merge, rebase or cherry-pick ($f)"
  done
  [[ -n $there ]] || fetch_trunk || die "dev-sync: couldn't fetch origin/$trunk"
  with_backlog_lock _dev_sync "${1:-a GitHub merge}" "$there"
}

# _dev_sync WHY [THERE] → dev_sync's move under the lock; THERE stands for origin/dev.
_dev_sync() {
  local here there=${2:-} c tree new replay=1 own=()
  here=$(git -C "$main" rev-parse "refs/heads/$trunk")
  [[ -n $there ]] || there=$(git -C "$main" rev-parse "refs/remotes/origin/$trunk")
  if git -C "$main" merge-base --is-ancestor "$there" "$here"; then
    echo "dev-sync: $trunk already has origin/$trunk"; return 0
  fi
  if git -C "$main" merge-base --is-ancestor "$here" "$there"; then
    _move_trunk "$here" "$there" "fast-forward to origin/$trunk"
    echo "dev-sync: fast-forwarded $trunk to ${there:0:7}"; return 0
  fi
  while read -r c; do own+=("$c"); done < <(git -C "$main" rev-list --reverse "$there..$here")
  for c in "${own[@]}"; do
    if ! backlog_commit "$c" || held_elsewhere "$c"; then replay=0; break; fi
  done
  if ((replay)); then
    new=$there
    for c in "${own[@]}"; do
      tree=$(_merge_trees "$c^" "$new" "$c") ||
        die "dev-sync: backlog commit ${c:0:7} doesn't apply onto origin/$trunk: rebase it by hand (git -C $main rebase origin/$trunk)"
      new=$(git -C "$main" log -1 --format=%B "$c" |
        GIT_AUTHOR_NAME=$(git -C "$main" log -1 --format=%an "$c") \
        GIT_AUTHOR_EMAIL=$(git -C "$main" log -1 --format=%ae "$c") \
        GIT_AUTHOR_DATE=$(git -C "$main" log -1 --format=%aD "$c") \
        git -C "$main" commit-tree "$tree" -p "$new" -F -) || die "dev-sync: couldn't replay ${c:0:7}"
    done
    _move_trunk "$here" "$new" "rebase ${#own[@]} backlog commit(s) onto origin/$trunk"
    echo "dev-sync: rebased ${#own[@]} backlog commit(s) onto origin/$trunk (${there:0:7}); $trunk is ${new:0:7}"
    return 0
  fi
  tree=$(_merge_trees "" "$here" "$there") ||
    die "dev-sync: $trunk's own commits conflict with origin/$trunk: merge by hand (git -C $main merge origin/$trunk)"
  new=$(git -C "$main" commit-tree "$tree" -p "$here" -p "$there" -m "chore(dev): merge origin/$trunk after $1") ||
    die "dev-sync: couldn't write the merge commit"
  _move_trunk "$here" "$new" "merge origin/$trunk after $1"
  echo "dev-sync: merged origin/$trunk into $trunk (${#own[@]} local commit(s) kept) as ${new:0:7}"
}

# _inbox_merge BASE OURS THEIRS OUT → the inbox merge of three files, into OUT.
_inbox_merge() {
  node "$loops_lib_dir/../backlog/inbox/inbox-merge.ts" "$1" "$2" "$3" > "$4"
}

# _merge_trees BASE OURS THEIRS → the merged tree (BASE empty: git's own). A
# conflict only in the inbox is resolved by the inbox merge; any other fails.
_merge_trees() {
  local out rc=0 tree tmp blob from
  out=$(git -C "$main" merge-tree --write-tree --name-only --no-messages ${1:+"--merge-base=$1"} "$2" "$3") || rc=$?
  tree=${out%%$'\n'*}
  if ((rc == 0)); then echo "$tree"; return 0; fi
  ((rc == 1)) && [[ ${out#*$'\n'} == "$inbox_path" ]] || return 1
  from=${1:-$(git -C "$main" merge-base "$2" "$3")} || return 1
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/risa-inbox-merge.XXXXXX")
  if git -C "$main" cat-file blob "$from:$inbox_path" > "$tmp/base" 2>/dev/null &&
    git -C "$main" cat-file blob "$2:$inbox_path" > "$tmp/ours" 2>/dev/null &&
    git -C "$main" cat-file blob "$3:$inbox_path" > "$tmp/theirs" 2>/dev/null &&
    _inbox_merge "$tmp/base" "$tmp/ours" "$tmp/theirs" "$tmp/merged" &&
    blob=$(git -C "$main" hash-object -w --stdin < "$tmp/merged") &&
    GIT_INDEX_FILE=$tmp/index git -C "$main" read-tree "$tree" &&
    GIT_INDEX_FILE=$tmp/index git -C "$main" update-index --add --cacheinfo "100644,$blob,$inbox_path" &&
    GIT_INDEX_FILE=$tmp/index git -C "$main" write-tree; then
    rm -rf "$tmp"; return 0
  fi
  rm -rf "$tmp"; return 1
}

# _inbox_dirty BLOB → true when the main checkout's inbox, on disk or staged,
# differs from BLOB.
_inbox_dirty() {
  [[ $(git -C "$main" hash-object --path="$inbox_path" -- "$main/$inbox_path") != "$1" ||
    $(git -C "$main" rev-parse --verify --quiet ":$inbox_path" || true) != "$1" ]]
}

# _move_trunk OLD NEW WHY → update the main checkout's files, then dev, from OLD
# to NEW; read-tree refuses when an uncommitted change would be overwritten. When
# the update changes an inbox with uncommitted edits, read-tree moves everything
# else (so a refusal leaves the user's file untouched), then the working copy
# becomes the merge of OLD's copy, itself and NEW's copy, still uncommitted.
_move_trunk() {
  local old=$1 new=$2 why=$3 a b tmp="" target=$2 work=$main/$inbox_path gd
  git -C "$main" update-index -q --refresh >/dev/null 2>&1 || true
  a=$(git -C "$main" rev-parse --verify --quiet "$old:$inbox_path" || true)
  b=$(git -C "$main" rev-parse --verify --quiet "$new:$inbox_path" || true)
  if [[ -n $a && -n $b && $a != "$b" && -f $work ]] && _inbox_dirty "$a"; then
    tmp=$(mktemp -d "${TMPDIR:-/tmp}/risa-move-trunk.XXXXXX")
    git -C "$main" cat-file blob "$a" > "$tmp/base" &&
      cp "$work" "$tmp/ours" &&
      git -C "$main" cat-file blob "$b" > "$tmp/theirs" &&
      _inbox_merge "$tmp/base" "$tmp/ours" "$tmp/theirs" "$tmp/merged" &&
      GIT_INDEX_FILE=$tmp/index git -C "$main" read-tree "$new" &&
      GIT_INDEX_FILE=$tmp/index git -C "$main" update-index --cacheinfo "100644,$a,$inbox_path" &&
      target=$(GIT_INDEX_FILE=$tmp/index git -C "$main" write-tree) ||
      { rm -rf "$tmp"; die "dev-sync: couldn't merge the inbox; nothing changed"; }
  fi
  if ! git -C "$main" read-tree -m -u "$old" "$target"; then
    [[ -z $tmp ]] || rm -rf "$tmp"
    die "dev-sync: uncommitted changes in $main touch files the update changes: commit or stash them, then: ${prd_cmd} dev-sync"
  fi
  if [[ -n $tmp ]]; then
    gd=$(git -C "$main" rev-parse --absolute-git-dir)
    git -C "$main" update-index --cacheinfo "100644,$b,$inbox_path"
    cp -p "$work" "$gd/$project_name-inbox-merged"
    cat "$tmp/merged" > "$gd/$project_name-inbox-merged"
    mv "$gd/$project_name-inbox-merged" "$work"
    rm -rf "$tmp"
    echo "dev-sync: kept your uncommitted lines in $inbox_path"
  fi
  git -C "$main" update-ref -m "dev-sync: $why" "refs/heads/$trunk" "$new" "$old" ||
    die "dev-sync: $trunk moved meanwhile; rerun ${prd_cmd} dev-sync"
  relink_types "$main" "$old"
}

# relink_types DIR BEFORE → after a landing, sync or dev-sync moved the checkout at
# DIR from commit BEFORE: relinks .risa-types when the move changed the project's
# risaVersion (types-link.ts moved, RISA-1981), in a project that uses the link (one
# there, or its .gitignore line; else node never starts). One line or none, never a
# failure: one that can't relink names the hand command.
relink_types() {
  [[ -n ${2:-} && $(git -C "$1" rev-parse HEAD 2>/dev/null) != "$2" ]] || return 0
  [[ -L $1/.risa-types ]] || grep -qsE '^[[:space:]]*/?\.risa-types/?[[:space:]]*$' "$1/.gitignore" || return 0
  node "$loops_lib_dir/config/types-link.ts" moved "$1" "$2" || true
}
