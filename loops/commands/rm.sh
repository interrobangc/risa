#!/usr/bin/env bash
# Tear down a worktree made by commands/new.sh: take down its stack and data (the stack
# hook's stackDown), drop its test databases (the testDb hook's drop: its own
# and its integration workers' copies), remove the worktree, its session record
# (.loops/.sessions/) and release its slot. Then delete its branch if it's
# fully merged into its parent (slice/<topic>/<n> → prd/<topic>; prd/* and
# plan/* and hotfix/* → the trunk); an unmerged branch is kept (a store topic's
# detached plan-<topic> checkout has none to delete). A merged branch's
# leftover branch on origin (a PR's head) is deleted too, when origin's tip is
# in the parent as well; an unmerged one stays. Refuses uncommitted changes, and a
# PRD worktree whose slices still have worktrees, unless --force. Just before the
# worktree goes (or when it is already gone) its dev server is stopped from serve's
# record (RISA-3335: serve_stack's --stop; with no worktree, the record's pids), then
# any TCP listener whose cwd is in the worktree (lsof, once; skipped without it). Once it is
# gone, one Node (commands/rm-steps.ts, RISA-4430) releases its service copies
# (config/service-release.ts: units removed, ports freed, a line each; never fails), stops its
# waits (job watch --stop-for its prd-/plan- session, --stop-from a slice's
# worktree; never fails), and for a topic closed with only blocked items left drops this machine's
# running fleet claim on it (fleet/claim-release.ts; never fails).
#
# A PRD worktree whose branch is merged into the trunk (or landed there, with only
# docs past its last landing: landing/landed.ts), whose plan's _Status_ has no slice
# left to run and whose items are all landed marks its topic done in the PRD
# registry (backlog prd set <topic> flags=…,done), except a standing
# topic; a plan with no slice table counts once a landing of the branch brought
# code (landing/landed.ts planLeft, as the dispatcher's landedTopics reads it, RISA-1205);
# with the old prose table, or when _Status_ can't be read, it marks nothing and
# says so. With no slice left, the topic's in-progress items are landed first (backlog
# prd sweep, the close-out: RISA-1293). A topic it won't mark done because work is left
# (a slice still to run, an inbox or triaged item: RISA-1248) refuses, removing nothing, unless --force (which
# removes it without marking it done) or --replan; a standing topic never does. With no slice
# left and only blocked or triaged items left (RISA-1268, RISA-2504), it removes it without --force,
# marking nothing done (`Not marking <topic> done: <ids> blocked`, `… <ids> triaged`, or both as
# `<ids> blocked; <ids> triaged`: RISA-3930): the row parks until the item unblocks or is rehomed,
# its branch kept so the dispatcher's landed guard still reads its landing (RISA-4141).
# A held topic with nothing of its own (RISA-2227: its row flagged hold, its branch no commit
# past the trunk, its worktree clean, no live prd-/plan- session) is removed without --force
# all the same, never marked done and its hold kept: its worktree alone made it read running.
# Run by its own session from inside the worktree (which rm then ends), a topic it won't
# mark done (work left, --force too, or a code tail) refuses, removing nothing, and a
# row it fails to mark exits non-zero with the session left up (RISA-2505). A row it fails
# to mark keeps the branch, from anywhere (RISA-4435): the dispatcher's landed guard reads its
# landing there, so the finished topic is never started again on a fresh branch.
# A registry or item list it can't read is work left too (RISA-1976): it refuses, removing
# nothing, unless --force, never deleting a finished topic's branch with its row unmarked.
# Not marking done for another reason (a code tail, no slice table) removes it as before. Such a docs tail is landed in the trunk (a local merge), or
# dropped with the branch when it changes only the topic's own plan.
# A standing topic's PRD worktree (a fixes wave) clears its row's hot files
# instead (backlog prd set <topic> hot=—), merged or not; its flags stay.
# --no-registry does neither: the dispatcher's undo of a start it couldn't
# finish (a fresh prd/ branch from the trunk counts as merged) leaves the row alone.
# A prd/ or plan/ worktree's cost ledger (cost/cost.ts) is put on the hub before anything
# goes; while the hub is down rm refuses, removing nothing (no hub configured at all,
# the git-only mode, removes it, saying the ledger was not recorded).
#
# --replan (a prd/ worktree; rotate.sh's replan close, RISA-998): the topic goes
# back to its planner, so its Markdown tail past the last landing (plan-only or
# docs) is landed in the trunk with the same local merge a finished topic's docs tail
# gets, though the topic isn't marked done: the branch is then merged and
# deleted by the rule above (origin's too, when its tip is in the trunk). The merge
# comes first, before any teardown: one that fails exits non-zero naming the
# branch and git's reason, with the worktree and session record kept. A code
# tail, a branch that never landed, a tail that won't merge cleanly or a main
# checkout off the trunk refuses before anything is removed. The done check and its
# done-path tail handling are unchanged: a topic it marks done is done.
#
# With no worktree (RISA-1205: an earlier rm kept the branch for its code tail, and
# land landed that code with the worktree gone, RISA-1200), `rm <topic>` reads the
# topic's prd/ branch from the main checkout instead: when the done check above
# passes (the plan read from the branch's own copy), it lands the branch's docs
# tail into the trunk with the same local merge, marks the row done and deletes the
# merged branch, with no worktree, stack, database or slot to remove. Anything
# short of done (a code tail, a slice left, a branch that never landed, an item
# not landed, --replan or --no-registry) refuses, naming what to run, and
# changes nothing.
#
# With inbox.planning (private-planning-3), the plan comes from the plan's home
# (`backlog plans show <topic> plan --ref <branch>`: the store's copy for a store topic),
# and a worktree whose pulled copy has unsaved edits (`plans status`) is refused before
# anything is removed, --force too: `plans save <topic>` first. A copy only reformatted
# (the same through Prettier as its pull or the store's copy: plan-copy.ts, RISA-1348) is saved.
# A merged slice's pulled copy is not looked at (RISA-2185): its plan is saved from the integration worktree.
#
# A cross-repo topic's PRD worktree (its plan's slices name sides by their Repo
# field: landing/cross.ts, RISA-820) takes its sides with it: for each side with a marker
# (one never started has none and is skipped), it refuses before anything in
# either repo is removed while the side's topic branch isn't merged into the
# side's trunk, unless --force; then, from the side's main checkout with this
# file's own path and the side's config (so its trunk, prefixes and hooks are
# found; RISA_CROSS_HOME names the home's worktree, as commands/new.sh's side run has), it
# removes each of the side's slice worktrees (<home>-<topic>-<n>), then its topic
# worktree (--no-registry: the side's registry is never touched; one already gone,
# by the side's own tidy, is skipped), then drops the marker. Then the home's
# teardown as above. A topic with no Repo field is removed as before.
#
# Several names (RISA-4360) are removed one after another, each by its own run with the
# same flags, past any one's refusal: non-zero when any was refused.
#
#   loops/commands/rm.sh <name>… [--force] [--keep-branch] [--no-registry] [--replan]
set -euo pipefail
names=() opts=()
for a in "$@"; do if [[ $a == -* ]]; then opts+=("$a"); else names+=("$a"); fi; done
if ((${#names[@]} > 1)); then
  rc=0
  for n in "${names[@]}"; do bash "${BASH_SOURCE[0]}" "$n" ${opts[@]+"${opts[@]}"} || rc=1; done
  exit "$rc"
fi
# shellcheck source=stack-lib.sh
source "$(dirname "$0")/stack-lib.sh"

name=${1:?name}; shift
force="" keep="" registry=1 replan=""
for a in "$@"; do
  case $a in
    --force) force=1 ;;
    --replan) replan=1 ;;
    --keep-branch) keep=1 ;;
    --no-registry) registry="" ;;
    *) echo "unknown option $a" >&2; exit 1 ;;
  esac
