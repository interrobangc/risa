#!/usr/bin/env bash
# The batch's leader (RISA-1118): the landings queued together in its window
# (land-batch.mjs), taken at once when no batch is ahead (no timed wait, RISA-1340),
# merged into one candidate on the trunk and judged by one CI run. A batch of one falls
# back without a gate, and its landing goes on alone through its own.
#
#   land-batch.sh lead <stamp>
#
# In order: take the window's members (land-batch.mjs take: a dead land or a moved tip
# falls back), push the local trunk as land does (land_push_trunk: a refusal falls back
# for all, `the trunk moved`), build the candidate on the trunk tip (land-candidate.mjs
# build: a conflicting member is set aside), and with two or more merged run
# `ci gate batch/<stamp> --tier <the members' highest> --base <trunk tip>`. On exit 0:
# record the candidate's sha in the batch's file (`pushing`), push it to origin's trunk
# fast-forward only (refused: when origin's new commits change only the backlog files
# and CI's lists, the candidate's merges are replayed onto them, as dev-sync replays,
# and pushed once more; anything else, or a second refusal, falls back), write `land`
# for each merged member (a set-aside one falls back naming the one it conflicts with),
# bring the main checkout's trunk up (dev-sync; a failure is said in the outcome), file
# the candidate's flakes (`ci file`, after the sync), and for each merged member wait
# (RISA_BATCH_MERGED_WAIT seconds, 60) for its PR to read merged before deleting its
# remote branch (still open: the branch stays and the outcome says so). Any other gate
# exit falls back for every member with the verdict's kind. The local batch/<stamp>
# ref goes at the end.
#
# Crash safety: the EXIT trap, and a takeover (a member running lead after the leader
# died: the batch's file is already there), read origin's trunk after a fetch first.
# The recorded sha, or a member's tip, there is `land` for those members (land-batch.mjs
# landed), never a rebuild; only otherwise the trap falls back and a takeover starts
# the batch over.
#
# Test seams: RISA_CI_BIN (the ci command, a Node script), RISA_BATCH_KILL_AT=after-push
# (SIGKILL just after the push, as a crash would), RISA_BATCH_MERGED_POLL (seconds, 5).
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
use_node || true

[[ ${1:-} == lead && -n ${2:-} ]] || die "usage: land-batch.sh lead <stamp>"
stamp=$2
ref=refs/heads/batch/$stamp
batch_bin=$loops_lib_dir/land-batch.mjs
candidate_bin=$loops_lib_dir/land-candidate.mjs
ci_bin=${RISA_CI_BIN:-$(cd "$loops_lib_dir/.." && pwd)/ci/ci.mjs}
taken="" settled=""
state="" base="" sha="" tier="" run="" kind="" ranTier="" flakes="" members=()

batch() { node "$batch_bin" "$@"; }
# settle HOW… → the batch's outcome (land-batch.mjs settle), said on the output.
settle() {
  batch settle "$stamp" "$@" | sed "s/^member=/batch $stamp: /"
  settled=1
}
# read_lead → the batch's file into state, base, sha, tier, run, kind, flakes and
# members (one "<branch> <tip> <pr>" per merged member).
read_lead() {
  local k v
  members=()
  while IFS='=' read -r k v; do
    case $k in
      state) state=$v ;; base) base=$v ;; sha) sha=$v ;; tier) tier=$v ;;
      run) run=$v ;; kind) kind=$v ;; flakes) flakes=$v ;; member) members+=("$v") ;;
    esac
  done < <(batch lead "$stamp")
}
# on_origin → true when origin's trunk, fetched, holds the batch (land-batch.mjs
# landed writes `land` for the members it holds).
on_origin() {
  git -C "$main" fetch --quiet origin "$trunk" 2>/dev/null &&
    batch landed "$stamp" "refs/remotes/origin/$trunk" > /dev/null
}
on_exit() {
  local rc=$?
  if [[ -n $taken && -z $settled ]]; then
    if on_origin; then
      echo "batch $stamp: its candidate is on origin/$trunk, so its members land"
    else
      batch settle "$stamp" fallback "the batch's leader stopped (exit $rc)" > /dev/null 2>&1 || true
    fi
  fi
  git -C "$main" update-ref -d "$ref" 2>/dev/null || true
  exit "$rc"
}
trap on_exit EXIT

# replay_onto THERE → the candidate's merges (base..sha, first parent) rebuilt on
# THERE, each with its member's tip as second parent; prints the new sha.
replay_onto() {
  local new=$1 m tree
  while read -r m; do
    tree=$(_merge_trees "$m^1" "$new" "$m") || return 1
    new=$(git -C "$main" log -1 --format=%B "$m" |
      GIT_AUTHOR_NAME=$(git -C "$main" log -1 --format=%an "$m") \
      GIT_AUTHOR_EMAIL=$(git -C "$main" log -1 --format=%ae "$m") \
      GIT_AUTHOR_DATE=$(git -C "$main" log -1 --format=%aD "$m") \
      git -C "$main" commit-tree "$tree" -p "$new" -p "$m^2" -F -) || return 1
  done < <(git -C "$main" rev-list --reverse --first-parent "$base..$sha")
  echo "$new"
}
# push_candidate → the candidate on origin's trunk, fast-forward only; once refused,
# origin's new commits replayed under it when they are backlog and CI-list commits.
push_candidate() {
  local there moved c new
  git -C "$main" push --quiet origin "$ref:refs/heads/$trunk" 2>/dev/null && return 0
  git -C "$main" fetch --quiet origin "$trunk" || { echo "couldn't fetch origin/$trunk"; return 1; }
  there=$(git -C "$main" rev-parse "refs/remotes/origin/$trunk")
  git -C "$main" merge-base --is-ancestor "$base" "$there" || { echo "origin/$trunk was rewritten"; return 1; }
  for c in $(git -C "$main" rev-list "$base..$there"); do
    (($(git -C "$main" rev-list --parents -n 1 "$c" | wc -w) == 2)) ||
      { echo "origin/$trunk took a merge (${c:0:7}) during the batch's CI"; return 1; }
  done
  moved=$(git -C "$main" diff --name-only "$base" "$there" | not_files "${backlog_files[@]}" ${ci_lists[@]+"${ci_lists[@]}"})
  [[ -z $moved ]] || { echo "origin/$trunk brought ${moved%%$'\n'*} during the batch's CI"; return 1; }
  new=$(replay_onto "$there") || { echo "the candidate doesn't replay onto origin/$trunk"; return 1; }
  git -C "$main" update-ref "$ref" "$new"
  batch note "$stamp" sha="$new"
  echo "batch $stamp: origin/$trunk took backlog commits during CI: the candidate is replayed onto them as ${new:0:7}" >&2
  sha=$new
  git -C "$main" push --quiet origin "$ref:refs/heads/$trunk" 2>/dev/null || { echo "origin/$trunk moved again"; return 1; }
}
# pr_merged PR → true once the PR reads merged, waiting up to RISA_BATCH_MERGED_WAIT.
pr_merged() {
  local repo s waited=0 wait=${RISA_BATCH_MERGED_WAIT:-60} poll=${RISA_BATCH_MERGED_POLL:-5}
  repo=$(gh_repo) || return 1
  while :; do
    s=$(host_cli gh pr view "$1" -R "$repo" --json state -q .state 2>/dev/null || true)
    [[ $s != MERGED ]] || return 0
    awk -v w="$waited" -v t="$wait" 'BEGIN { exit !(w < t) }' || return 1
    sleep "$poll"
    waited=$(awk -v w="$waited" -v p="$poll" 'BEGIN { print w + p }')
  done
}
# after_land → the steps after the trunk moved: dev-sync, the flakes, the branches.
after_land() {
  local m b tip pr out
  read_lead
  if out=$( (dev_sync "batch $stamp") 2>&1); then
    echo "$out"
  else
    echo "$out" >&2
    batch amend "$stamp" sync="dev-sync stopped: ${out##*$'\n'}"
  fi
  if [[ $flakes == 1 ]]; then
    (cd "$main" && node "$ci_bin" file "batch/$stamp" --base "$base" --run "$run") ||
      batch amend "$stamp" flakes="not all filed: retry with ${prd_cmd} ci file batch/$stamp --base $base --run $run"
  fi
  for m in ${members[@]+"${members[@]}"}; do
    read -r b tip pr <<< "$m"
    if [[ -n $pr ]] && pr_merged "$pr"; then
      git -C "$main" push --quiet origin --delete "$b" 2>/dev/null || batch amend "$stamp" "$b" note="its remote branch couldn't be deleted"
    else
      echo "batch $stamp: PR #${pr:-?} of $b doesn't read merged yet: its remote branch stays"
      batch amend "$stamp" "$b" note="PR #${pr:-?} didn't read merged in time: its remote branch stays"
    fi
  done
}