done
dir=$loops/$name
# The worktree's service copies (config/service-release.ts, the services-3 PRD): their units
# removed and ports freed just before the worktree goes, or with it already gone. It
# prints a line per copy and never fails, and a failure here never stops the removal.
release_services() {
  node "$(dirname "$0")/../config/service-release.ts" "$main" "$dir" || echo "rm: couldn't release $name's service copies" >&2
}
# What a removal cut off just after the folder went can leave (RISA-4610): its service copies, its
# slot and its recorded dev server.
release_left() {
  release_services
  release_slot "$name"
  serve_stop_recorded "$name" || true
}
gone=""
if [[ -d $dir ]]; then
  # A removal cut off part way may have deleted the worktree's own .git link (RISA-4610): git puts it
  # back for a worktree it still lists. Without it git would read the main checkout from here.
  if [[ ! -e $dir/.git ]]; then
    listed=$(git -C "$main" worktree list --porcelain)
    if grep -qxF "worktree $(cd "$dir" && pwd -P)" <<<"$listed"; then
      git -C "$main" worktree repair >/dev/null 2>&1 || true
      [[ -e $dir/.git ]] || die "rm: $name's worktree has lost its .git link and git couldn't repair it; nothing was removed"
    fi
  fi
  branch=$(git -C "$dir" branch --show-current)
elif git -C "$main" rev-parse --verify --quiet "refs/heads/$prd_prefix$name" >/dev/null; then
  gone=1 branch=$prd_prefix$name
  [[ -z $replan ]] || die "rm --replan: $name has no worktree at $dir (run \`$(tool_command prd) start $name\` first)"
  [[ -n $registry ]] || { release_left; die "rm: $name has no worktree at $dir, and with --no-registry there is nothing else to do"; }
else
  release_left
  echo "no worktree at $dir" >&2; exit 1
fi
# A store topic's planner checkout, detached at the trunk (commands/new.sh plan, RISA-1280): no
# branch to land or delete, but its topic's plan copy, session record and cost ledger
# are a plan/ worktree's.
detached_plan=""
[[ -n $gone || -n $branch || $name != plan-* ]] || detached_plan=${name#plan-}
# Its session record (.loops/.sessions/<record>.json), if it has one.
case $branch in
  "$prd_prefix"*) record=prd-${branch#"$prd_prefix"} ;;
  "$plan_prefix"*) record=plan-${branch#"$plan_prefix"} ;;
  "$hotfix_prefix"*) record=hotfix-${branch#"$hotfix_prefix"} ;;
  *) record="" ;;
esac
[[ -z $detached_plan ]] || record=plan-$detached_plan
# An earlier removal of it cut off part way (RISA-4610: its record still marked removing, below):
# the tracked files git had deleted are put back from the index, so every step reads a whole
# worktree and git's own check still guards the removal. Only when deletions are all that differs:
# an edit or a new file is somebody's work, and refuses as ever.
if [[ -z $gone && -z $force && -n $record && -f $loops/.sessions/$record.json ]]; then
  changes=$(git -C "$dir" status --porcelain --untracked-files=normal)
  if [[ -n $changes ]] && ! grep -qv '^ D ' <<<"$changes" &&
    [[ -n $(RISA_SESSIONS_DIR=$loops/.sessions node "$(dirname "$0")/../sessions/sessions.ts" get "$record" removing) ]]; then
    git -C "$dir" ls-files -z --deleted | git -C "$dir" checkout-index -z --stdin
    echo "rm: an earlier removal of $name was cut off; finishing it ($(wc -l <<<"$changes" | tr -d ' ') file(s) it had deleted put back first)"
  fi