# A takeover: a leader that recorded its push may have landed the batch.
if read_lead 2> /dev/null && [[ $state == pushing && -n $sha ]]; then
  taken=1
  if on_origin; then
    settled=1
    echo "batch $stamp: a leader before this one pushed it (${sha:0:7} is on origin/$trunk): its members land"
    after_land
    exit 0
  fi
  echo "batch $stamp: its candidate isn't on origin/$trunk: starting it over"
  taken=""
fi

out=$(batch take "$stamp") || { rc=$?; echo "$out"; exit "$rc"; }
taken=1
n=$(sed -n 's/^members=//p' <<< "$out")
sed -n "s/^dropped=/batch $stamp: falls back: /p" <<< "$out"
if ((n < 2)); then settle fallback "a batch of one"; exit 0; fi

if ! (land_push_trunk); then settle fallback "the trunk moved"; exit 0; fi
base=$(git -C "$main" rev-parse "refs/heads/$trunk")
batch note "$stamp" base="$base"
built=$(mktemp "${TMPDIR:-/tmp}/risa-batch-built.XXXXXX")
if ! node "$candidate_bin" build "$stamp" base="$base" repo="$main" < <(batch members "$stamp") > "$built"; then
  rm -f "$built"
  settle fallback "the candidate couldn't be built"
  exit 0
fi
out=$(batch built "$stamp" < "$built")
rm -f "$built"
read_lead
merged=$(sed -n 's/^merged=//p' <<< "$out")
if ((merged < 2)); then settle fallback "a batch of one"; exit 0; fi
echo "batch $stamp: ${merged} landings in one candidate (${sha:0:7}) at $tier"

batch note "$stamp" state=gating
gate_out=$(mktemp "${TMPDIR:-/tmp}/risa-batch-gate.XXXXXX")
code=0
(cd "$main" && node "$ci_bin" gate "batch/$stamp" --tier "$tier" --base "$base" --out "$gate_out") || code=$?
land_ok=""
while IFS='=' read -r k v; do
  case $k in
    land) land_ok=$v ;; kind) kind=$v ;; ranTier) ranTier=$v ;; run) run=$v ;; flakes) flakes=$v ;;
  esac
done < "$gate_out"
rm -f "$gate_out"
batch note "$stamp" run="$run" kind="$kind" ranTier="${ranTier:-}" flakes="$flakes"
if ((code != 0)) || [[ $land_ok != 1 ]]; then
  settle gate "$((code == 0 ? 5 : code))"
  exit 0
fi

batch note "$stamp" state=pushing sha="$sha"
if ! why=$(push_candidate); then settle fallback "${why:-the push of the candidate was refused}"; exit 0; fi
[[ ${RISA_BATCH_KILL_AT:-} != after-push ]] || kill -KILL $$
settle land
read_lead
echo "batch $stamp: landed ${sha:0:7} on $trunk at $tier (run $run)"
after_land