fi
# With inbox.planning (the plan's home, backlog/plan-home.ts), the worktree's topic and
# its pulled copy's state (`plans status`: saved, unsaved: <kinds>, or in the repo).
planning="" plan_topic="" plan_status=""
[[ $(config_get inbox.planning 2>/dev/null || true) != true ]] || planning=1
case $branch in
  "$prd_prefix"*) plan_topic=${branch#"$prd_prefix"} ;;
  "$plan_prefix"*) plan_topic=${branch#"$plan_prefix"} ;;
  "$slice_prefix"*) plan_topic=${branch#"$slice_prefix"} plan_topic=${plan_topic%/*} ;;
esac
[[ -z $detached_plan ]] || plan_topic=$detached_plan
# Whether a slice is merged into its parent: its pulled plan copy isn't its own (the
# orchestrator saves the plan from the integration worktree, RISA-2185), so it isn't read
# and goes with the worktree; the run log's slice-end (below) reads it too.
slice_merged=false
if [[ $branch == "$slice_prefix"* ]] && git -C "$main" merge-base --is-ancestor "$branch" "$(parent_of "$branch")" 2>/dev/null; then
  slice_merged=true
fi
if [[ -n $planning && -z $gone && -n $plan_topic && $slice_merged == false ]]; then
  plan_status=$(cd "$main" && backlog_run plans status "$plan_topic" --dir "$dir" 2>/dev/null) || true
fi
# The topic's plan: the worktree's, or with it gone the branch's own copy. With
# inbox.planning, `plans show` at the branch: the store's copy for a store topic (a
# worktree's saved pull is the same), the branch's for a repo topic.
plan_of() {
  if [[ -n $planning && (-n $gone || $plan_status == saved) ]]; then
    (cd "$main" && backlog_run plans show "$1" plan --ref "$branch" 2>/dev/null)
  elif [[ -n $gone ]]; then git -C "$main" show "$branch:plans/$1-plan.md" 2>/dev/null; else cat "$dir/plans/$1-plan.md" 2>/dev/null; fi
}
if [[ -n $replan ]]; then
  [[ $branch == "$prd_prefix"* ]] || die "rm --replan: $name is on ${branch:-no branch}, not a $prd_prefix branch"
  [[ -n $registry ]] || die "rm --replan: not with --no-registry (it reads the registry's done check)"
  [[ -z $keep ]] || die "rm --replan: not with --keep-branch (the merged branch goes)"
fi

if [[ -z $gone && -z $force && -n $(git -C "$dir" status --porcelain --untracked-files=normal) ]]; then
  echo "$dir has uncommitted changes (commit them, or pass --force)" >&2; exit 1
fi
# A store topic's pulled copy with edits not saved to the store: no flag drops them, --force neither.
# A copy whose pull is behind the store's copy can't be saved over it: status's second
# line names the safe step (plans pull, RISA-1371).
if [[ $plan_status == unsaved:* ]]; then
  [[ $plan_status != *$'\n'* ]] ||
    die "rm: $name has unsaved plan edits (${plan_status%%$'\n'*}): ${plan_status#*$'\n'}"
  die "rm: $name has unsaved plan edits: $(tool_command backlog) plans save $plan_topic first"
fi
if [[ -z $force && $branch == "$prd_prefix"* ]]; then
  for d in "$loops"/*/; do
    [[ $(git -C "$d" branch --show-current 2>/dev/null) == "$slice_prefix${branch#"$prd_prefix"}/"* ]] && {
      echo "slice worktree $(basename "$d") still exists (remove it first, or pass --force)" >&2; exit 1; }
  done
fi

# Run from inside the worktree it removes, the caller's shell would be left in
# a deleted directory, where the harness runs no more commands (B-812). Its own
# orchestrator or planner (the live session record this worktree's name gives,
# held by the calling shell's claude) is on its last step: rm ends that session
# itself once it's done, as prd end would. Any other caller is refused,
# with the line to run from the main checkout instead (and prd end with
# it for a prd/ or plan/ worktree's caller under a claude with no record).
end_self=""
here=$(pwd -P 2>/dev/null || true) real_dir=""
[[ -n $gone ]] || real_dir=$(cd "$dir" && pwd -P)
if [[ -n $real_dir ]] && [[ $here == "$real_dir" || $here == "$real_dir"/* ]]; then
  caller=$(node "$(dirname "$0")/../sessions/sessions.ts" caller 2>/dev/null) || caller=""
  IFS=$'\t' read -r caller_name _ caller_pid _ <<<"$caller" || true
  if [[ -n $record && $record != hotfix-* && ${caller_name:-} == "$record" ]]; then
    end_self=$caller_pid
  else
    line="cd $main && $(tool_command prd) rm $name${force:+ --force}${keep:+ --keep-branch}"
    [[ -n $registry ]] || line+=" --no-registry"
    if [[ -z $caller && ($record == prd-* || $record == plan-*) ]] && node "$(dirname "$0")/../sessions/sessions.ts" ancestor >/dev/null 2>&1; then
      line+=" && $(tool_command prd) end"
    fi
    die "rm: this shell is inside $name, which rm would delete under it; run instead: $line"
  fi
fi

# A cross-repo topic's sides (landing/cross.ts, RISA-820): each side with a marker, its
# names and trunk, read now, and an unmerged side refuses while nothing is removed.
sides=()
cross=$loops_lib_dir/landing/cross.ts
home_topic=${branch#"$prd_prefix"}
if [[ $branch == "$prd_prefix"* ]] && home_plan=$(plan_of "$home_topic"); then
  if ! side_list=$(node "$cross" repos <<<"$home_plan" 2>&1); then
    [[ -n $force ]] || die "rm: $side_list; nothing was removed (fix the plan's Repo field, or pass --force to remove $name without its sides)"
    echo "rm: $side_list; removing $name without its sides (--force)" >&2
    side_list=""
  fi
  while IFS= read -r side; do
    [[ -n $side ]] || continue
    if ! proj=$(node "$cross" project "$side" --who rm 2>&1); then
      [[ -n $force ]] || die "$proj; nothing was removed (or pass --force to leave $side's worktrees)"
      echo "$proj; $side's worktrees are left (--force)" >&2
      continue
    fi
    side_main=$(sed -n 's/^main=//p' <<<"$proj") side_config=$(sed -n 's/^config=//p' <<<"$proj")
    side_names=$(node "$cross" names "$project_name" "$home_topic" --main "$side_main") ||
      die "rm: couldn't read side $side's names ($side_main); nothing was removed"
    s_topic=$(sed -n 's/^topic=//p' <<<"$side_names") s_worktree=$(sed -n 's/^worktree=//p' <<<"$side_names")
    s_prd=$(sed -n 's/^prd=//p' <<<"$side_names") s_trunk=$(sed -n 's/^trunk=//p' <<<"$side_names")
    if ! node "$cross" marker --main "$side_main" --topic "$s_topic" >/dev/null 2>&1; then
      echo "Side $side: $s_topic was never started there (no marker); skipped"
      continue
    fi
    [[ -n $s_trunk ]] ||
      die "rm: couldn't read side $side's trunk ($side_config); nothing was removed"
    if [[ -z $force ]] && git -C "$side_main" rev-parse --verify --quiet "refs/heads/$s_prd" >/dev/null &&
      ! git -C "$side_main" merge-base --is-ancestor "$s_prd" "$s_trunk" 2>/dev/null; then
      die "rm: side $side's $s_prd isn't merged into its $s_trunk yet ($side_main): land it there first, or pass --force; nothing was removed"
    fi
    sides+=("$side"$'\t'"$side_main"$'\t'"$s_topic"$'\t'"$s_worktree"$'\t'"$side_config")
  done <<<"$side_list"
fi

# A prd/ or plan/ worktree's cost ledger goes to the hub (below), so the hub is checked
# now, before anything is removed: a down (or too old) hub refuses with its line. No hub
# configured at all (no hub.url, no RISA_HUB_URL: the git-only mode) isn't a down hub:
# rm goes on, the ledger not recorded.
case $branch in
  "$prd_prefix"*) cost_topic=${branch#"$prd_prefix"} ;;
  "$plan_prefix"*) cost_topic=${branch#"$plan_prefix"} ;;
  *) cost_topic="" ;;
esac
[[ -z $detached_plan ]] || cost_topic=$detached_plan
if [[ -z $gone && -n $cost_topic ]]; then
  hub_rc=0
  hub_out=$(node "$(dirname "$0")/../cost/cost.ts" hub-check 2>&1) || hub_rc=$?
  if [[ $hub_rc == 3 ]]; then
    echo "cost ledger: no hub configured, not recorded"
    cost_topic=""
  elif [[ $hub_rc != 0 ]]; then
    why=$(grep -m1 '^cost: ' <<<"$hub_out" || true)
    die "${why:-cost: the hub check failed, and nothing was removed (${hub_out:-exit $hub_rc})}"
  fi
fi
# Whether a finished PRD marks its topic done: decided now, while its plan (and
# this script's own checkout, maybe the worktree) is still here. A branch with
# commits past its last landing in the trunk (B-431: the orchestrator's 'landed'
# status after the final land) counts when they are docs only: a tail that
# changes only its own plan is dropped, other Markdown is landed below.
mark_done="" flags="" held_free="" hot_rows="" rows_read="" tail_kind="" tail_n=0 work_left="" undone="" parked=""
if [[ -n $registry && $branch == "$prd_prefix"* ]]; then
  topic=${branch#"$prd_prefix"}
  if git -C "$main" merge-base --is-ancestor "$branch" "$(parent_of "$branch")" 2>/dev/null; then
    tail_kind=merged
  else
    read -r tail_kind _ tail_n < <(node "$(dirname "$0")/../landing/landed.ts" tail "$main" "$branch" "$(parent_of "$branch")" "$topic" 2>/dev/null) || tail_kind=""
    case $tail_kind in
      empty | plan | docs) ;;
      code)
        undone="$branch has $tail_n commit(s) past its last landing in $(parent_of "$branch") that aren't Markdown only"
        echo "Not marking $topic done: $undone"
        ;;
      *) tail_kind="" ;; # never landed: nothing to say
    esac
  fi
  if [[ -z $tail_kind || $tail_kind == code ]]; then
    tail_kind=""
  elif left=$({ plan_of "$topic" || true; } | node "$(dirname "$0")/../landing/landed.ts" slices-left - "$main" "$branch" "$(parent_of "$branch")"); then
    # The registry first, so a standing topic (or one done already) says so and is never refused.
    if rows_read=1 && ! rows=$(cd "$main" && backlog_run prd list --json 2>&1); then
      rows_read=failed
      echo "Not marking $topic done: ${rows##*$'\n'}"
      work_left="the PRD registry couldn't be read (${rows##*$'\n'})"
    elif hot_rows=$rows && ! flags=$(node "$(dirname "$0")/../landing/landed.ts" done-flags "$topic" <<<"$rows"); then
      echo "Not marking $topic done: $flags"
    elif [[ -n $left ]]; then
      echo "Not marking $topic done: slices $left are still to run (plans/$topic-plan.md)"
      work_left="slices $left are still to run"
    else
      # The close-out (RISA-1293): no slice left, so the topic's in-progress items land first; inbox
      # and triaged ones are still work left. A sweep that fails leaves them in-progress, so left.
      swept_ok=""
      if ! swept=$(cd "$main" && backlog_run prd sweep "$topic" 2>&1); then
        echo "The close-out sweep of $topic failed: ${swept##*$'\n'}"
      else
        swept_ok=1
        swept=${swept##*$'\n'}
        [[ $swept != "swept: "* || $swept == "swept: none" ]] ||
          echo "Close-out: no slice of $topic is left, so its in-progress items landed: ${swept#swept: }"
      fi
      items_read=1
      item_json=$(cd "$main" && backlog_run list --all --prd "$topic" --json 2>/dev/null) || items_read=""
      [[ -n $items_read ]] || item_json=""
      if ! items=$(node "$(dirname "$0")/../landing/landed.ts" items-left <<<"$item_json" 2>/dev/null); then
        # Only blocked or triaged items left (RISA-1268, RISA-2504): the topic closes, its worktree freed,
        # but isn't marked done; triaged follow-ups keep their prd= for the backlog session to rehome.
        # A failed sweep leaves in-progress items, which work-left reads as the sweep's: still work left.
        if [[ -n $items && -n $swept_ok ]] && node "$(dirname "$0")/../landing/landed.ts" work-left <<<"$item_json" >/dev/null 2>&1; then
          # Named by status (RISA-3930): `<ids> blocked; <ids> triaged`; the old line if that fails.
          parked_phrase=$(node "$(dirname "$0")/../landing/landed.ts" parked <<<"$item_json" 2>/dev/null) || parked_phrase=""
          echo "Not marking $topic done: ${parked_phrase:-$items blocked}"
          parked=1
        else
          echo "Not marking $topic done: ${items:-its items (unreadable)} aren't landed yet"
          if [[ -n $items ]]; then
            work_left="$items aren't landed yet"
          elif [[ -z $items_read ]]; then
            work_left="its items couldn't be read" # RISA-1976: never closed unread
          fi
        fi
      else
        mark_done=$topic
      fi
    fi
  else
    echo "Not marking $topic done: plans/$topic-plan.md has no _Status_ slice table to read, and no landing of $branch brought code"
  fi
  # --replan: a topic not marked done lands its Markdown tail all the same (plan-only too: the
  # _Status_ after the landing is what the replanner reads on the trunk). Decided before anything
  # is removed, so a refusal leaves the worktree as it was.
  replan_tail=""
  if [[ -n $replan && -z $mark_done ]]; then
    read -r raw_tail _ raw_n < <(node "$(dirname "$0")/../landing/landed.ts" tail "$main" "$branch" "$(parent_of "$branch")" "$topic" 2>/dev/null) || raw_tail=""
    case $raw_tail in
      merged) ;;
      empty | plan | docs)
        replan_tail=$raw_tail tail_n=$raw_n
        [[ $(git -C "$main" symbolic-ref --quiet --short HEAD 2>/dev/null) == "$(parent_of "$branch")" ]] ||
          die "rm --replan: the main checkout isn't on $(parent_of "$branch") to land $branch's $raw_n commit(s) past its last landing; nothing was removed"
        git -C "$main" merge-tree --write-tree "$(parent_of "$branch")" "$branch" >/dev/null 2>&1 ||
          die "rm --replan: $branch's $raw_n commit(s) past its last landing don't merge cleanly into $(parent_of "$branch"); nothing was removed"
        ;;
      code) die "rm --replan: $branch has $raw_n commit(s) past its last landing in $(parent_of "$branch") that aren't Markdown only: land them first; nothing was removed" ;;
      *) die "rm --replan: $branch hasn't landed in $(parent_of "$branch"); nothing was removed" ;;
    esac
  fi
  # The tail is landed or dropped only for a topic it now marks done.
  [[ -n $mark_done && $tail_kind != merged ]] || tail_kind=""
  # With no worktree, marking done is all rm is for: short of it, nothing changes.
  [[ -z $gone || -n $mark_done ]] ||
    die "rm: $name has no worktree at $dir and isn't done (above), so nothing was changed: from the main checkout, run \`cd $main && $(tool_command prd) start $name\` to put it back, finish and land what's left there, then \`$(tool_command prd) rm $name\`"
  # A held topic with nothing of its own (RISA-2227): its worktree is all that makes it run,
  # so it goes without --force, its hold kept and nothing marked done.
  if [[ -n $work_left && -z $force && -z $replan && -z $gone && -n $hot_rows ]] &&
    node "$(dirname "$0")/../landing/landed.ts" held "$topic" <<<"$hot_rows" &&
    [[ $(git -C "$main" rev-list --count "$(parent_of "$branch")..$branch" 2>/dev/null) == 0 ]] &&
    [[ -z $(git -C "$dir" status --porcelain) ]] &&
    ! RISA_SESSIONS_DIR=$loops/.sessions node "$(dirname "$0")/../sessions/sessions.ts" live "prd-$topic" >/dev/null 2>&1 &&
    ! RISA_SESSIONS_DIR=$loops/.sessions node "$(dirname "$0")/../sessions/sessions.ts" live "plan-$topic" >/dev/null 2>&1; then
    work_left="" held_free=$topic
  fi
  # Work left (RISA-1248): a merged topic isn't a finished one, so nothing goes without --force.
  # From inside its own session --force is refused too (below), so that refusal names no
  # --force (RISA-2655).
  if [[ -n $work_left && -z $force && -z $replan ]]; then
    [[ -n $end_self ]] ||
      die "rm: $topic isn't done ($work_left), so nothing was removed: finish it, or remove it anyway with \`$(tool_command prd) rm $name --force\`"
    die "rm: $topic isn't done ($work_left), and this is its own session inside $name, so nothing was removed: finish or move what is left (its follow-ups to another topic, or \`$(tool_command backlog) move\`), then \`$(tool_command prd) rm $name\`"
  fi
  # From inside, its own session ends with the worktree (end_self, above), the lines rm
  # prints unread; a topic left undone (work left under --force, or a code tail) then reads
  # planned to the dispatcher, which starts it again on its kept branch (RISA-2505). So from
  # inside, a topic rm won't mark done refuses, --force too, removing nothing.
  undone=${work_left:-$undone}
  [[ -z $end_self || -z $undone || -n $replan ]] ||
    die "rm: $topic isn't done ($undone), and this is its own session inside $name: removing it would end the session with $topic's row not done, for the dispatcher to start again; nothing was removed: finish or move what is left, then \`$(tool_command prd) rm $name\`"
fi

# Past every refusal and before any teardown, rm checks it can write what git's removal writes
# (RISA-4378): the worktree's admin folder (`.git/worktrees/<name>`) and the folder holding it. A
# sandboxed session (a planner's own close-out) may delete the worktree's files and then fail on
# the admin folder, leaving a half-removed worktree; here it refuses, changing nothing, and the
# dispatcher's close-out finishes it from outside. A probe file proves it: a sandbox may deny a
# write that `-w` allows.
can_write() {
  local probe="$1/.risa-rm-probe-$$"
  (: >"$probe") 2>/dev/null || return 1
  rm -f "$probe"
}
if [[ -z $gone ]] && admin=$(git -C "$dir" rev-parse --absolute-git-dir 2>/dev/null) &&
  [[ $admin == */worktrees/* ]]; then
  for d in "$admin" "$(dirname "$admin")"; do
    can_write "$d" ||
      die "rm: can't write $d (git's admin folder for $name), so git couldn't finish removing it; nothing was removed: run rm from outside this sandbox (the dispatcher's close-out does)"
  done
fi

# --replan's tail (a topic not marked done): landed now, before any teardown (RISA-1167), with the
# local merge a finished topic's docs tail gets, so the branch is merged and goes. A merge that
# fails (the check above passed, but the trunk or the main checkout moved since) is aborted and
# refuses with git's reason while the worktree, its session record and the session are all still
# here: rotate's replan close then leaves the session running, the latest _Status_ not lost.
if [[ -n ${replan_tail:-} ]]; then
  if merge_out=$(git -C "$main" merge --quiet --no-ff -m "docs(${branch#"$prd_prefix"}): the Markdown after its last landing, for a replan" "$branch" 2>&1); then
    echo "Landed $branch's $tail_n commit(s) past its last landing in $(parent_of "$branch") as $(git -C "$main" rev-parse --short HEAD), for a replan (publish: git -C $main push origin $(parent_of "$branch"))"
  else
    git -C "$main" merge --abort 2>/dev/null || true
    why=$(grep -m1 -E '^(error|fatal|CONFLICT)' <<<"$merge_out" || true)
    [[ -n $why ]] || why=$(grep -v '^[[:space:]]*$' <<<"$merge_out" | tail -n1 || true)
    die "rm --replan: $branch's $tail_n commit(s) past its last landing didn't merge into $(parent_of "$branch") (${why:-git merge failed}); nothing was removed"
  fi
fi

# Closed on purpose (RISA-1571): past every refusal and before any teardown, its session
# record says rm is taking it down (removing=<time>). A session that ends while its worktree
# is still here (rm's own end of its caller, or rm stopping part way and the caller ending
# anyway) is then no death to the dispatcher's pick, which would reopen it. A reopen
# (session.sh) clears it.
if [[ -z $gone && -n $record && -f $loops/.sessions/$record.json ]]; then
  RISA_SESSIONS_DIR=$loops/.sessions node "$(dirname "$0")/../sessions/sessions.ts" set "$record" "removing=$(date -u +%Y-%m-%dT%H:%M:%SZ)" ||
    echo "rm: couldn't mark $record's record as being removed (the dispatcher may reopen it as a death)" >&2
fi

# The sides go first (read above): from each side's main checkout with this file's
# own path, the side's config (RISA_CONFIG and its mark) and none of this repo's
# trunk or main, RISA_CROSS_HOME naming the home's worktree, as commands/new.sh runs a side;
# its slice worktrees, then its topic worktree, then its marker. A worktree already
# gone is skipped; a removal that fails stops here, the home's worktree kept.
side_rm() {
  (cd "$1" && env -u RISA_MAIN -u TRUNK RISA_CONFIG="$3" RISA_CONFIG_FOUND="$3" RISA_CROSS_HOME="$dir" \
    bash "$loops_lib_dir/commands/rm.sh" "$2" --no-registry ${force:+--force})
}
for entry in ${sides[@]+"${sides[@]}"}; do
  IFS=$'\t' read -r side side_main s_topic s_worktree side_config <<<"$entry"
  for d in "$side_main/.loops/$s_topic"-*/; do
    [[ -d $d ]] || continue
    d=${d%/} n=${d##*/}
    n=${n#"$s_topic"-}
    [[ $n =~ ^[0-9]+$ ]] || continue
    want=$(node "$cross" names "$project_name" "$home_topic" --main "$side_main" --slice "$n" | sed -n 's/^slice=//p')
    [[ $(git -C "$d" branch --show-current 2>/dev/null) == "$want" ]] || continue
    side_rm "$side_main" "$s_topic-$n" "$side_config" || die "rm: couldn't remove side $side's $s_topic-$n ($side_main); $name stays"
  done
  if [[ -d $s_worktree ]]; then
    side_rm "$side_main" "$s_topic" "$side_config" || die "rm: couldn't remove side $side's $s_topic ($side_main); $name stays"
  else
    echo "Side $side: $s_topic is already gone; skipped"
  fi
  node "$cross" unmark "$project_name" "$home_topic" --main "$side_main"
  echo "Dropped side $side's marker for $s_topic"
done

# A standing topic's wave set its row's hot files; with its worktree gone they go too.
clear_hot=""
# The registry read above is reused; it is read here only when that step didn't get to it.
if [[ -z $rows_read && -n $registry && $branch == "$prd_prefix"* ]]; then
  rows_read=1
  hot_rows=$(cd "$main" && backlog_run prd list --json 2>/dev/null) || hot_rows=""
fi
if [[ -n $registry && $branch == "$prd_prefix"* && -n $hot_rows ]] &&
  node "$(dirname "$0")/../sessions/rotate.ts" clears-hot "${branch#"$prd_prefix"}" <<<"$hot_rows"; then
  clear_hot=${branch#"$prd_prefix"}
fi

# A prd/ or plan/ worktree's cost record (cost/cost.ts, RISA-560): its transcripts'
# rows put on the hub (checked above) before anything goes, so the totals outlive
# the worktree and transcript cleanup. A failure still says why; rm goes on.
if [[ -z $gone && -n $cost_topic ]] && ! cost_out=$(node "$(dirname "$0")/../cost/cost.ts" ledger "$cost_topic" 2>&1); then
  why=$(grep -m1 -E '^[A-Za-z]*Error' <<<"$cost_out" || true)
  [[ -n $why ]] || why=$(grep -v '^[[:space:]]*$' <<<"$cost_out" | tail -n1 || true)
  echo "cost ledger: ${why:-it failed} (rm goes on)" >&2
fi

# Its dev server (RISA-3335): one `serve` recorded stops before the stack and the worktree
# go, by the same stop `serve --stop` runs (serve_stack: the hook's stop, then the record's
# pids); with the worktree gone, the record's pids alone. A failure never stops the removal.
if [[ -f $(serve_record "$name") ]]; then
  if [[ -z $gone ]]; then
    serve_stack "$name" --stop || echo "rm: couldn't stop $name's dev server ($(tool_command prd) serve $name --stop)" >&2
  else
    serve_stop_recorded "$name" || true
  fi
fi
# Then any listener on a TCP port whose cwd is in the worktree, a dev server no record
# names (started some other way, RISA-3335): stopped the same way, each pid and port named.
[[ -z $real_dir ]] || stop_worktree_listeners "$name" "$real_dir"
# Its stack, its data and its env files (the stack hook; nothing without a stack).
# A repo with no stack hooks has neither to do (RISA-973). With no worktree
# (RISA-1205), the rm that removed it took these, and its slot, already.
if [[ -z $gone ]] && has_hook stackDown; then
  stack_hook stackDown "$dir" >/dev/null || die "couldn't take down $name's stack; the worktree stays ($(tool_command prd) stack down $name)"
fi
# Its test databases, worker copies too (the testDb hook; nothing when that server isn't running).
if [[ -z $gone ]] && has_hook testDb; then
  stack_hook testDb drop "$name" || echo "couldn't drop $name's test database ($(tool_command prd) test-db list)" >&2
fi
# A config read from inside this worktree (its own, either form, found or pinned)
# goes with it: the steps after the removal (run log, backlog tool) load the
# main checkout's instead (config.ts where: its .risa/config.json or risa.json).
if [[ -n ${RISA_CONFIG:-} ]]; then
  config_dir=$(cd "$(dirname "$RISA_CONFIG")" 2>/dev/null && pwd -P) || config_dir=""
  if [[ -n $config_dir && ($config_dir == "$real_dir" || $config_dir == "$real_dir"/*) ]]; then
    if main_config=$(node "$(dirname "$0")/../config/config.ts" where "$main"); then
      export RISA_CONFIG=$main_config RISA_CONFIG_FOUND=$main_config
    else
      unset RISA_CONFIG RISA_CONFIG_FOUND
    fi
  fi
fi
if [[ -z $gone ]]; then
  # Git can delete the folder and then fail on its admin folder (`.git/worktrees/<name>`:
  # Directory not empty, a stray write into it, RISA-1958): with the folder gone, a prune
  # drops the dangling entry and the removal goes on. A real refusal (the folder still
  # here: dirty, locked) or an entry the prune left stops rm as before.
  if ! git -C "$main" worktree remove ${force:+--force} "$dir"; then
    [[ ! -e $dir ]] || exit 1
    git -C "$main" worktree prune
    if git -C "$main" worktree list --porcelain | grep -qxF "worktree ${real_dir:-$dir}"; then
      echo "rm: $dir is gone but git still lists it after a prune" >&2
      exit 1
    fi
    echo "rm: git left $name's admin folder behind; rm pruned it" >&2
  fi
  # The caller was inside it (its own session, above): keep a cwd that exists.
  [[ -z $end_self ]] || cd "$main"
  release_slot "$name"
fi
# The steps after the removal, in one Node (commands/rm-steps.ts, RISA-4430; each was its own
# start), none failing rm. Its waits (job-watch, RISA-1708): a topic's or planner's worktree
# stops the live waits that would tell its session, a slice's those declared from it, so none
# ends into a mailbox nobody reads or keeps a stall check quiet for a slice that is gone. Its
# service copies released. A parked topic's fleet claim (RISA-1769): a topic closed with only
# blocked items left isn't done, so this machine's running claim on it is dropped, never left
# for the lane step to land; a topic marked done keeps it (it lands). A slice's end in the run
# log (landing/run-log.ts), for prd metrics. A slice's own session (RISA-2110): a headless
# slice idles after its hand-off, so its live record is ended below (end-session.sh stops a
# headless one through claude stop; rm-steps exits 10 for it). A dead one's end is only
# recorded (RISA-3500: the daemon drops an idle session's process before the rm).
steps=(--main "$main" --dir "$dir" --name "$name")
case $record in prd-* | plan-*) steps+=(--stop-for "$record") ;; esac
if [[ $branch == "$slice_prefix"* ]]; then
  steps+=(--stop-from "${real_dir:-$dir}" --slice-end "$branch" --merged "$slice_merged" --run-log "${RISA_RUN_LOG:-$loops/.run-log.jsonl}")
  [[ ! -f $loops/.sessions/slice-$name.json ]] || steps+=(--slice-record "slice-$name" --sessions "$loops/.sessions")
fi
[[ -z $parked || -n $mark_done ]] || steps+=(--claim "$topic")
steps_rc=0
(cd "$main" && node "$loops_lib_dir/commands/rm-steps.ts" "${steps[@]}") || steps_rc=$?
# Its session record (session.sh), if it had one: the session itself isn't
# touched (a planner removes its worktree, then ends with prd end).
case $branch in
  "$prd_prefix"*) rm -f "$loops/.sessions/prd-${branch#"$prd_prefix"}.json" ;;
  "$plan_prefix"*) rm -f "$loops/.sessions/plan-${branch#"$plan_prefix"}.json" ;;
  "$hotfix_prefix"*) rm -f "$loops/.sessions/hotfix-${branch#"$hotfix_prefix"}.json" ;;
esac
[[ -z $detached_plan ]] || rm -f "$loops/.sessions/plan-$detached_plan.json"
# A live slice session (rm-steps' 10, above) is ended; a failed end never fails rm.
if ((steps_rc == 10)); then
  if said=$(RISA_SESSIONS_DIR=$loops/.sessions bash "$loops_lib_dir/sessions/end-session.sh" "slice-$name" 2>&1); then
    echo "rm: ended slice-$name's session"
  else
    echo "rm: couldn't end slice-$name's session ($(tail -n1 <<<"$said"))" >&2
  fi
elif ((steps_rc)); then
  echo "rm: $name's steps after its removal stopped part way (commands/rm-steps.ts, exit $steps_rc)" >&2
fi

# A finished topic's docs past its last landing: landed in the trunk with a local
# merge, as a plan/ branch lands (only in a main checkout on the trunk; a merge that
# stops is aborted and the branch kept); a tail that changes only its own plan
# (the status after the landing) or nothing at all is dropped with the branch.
drop_tail=""
case $tail_kind in
  empty | plan)
    drop_tail=1
    ;;
  docs)
    if [[ $(git -C "$main" symbolic-ref --quiet --short HEAD 2>/dev/null) != "$(parent_of "$branch")" ]]; then
      echo "Kept $branch's $tail_n docs commit(s) past its last landing: the main checkout isn't on $(parent_of "$branch") to land them"
    elif git -C "$main" merge --quiet --no-ff -m "docs($mark_done): the docs after its last landing" "$branch" >/dev/null 2>&1; then
      echo "Landed $branch's $tail_n docs commit(s) past its last landing in $(parent_of "$branch") as $(git -C "$main" rev-parse --short HEAD) (publish: git -C $main push origin $(parent_of "$branch"))"
    else
      git -C "$main" merge --abort 2>/dev/null || true
      echo "Kept $branch: its $tail_n docs commit(s) past its last landing didn't merge cleanly into $(parent_of "$branch")" >&2
    fi
    ;;
esac

# Mark it done through the main checkout's backlog tool (one commit on the trunk); a
# failure here doesn't undo the removal.
if [[ -n $mark_done ]]; then
  if (cd "$main" && backlog_run prd set "$mark_done" "flags=$flags" >/dev/null); then
    echo "Marked $mark_done done in the PRD registry (flags $flags)"
  else
    echo "couldn't mark $mark_done done (${backlog_cmd} prd set $mark_done flags=$flags)" >&2
    row_left=1
  fi
fi

if [[ -n $clear_hot ]]; then
  if (cd "$main" && backlog_run prd set "$clear_hot" "hot=—" >/dev/null); then
    echo "Cleared $clear_hot's hot files in the PRD registry (its wave is over)"
  else
    echo "couldn't clear $clear_hot's hot files (${backlog_cmd} prd set $clear_hot hot=—)" >&2
  fi
fi

[[ -z $held_free ]] || echo "$held_free is held with nothing of its own: removed, its hold kept"
parent=$(parent_of "$branch")
done_what="Removed $name"
[[ -z $gone ]] || done_what="Removed $name (its worktree was already gone)"
if [[ -n $detached_plan ]]; then
  echo "$done_what (a detached plan checkout: no branch to delete)"
elif [[ -n $keep || -z $branch ]]; then
  echo "$done_what (branch ${branch:-?} kept)"
elif [[ -n ${row_left:-} ]]; then
  # A row it couldn't mark done (RISA-4435) keeps the branch too: deleted, the row read as planned
  # work with no landing to guard it, and the dispatcher started the finished topic again on a
  # fresh branch, each orchestrator's rm failing the same way. Kept, the landed guard holds it,
  # and `rm <topic>` from the main checkout marks the row and deletes the branch.
  echo "$done_what (branch $branch kept: its row isn't marked done, and the branch's landing keeps the dispatcher from starting it again)"
elif [[ -n $parked ]]; then
  # A parked topic keeps its branch (RISA-4141): its row stays planned with its items waiting, and
  # the dispatcher's landed guard (landed.ts landedTopics) reads the landing on the branch; deleted,
  # the topic read as planned work and was started again every tick, each start closing at once.
  echo "$done_what (branch $branch kept: it marks $topic landed, so the dispatcher never starts it again while its parked items wait)"
elif [[ -n $drop_tail ]]; then
  git -C "$main" branch -D "$branch" >/dev/null
  echo "$done_what and its branch $branch, dropping its $tail_n commit(s) past its last landing in $parent ($([[ $tail_kind == plan ]] && echo "they change only plans/$mark_done-plan.md" || echo "they change nothing"))"
elif git -C "$main" merge-base --is-ancestor "$branch" "$parent" 2>/dev/null; then
  git -C "$main" branch -D "$branch" >/dev/null
  echo "$done_what and its branch $branch (merged into $parent)"
  # A leftover remote branch: gone only when origin's tip is merged into the
  # parent too (a later push to it would be lost). Offline or no origin: skip.
  if remote_tip=$(git -C "$main" ls-remote --heads origin "refs/heads/$branch" 2>/dev/null | cut -f1) && [[ -n $remote_tip ]]; then
    if git -C "$main" merge-base --is-ancestor "$remote_tip" "$parent" 2>/dev/null; then
      git -C "$main" push --quiet origin --delete "$branch" 2>/dev/null &&
        echo "Deleted origin/$branch (merged into $parent)" ||
        echo "couldn't delete origin/$branch (git push origin --delete $branch)" >&2
    else
      echo "Kept origin/$branch: its tip isn't merged into $parent (or isn't fetched yet)"
    fi
  fi
else
  echo "$done_what; kept $branch: it isn't merged into $parent yet"
fi

# Its own orchestrator or planner called this from inside the worktree (above):
# this was its last step, so end it, as prd end would; with its row not marked done,
# it isn't ended but told, non-zero (RISA-2505).
if [[ -n $end_self && -n ${row_left:-} ]]; then
  die "rm: $name's worktree is gone but $mark_done's row isn't marked done (above), so $record isn't ended: mark it with \`cd $main && $(tool_command prd) rm $mark_done\` (it marks the row and deletes the kept branch; or \`${backlog_cmd} prd set $mark_done flags=$flags\`), then \`$(tool_command prd) end\`"
fi
# From the main checkout a row left planned exits non-zero too (RISA-1976), so a caller
# (a lander, a script) never reads a finished topic's removal as its close-out.
if [[ -z $end_self && -n ${row_left:-} ]]; then
  die "rm: $name's worktree is gone but $mark_done's row isn't marked done (above): mark it with \`cd $main && $(tool_command prd) rm $mark_done\` (it marks the row and deletes the kept branch; or \`${backlog_cmd} prd set $mark_done flags=$flags\`)"
fi
if [[ -n $end_self ]]; then
  echo "Ending $record (pid $end_self): its worktree is gone, so this was its last step."
  end_pid "$end_self" "$record"
fi
