#!/usr/bin/env bash
# Create an isolated worktree in .loops/:
#
#   commands/new.sh prd <topic>          .loops/<topic>        prd/<topic>        from the trunk      stack
#   commands/new.sh slice <topic> <n>    .loops/<topic>-<n>    slice/<topic>/<n>  from prd/<topic>    plan's Stack field
#   commands/new.sh plan <topic>         .loops/plan-<topic>   plan/<topic>       from the trunk      no stack
#                               (a store topic's: detached at the trunk, no branch; the row gets draft)
#   commands/new.sh hotfix <name>        .loops/hotfix-<name>  hotfix/<name>      from the trunk      no stack
#   commands/new.sh review <name>        .loops/review-<name>  review/<name>      from the trunk      no stack, never one
#
# Options (before the kind): --slot N (pin a slot), --stack / --no-stack
# (override the default), --base B (branch from B instead), --plan-file F (a
# slice's plan text from F instead of the committed plan).
#
# The plan pulls (inbox.planning on): a store topic's slice, every prd worktree and
# every plan worktree run `backlog plans pull <topic>` in the new worktree (a plan
# worktree's, and a fixes-* prd worktree's, with --new: a topic in neither the store nor
# the repo gets an empty store copy, a fixes topic's seeded with its plan skeleton and
# saved); a failed pull warns and the cut goes on. A plan worktree also runs `backlog
# prefs pull` (the store's preferences, when it holds them). Without the setting, no pull.
#
# A planner's start, and a standing topic's prd worktree, mark the row `builder` unless the
# setting, the row or the plan says otherwise (commands/builder-default.ts, RISA-4691).
#
# A headless slice (RISA-912): on a machine whose config's `headless` lists
# `slice` (commands/slice-front.ts enabled), a new slice's worktree, once ready, gets its
# own headless session (commands/slice-front.ts start: record slice-<topic>-<n>, the
# plan's model, the orchestrator's config folder), and this prints its line
# (`started headless: …` or `headless launch failed: …`, either naming what the
# start waited on before its worktree, when it waited; a failed launch doesn't
# fail this: the orchestrator spawns the agent as before). --continue (before the
# kind or after <n>) starts it with the --continue prompt, also on an existing
# worktree; --restart on an existing worktree is commands/slice-front.ts restart (stop
# the session, start it again with --continue) and nothing else. A start or restart that
# finds another session holding the slice (one that came up since, or a rotation under
# way) starts nothing, names it and exits 3 (RISA-3511). Neither starts
# anything on a machine that doesn't list `slice`, nor in a side (RISA_CROSS_HOME).
# --redo <why> (after <n>; a build/redo-log.ts reason, RISA-2117) reruns a
# Sonnet slice on Opus: commands/slice-front.ts redo (the attempt tagged, nothing
# reverted, its worktree and branch kept), then on its exit 0, with the worktree kept,
# the --continue start on it (headless here and not in a side; else the worktree's
# ready lines, its model opus, for the orchestrator's agent), with none the existing
# paths (the kept branch checked out, or a cut from prd/<topic>) (RISA-2851); on its
# exit 3 (an Opus slice, or one already rerun) this stops, exit 0.
#
# A slice whose plan gives `Repo: <project>` naming another configured project (a
# side; landing/cross.ts) is made there, only by a `tool.self` home (Risa's own): this
# file runs from the side's main checkout, `commands/new.sh prd <home>-<topic>` first when
# the side has no `.loops/<home>-<topic>` (then its marker), then `commands/new.sh
# --plan-file <the home's plan> slice <home>-<topic> <n>` (with its --redo: the rerun
# is the side's, its model read from that plan, RISA-2877), so the side's config,
# trunk, prefixes, PRD cap, leases and hooks hold. An unlisted side, one with work
# off, or a home that isn't Risa's own refuses with one line, making nothing.
# There (RISA_CROSS_HOME: the home's topic worktree) a prd worktree prints no
# orchestrator line, and a slice names the home's Risa command.
#
# A slice gets a stack only when its plan says `Stack: yes` (or --stack); add
# one later with `stack up`. Every worktree's integration tests use its
# own test database (the config's testDb hook: `use`), stack or not.
#
# A stacked worktree leases the lowest free slot (1-19); the stack hook
# (stackUp) makes the stack for it: its env files, ports and data. A stackless
# one gets the stack hook's stackless env (stackDown). If the branch already exists,
# it's checked out instead (to resume after rm.sh). A new slice of a topic flagged
# `replan` in the registry is refused (RISA-998); a resumed one isn't. At most max_prds (lib.sh: the
# stored `dispatch --cap`, else RISA_MAX_PRDS, else 4) PRD worktrees exist at once. Tear down with rm.sh <name>.
# A new slice cut from its prd branch (not --base) behind trunk prints one line naming
# the count and `sync`, and is cut as it stands (RISA-1471); one with nothing of its own
# ahead of trunk is fast-forwarded to trunk first, saying so (RISA-2036).
# A new slice prints one progress line on stderr as each slow step starts (a slot
# wait, the worktree, the install, a stack, the headless start); stdout is as
# before (RISA-2288).
# (start, slice, plan and hotfix wrap this.)
set -euo pipefail
# shellcheck source=stack-lib.sh
source "$(dirname "$0")/stack-lib.sh"
# shellcheck source=../queueing/load-gate.sh
source "$(dirname "$0")/../queueing/load-gate.sh"

slot="" stack="" base="" plan_file="" restart=0 continuing=0 plan_from_store=0 redo=""
while [[ ${1:-} == --* ]]; do
  case $1 in
    --restart) restart=1; shift ;;
    --continue) continuing=1; shift ;;
    --slot) slot=${2:?--slot N}; shift 2 ;;
    --stack) stack=1; shift ;;
    --no-stack) stack=0; shift ;;
    --base) base=${2:?--base B}; shift 2 ;;
    --plan-file) plan_file=${2:?--plan-file F}; shift 2 ;;
    *) echo "unknown option $1" >&2; exit 1 ;;
  esac
done
base_opt=$base
kind=${1:?kind: prd, slice, plan, hotfix or review}; topic=${2:?topic}
# A topic (or hotfix name) starts with a lowercase letter or digit: `plan --help`
# is refused here, before any worktree, branch or install (RISA-1070).
[[ $topic =~ ^[a-z0-9][a-z0-9-]*$ ]] || {
  echo "refused: topic \"$topic\": lowercase letters, digits and dashes, starting with a letter or digit" >&2
  exit 1
}
if ((restart || continuing)) && [[ $kind != slice ]]; then
  echo "--restart and --continue are a slice's" >&2; exit 1
fi
# What a new slice waited on before its worktree (the slice budget, the load gate):
# its headless start line names them (RISA_SLICE_WAITED), so a caller that keeps only
# the last lines (`| tail`) still reads why the start took long (RISA-2275).
slice_waits=()
# A new slice's progress (RISA-2288): one line on stderr as each slow step starts
# (a slot wait, the worktree, the install, a stack, the headless start), so a
# caller whose stdout is held (a pipe, a Bash timeout) still reads where it is.
# Stdout keeps its lines as they were; other kinds print none.
# Each step is progress for the start's slot claim too (RISA-2913): its bound runs from now,
# refreshed only once a third of it (RISA_SLICE_CLAIM_REFRESH, 300 s) has passed since the claim
# or its last refresh (RISA-4060): a start of a few seconds runs no refresh at all.
progress() {
  [[ $kind != slice ]] || { echo "slice $topic-$n: $*…" >&2; slice_claim_tick; }
}
# The claim's refresh when its bound nears (progress, and each poll of the load wait).
sb_claimed=$SECONDS
slice_claim_tick() {
  local every=${RISA_SLICE_CLAIM_REFRESH:-300}
  [[ $every =~ ^[0-9]+$ ]] || every=300
  ((SECONDS - sb_claimed >= every)) || return 0
  slice_claim refresh
  sb_claimed=$SECONDS
}
# The start's slot claim (slice_slot_wait, below): ACT (refresh, keep or release) on it, when
# the slot wait ran; a claim not in force is left as it is.
slice_claim() {
  [[ -n ${sb_queue-} ]] || return 0
  node "$(dirname "$0")/../scheduling/slice-budget.ts" "--$1" "$loops/$topic-$n" --state "$sb_queue" ||
    echo "couldn't $1 slice $topic-$n's slot claim in $sb_queue/.claims: it holds a slot until it expires" >&2
}
# A headless start that failed (its session never launched): set, the claim goes back at exit.
claim_failed=0
# A headless start that exited CODE: 3, another session holds the slice (RISA-3511), ends this
# command with 3; any other leaves the slice to the caller's agent.
slice_start_failed() {
  (($1 != 3)) || exit 3
  claim_failed=1
}

# A slice start's backlog reads, in one process and one store fetch (loops/commands/start-read.ts,
# RISA-4554): the registry's rows, a store topic's plan and the topic's items, as files in
# sr_dir, each there only when it could be read. Read again after a slot wait (minutes), so the
# pull and the prompt take the store as it then is. A crash is said and reads as nothing read.
sr_dir=""
start_read() {
  [[ -n $sr_dir ]] || sr_dir=$(mktemp -d "${TMPDIR:-/tmp}/risa-slice-start.XXXXXX")
  (cd "$main" && backlog_node start-read.ts read "$topic" --out "$sr_dir") ||
    echo "slice $topic-$n: couldn't read the backlog and the store's plan (loops/commands/start-read.ts)" >&2
}
start_read_drop() { [[ -z $sr_dir ]] || rm -rf "$sr_dir"; }

# The slice budget (scheduling/slice-budget.ts; RISA-1279): a new slice waits while the
# machine's live slices, across every repo its machine config names, reach the
# budget (the check slots times 3, or RISA_MAX_SLICES), polling every
# RISA_LOAD_POLL seconds for at most RISA_SLICE_WAIT (1800), then goes ahead and
# says so. A restart (--restart) and a --continue start wait the same way (RISA-2779);
# one whose slice holds its slot already (live, or claimed) keeps it at once, never
# counting twice. Each poll claims (slice-budget.ts --claim): under a lock in the queue
# folder, a slot found free gets a claim file, so of the starts racing for one freed slot
# exactly one goes and the others keep waiting. The claim holds until the slice is live
# (RISA-2913): each step of the start refreshes it (progress, and each poll of the load
# wait), as its bound (15 minutes) runs from its last progress; a start that ends well hands
# it on (--keep: it holds until the slice's session or subagent counts it live, so an agent
# spawned after this script exits keeps the slot); one that fails gives it back. A count that
# can't be had, RISA_LOAD_GATE=off or RISA_LEASES=off waits for nothing. Slice
# worktrees whose session record outlived its session never count; the wait line
# names them, so they can be removed (RISA-2378). Each poll re-counts: a slice handed
# off whose session is idle, waiting for its merge, holds no slot (RISA-2380), so a
# start goes ahead at the first poll below the budget. A long wait repeats its line
# about once a minute (RISA_SLICE_WAIT_EVERY seconds, not every poll), with the
# seconds waited, the live count and the slices holding the slots, so its caller
# tells a wait from a hang (RISA-2487). Every wait line names the holders with their
# ages, and the start's place among the machine's waiting starts (RISA-2722): each
# waiter keeps a file <epoch>-<pid> in the folder beside the machine config
# (RISA_SLICE_QUEUE overrides; machine_file always has a path, lib.sh's default, and
# set empty the folder is .loops/.slice-queue), one whose pid is gone not counted.
slice_slot_wait() {
  # The reading's line, then any slice whose merge git couldn't read (RISA-2795): those
  # lines go with the wait lines (sb_say_unread), the rest of its stderr reaches the caller
  # (a claim that failed says so, RISA-2779).
  slice_budget() {
    local out rc=0 err
    err=$(mktemp "${TMPDIR:-/tmp}/risa-slice-budget.XXXXXX") || err=/dev/null
    out=$(node "$(dirname "$0")/../scheduling/slice-budget.ts" --main "$main" --claim "$loops/$topic-$n" --state "$sb_queue" 2>"$err") || rc=$?
    grep -v "^couldn't read whether " "$err" >&2 || true
    ((rc == 0)) || echo "couldn't read the slice budget or claim a slot for $topic-$n (scheduling/slice-budget.ts exited $rc): starting without a claim" >&2
    echo "${out:-unread - - - -}"
    grep "^couldn't read whether " "$err" || true
    [[ $err == /dev/null ]] || rm -f "$err"
  }
  # The unread merges of the reading in $1 (its lines after the first), said once until they change.
  sb_unread_said=""
  sb_say_unread() {
    local u=""
    [[ $1 != *$'\n'* ]] || u=${1#*$'\n'}
    [[ -n $u && $u != "$sb_unread_said" ]] || return 0
    echo "$u"
    sb_unread_said=$u
  }
  sb_max=${RISA_SLICE_WAIT:-1800}
  [[ $sb_max =~ ^[0-9]+$ ]] || sb_max=1800
  sb_every=${RISA_SLICE_WAIT_EVERY:-60}
  [[ $sb_every =~ ^[1-9][0-9]*$ ]] || sb_every=60
  sb_queue=${RISA_SLICE_QUEUE-}
  [[ -n $sb_queue ]] || sb_queue="$(dirname "${machine_file:-$loops/machine.json}")/.slice-queue"
  sb_qfile=""
  # The claim (if any) at this start's end: held on until the slice is live when it ended
  # well, given back when it failed (RISA-2913).
  trap 'if (($? == 0 && claim_failed == 0)); then slice_claim keep; else slice_claim release; fi; start_read_drop' EXIT
  # This start's place among the waiting starts, or "" with no queue.
  slice_queue_place() {
    [[ -n $sb_qfile && -f $sb_qfile ]] || return 0
    local f place=1 mine=${sb_qfile##*/}
    for f in "$sb_queue"/*-*; do
      [[ -f $f && ${f##*/} < $mine ]] || continue
      if kill -0 "${f##*-}" 2> /dev/null; then place=$((place + 1)); else rm -f "$f"; fi
    done
    echo ", number $place in the queue"
  }
  sb_t0=$(date +%s) sb_said="" sb_waited=0 sb_last=0
  while sb_reading=$(slice_budget); sb_claimed=$SECONDS; read -r sb_state sb_count sb_budget sb_stale sb_live <<< "${sb_reading%%$'\n'*}"
    sb_say_unread "$sb_reading"; [[ $sb_state == full ]]; do
    sb_waited=$(($(date +%s) - sb_t0))
    sb_holders=""
    [[ -z $sb_live || $sb_live == - ]] || sb_holders=", held by ${sb_live//,/, }"
    if [[ -z $sb_said ]]; then
      if [[ -n $sb_queue ]] && mkdir -p "$sb_queue" 2> /dev/null; then
        sb_qfile="$sb_queue/$(printf '%012d' "$sb_t0")-$$"
        echo "$topic-$n" > "$sb_qfile" 2> /dev/null || sb_qfile=""
      fi
      echo "The machine runs $sb_count live slices$sb_holders (budget $sb_budget; RISA_MAX_SLICES): waiting up to ${sb_max}s for a slot before slice $topic-$n (RISA_SLICE_WAIT$(slice_queue_place))…"
      [[ -z $sb_stale || $sb_stale == - ]] ||
        echo "Not counted, their session gone or their branch merged (stale; risa rm removes them): ${sb_stale//,/, }"
      progress "waiting for a slice slot ($sb_count of $sb_budget live)"
      sb_said=1 sb_last=$sb_waited
    elif ((sb_waited - sb_last >= sb_every && sb_waited < sb_max)); then
      echo "Still waiting for a slice slot after ${sb_waited}s ($sb_count of $sb_budget live$sb_holders$(slice_queue_place)) before slice $topic-${n}…"
      progress "still waiting for a slice slot after ${sb_waited}s ($sb_count of $sb_budget live)"
      sb_last=$sb_waited
    fi
    if ((sb_waited >= sb_max)); then
      echo "Gave up waiting for a slice slot after ${sb_waited}s (still $sb_count of $sb_budget): starting slice $topic-$n anyway."
      break
    fi
    sleep "${RISA_LOAD_POLL:-15}"
  done
  if [[ -n $sb_said && $sb_state != full ]]; then
    echo "A slice slot came free ($sb_count of $sb_budget) after $(($(date +%s) - sb_t0))s: starting slice $topic-$n."
  fi
  [[ -z $sb_qfile ]] || rm -f "$sb_qfile"
  [[ -z $sb_said ]] || slice_waits+=("$(($(date +%s) - sb_t0))s for a slice slot")
  [[ -z $sb_said || -z $sr_dir ]] || start_read
  # This start has waited for its slot (RISA-3527): the --continue prompt slice-front.ts runs
  # next waits no second time. Its own reading there may differ (a claim spent by another start
  # of the slice since this one took it), and its wait would hold the start for minutes more.
  export RISA_SLICE_SLOT_HELD=1
}

# A new slice cut from its prd branch (not --base) behind trunk says so
# (RISA-1471): a target only on trunk is missing from it. With nothing of its own
# ahead, the prd branch is fast-forwarded to trunk first (RISA-2036): in the
# worktree that has it checked out (a clean one; a dirty one or a failed merge
# warns instead), else the branch ref moves. With commits ahead it never syncs:
# that's the orchestrator's call at a wave boundary. No trunk ref prints nothing.
# It runs before the plan is read (RISA-3860), so a plan changed on trunk gives its
# Stack, Model, Repo and Slice section from the forwarded tip; once per start.
forward_prd_base() {
  local base=${base:-$prd_prefix$topic} behind ahead forwarded="" base_wt plural
  [[ $kind == slice && -z $base_opt ]] &&
    git -C "$main" rev-parse --verify --quiet "$trunk^{commit}" >/dev/null || return 0
  behind=$(git -C "$main" rev-list --count "$base..$trunk" 2>/dev/null || echo 0)
  ((behind > 0)) || return 0
  ahead=$(git -C "$main" rev-list --count "$trunk..$base" 2>/dev/null || echo 1)
  if ((ahead == 0)); then
    base_wt=$(git -C "$main" worktree list --porcelain 2>/dev/null | awk -v ref="branch refs/heads/$base" '
      /^worktree / { wt = substr($0, 10) }
      $0 == ref { print wt; exit }' || true)
    if [[ -z $base_wt ]]; then
      git -C "$main" branch -f "$base" "$trunk" >/dev/null && forwarded=1
    elif [[ -z $(git -C "$base_wt" status --porcelain --untracked-files=no 2>/dev/null) ]] &&
      git -C "$base_wt" merge --ff-only --quiet "$trunk" >/dev/null 2>&1; then
      forwarded=1
    fi
  fi
  plural=$( ((behind == 1)) || echo s)
  if [[ -n $forwarded ]]; then
    echo "$base was $behind commit$plural behind $trunk with nothing of its own: fast-forwarded to $trunk"
  else
    echo "$base is $behind commit$plural behind $trunk: a slice whose target is only on $trunk needs ${prd_cmd} sync in the PRD worktree (or ${prd_cmd} sync --force mid-wave) before a slice is cut; cutting this one from $base as it stands"
  fi
}

case $kind in
  prd) name=$topic branch=$prd_prefix$topic base=${base:-$trunk} stack=${stack:-1}
    if [[ ! -e $loops/$name ]] && (($(prd_count) >= max_prds)); then
      echo "already $(prd_count) PRD worktrees (cap $max_prds; from $max_prds_from: ${prd_cmd} dispatch --cap <n> changes it)" >&2; exit 1
    fi ;;
  slice) n=${3:?slice number}; [[ $n =~ ^[0-9]+$ ]] || { echo "slice number: digits" >&2; exit 1; }
    redo=""
    set -- "${@:4}"
    while (($#)); do
      case $1 in
        --restart) restart=1 ;;
        --continue) continuing=1 ;;
        --redo) redo=${2:?--redo check-failed-twice, code-blocker or stepped-up}; shift ;;
        *) echo "slice takes --restart, --continue or --redo <why>, not $1" >&2; exit 1 ;;
      esac
      shift
    done
    slice_session=$(dirname "$0")/slice-front.ts
    # A Sonnet slice's rerun on Opus (RISA-2117): run after the base and drain checks below.
    if [[ -n $redo ]] && ((restart || continuing)); then
      echo "--redo continues the slice itself: not with --restart or --continue" >&2; exit 1
    fi
    # Slice N's rerun model (build/redo-log.ts), or nothing; a failed read stops the start.
    # A new start reads it in its probe (slice_probe); a rerun reads it again once readied.
    rerun_model() {
      node "$(dirname "$0")/../build/redo-log.ts" model "$main" "$topic" "$n" ||
        die "couldn't read slice $topic-$n's rerun model (build/redo-log.ts model)"
    }
    # A headless slice's session on an existing worktree: --restart, or --continue.
    if ((restart)) || { ((continuing)) && [[ -e $loops/$topic-$n ]]; }; then
      [[ -e $loops/$topic-$n ]] || { echo "--restart: no worktree $loops/$topic-$n" >&2; exit 1; }
      # A restart or a --continue start takes a slot as a new slice does (RISA-2779): one
      # already holding its slot keeps it at once; one holding none waits for one.
      if ((restart)); then
        # The session live as this command begins, which is the one to stop: another that came
        # up during the wait (a rotation's) is left alone (RISA-3511).
        was=()
        ! was_id=$(node "$slice_session" holder "$topic" "$n") || was=(--was "$was_id")
        slice_slot_wait
        restart_rc=0
        node "$slice_session" restart "$topic" "$n" ${was[@]+"${was[@]}"} || restart_rc=$?
        exit "$restart_rc"
      fi
      if [[ -z ${RISA_CROSS_HOME:-} ]] && node "$slice_session" enabled; then
        slice_slot_wait
        node "$slice_session" start "$topic" "$n" --continue || slice_start_failed $?
        exit 0
      fi
    fi
    # A topic flagged `replan` gets no new slice (RISA-998): its slices in flight
    # merge, the wave lands, and rotate's next hand-over closes it for the replan.
    # The registry's rows answer it as they answer rotate's close (close-verdict.ts
    # replan-close: 0 flagged, 3 not); an unreadable registry never refuses, and
    # resuming an existing slice branch is never refused. A check that crashes (any
    # other code: a missing module, a throw) can't tell, so it refuses too, naming the
    # failure, rather than cutting the slice as if unflagged (RISA-3565).
    # A rerun (--redo) restarts a slice in flight, as a resume does.
    trap start_read_drop EXIT
    start_read
    if [[ -z $redo ]] && ! git -C "$main" show-ref --verify --quiet "refs/heads/$slice_prefix$topic/$n" &&
      [[ -f $sr_dir/rows.json ]]; then
      replan_rc=0
      replan_err=$(node "$(dirname "$0")/close-verdict.ts" replan-close "$topic" <"$sr_dir/rows.json" 2>&1 >/dev/null) ||
        replan_rc=$?
      case $replan_rc in
        0)
          echo "refused: $topic is flagged replan: land what is merged, then rotate (no new slice until it is replanned)" >&2
          exit 1
          ;;
        3) ;;
        *)
          echo "refused: can't tell whether $topic is flagged replan (commands/close-verdict.ts replan-close exited $replan_rc): ${replan_err%%$'\n'*}" >&2
          exit 1
          ;;
      esac
    fi
    # A new slice's behind prd branch moves before its plan is read (RISA-3860); a resume never.
    if [[ -z $plan_file ]] && ! git -C "$main" show-ref --verify --quiet "refs/heads/$slice_prefix$topic/$n"; then
      forward_prd_base
    fi
    # The plan's Stack field (`doc planner "The plan's shape"`) decides: a stack only
    # for Stack: yes, or --stack. Missing, or no plan: no stack.
    if [[ -n $plan_file ]]; then
      [[ -r $plan_file ]] || { echo "--plan-file $plan_file: no such file" >&2; exit 1; }
      plan_ref=$plan_file plan_text=$(<"$plan_file")
    else
      plan_at=${base:-$prd_prefix$topic}
      plan_ref=$plan_at:$(config_get paths.plans)/$topic-plan.md
      plan_text=$(git -C "$main" show "$plan_ref" 2>/dev/null || true)
      # A store topic's plan (inbox.planning; the plan's home) is in the start's read, and
      # then wins and names the store. Best effort: a repo topic, no setting, or a store
      # that can't be reached leaves the repo read.
      store_text=""
      [[ ! -f $sr_dir/plan.md ]] || store_text=$(<"$sr_dir/plan.md")
      if [[ -n $store_text && $store_text != "$plan_text" ]]; then
        plan_ref="inbox store: $topic-plan.md" plan_text=$store_text plan_from_store=1
      fi
    fi
    planned=no model=""
    # The start's read-only probes in one node start (commands/slice-probe-front.ts, RISA-4060):
    # the plan's fields (with --fields, the plan on stdin), the rerun model, the slice's CLI, the
    # drain and whether slices start headless here. Each is acted on at its own step below, with
    # its refusal and message as when each was its own node call. A probe that crashes refuses.
    slice_probe() {
      local out rc=0 line
      out=$(RISA_USAGE_DIR=${RISA_USAGE_DIR:-$loops/.usage} node "$(dirname "$0")/slice-probe-front.ts" \
        "$main" "$topic" "$n" --allow "$loops/.drain-allow" "$@" <<<"$plan_text") || rc=$?
      if ((rc != 0)); then
        echo "refused: slice $topic-$n: couldn't read its start (commands/slice-probe-front.ts exited $rc)" >&2
        exit 1
      fi
      fields="" fields_errs="" rerun="" rerun_failed="" slice_cli="" cli_failed="" drain_why=""
      headless=no headless_warn=""
      while IFS= read -r line; do
        case $line in
          "usual "*) model=${line#usual } ;;
          "fields-error "*) fields_errs+=${line#fields-error }$'\n' ;;
          "field "*) fields+=${line#field }$'\n' ;;
          "rerun-failed "*) rerun_failed=${line#rerun-failed } ;;
          rerun | "rerun "*) rerun=${line#rerun} rerun=${rerun# } ;;
          "cli-failed "*) cli_failed=${line#cli-failed } ;;
          "cli "*) slice_cli=${line#cli } ;;
          "drain "*) drain_why=${line#drain } ;;
          "enabled-warn "*) headless_warn=${line#enabled-warn } ;;
          "enabled "*) headless=${line#enabled } ;;
        esac
      done <<<"$out"
    }
    # Whether this machine starts slices headless (the probe's slice-front.ts enabled).
    headless_here() {
      [[ -z $headless_warn ]] || echo "$headless_warn" >&2
      [[ $headless == yes ]]
    }
    if [[ -z $plan_text ]]; then
      slice_probe
    else
      # A new slice branch needs its section in the committed plan: cut without
      # it, the branch has no Check field and its slice check runs everything
      # (RISA-1015). Resuming an existing branch is never refused.
      if ! git -C "$main" show-ref --verify --quiet "refs/heads/$slice_prefix$topic/$n" &&
        ! grep -Eqi "^#{2,4}[[:space:]]+slice[[:space:]]+0*$((10#$n))([^[:alnum:]_]|$)" <<<"$plan_text"; then
        if ((plan_from_store)); then
          echo "refused: slice $topic-$n: no \"Slice $n\" section in the saved plan ($plan_ref); save the plan first (backlog plans save $topic)" >&2
        else
          echo "refused: slice $topic-$n: no \"Slice $n\" section in the committed plan ($plan_ref); commit the plan first" >&2
        fi
        exit 1
      fi
      # The probe reads all the fields (RISA-3586): slice-fields.ts's default output's Stack,
      # Model and Repo lines. A wrong field (an unknown Model) refuses with its error.
      slice_probe --fields
      if [[ -n $fields_errs ]]; then
        printf '%s' "$fields_errs" >&2
        exit 1
      fi
      repo=""
      while IFS= read -r line; do
        case $line in
          "Stack: "*) planned=${line#Stack: } ;;
          # The Model field: the model its agent is spawned on.
          "Model: "*) model=${line#Model: } ;;
          "Repo: "*) repo=${line#Repo: } ;;
        esac
      done <<<"$fields"
      # The Repo field: a slice in another project (a
      # side) is made there, by this file run from the side's main checkout
      # (landing/cross.ts finds and names it), and this run ends with its status. In the
      # side, a Repo naming the side itself is its own. No Repo: nothing here runs,
      # so a slice without one needs neither landing/cross.ts nor a machine config.
      if [[ -n $repo && $repo != "$project_name" ]]; then
        if [[ $(config_get tool.self 2>/dev/null || true) != true ]]; then
          echo "refused: slice $topic-$n: Repo: $repo is another project; only Risa's own topics (tool.self) change a subproject: what this topic needs from Risa is a Risa backlog item first" >&2
          exit 1
        fi
        side=$(node "$loops_lib_dir/landing/cross.ts" project "$repo") || exit 1
        side_main=$(fact main "$side") side_config=$(fact config "$side")
        side_names=$(node "$loops_lib_dir/landing/cross.ts" names "$project_name" "$topic" --main "$side_main") || exit 1
        side_topic=$(fact topic "$side_names")
        side_env=(env -u TRUNK -u RISA_MAIN "RISA_CONFIG=$side_config" "RISA_CONFIG_FOUND=$side_config"
          "RISA_CROSS_HOME=$loops/$topic")
        side_opts=()
        [[ -z $slot ]] || side_opts+=(--slot "$slot")
        [[ -z $stack ]] || { ((stack)) && side_opts+=(--stack) || side_opts+=(--no-stack); }
        if [[ ! -e $(fact worktree "$side_names") ]]; then
          (cd "$side_main" && "${side_env[@]}" bash "$loops_lib_dir/commands/new.sh" prd "$side_topic") || exit $?
          node "$loops_lib_dir/landing/cross.ts" mark "$project_name" "$topic" --main "$side_main" --home-main "$main" >/dev/null
        fi
        side_plan=$(mktemp "${TMPDIR:-/tmp}/risa-side-plan.XXXXXX")
        printf '%s\n' "$plan_text" >"$side_plan"
        side_rc=0
        # A rerun (--redo) is the side's (RISA-2877): its slice branch, worktree and rerun log
        # are there, so the side clears the way and starts the slice on the rerun's model.
        side_redo=()
        [[ -z $redo ]] || side_redo=(--redo "$redo")
        (cd "$side_main" && "${side_env[@]}" bash "$loops_lib_dir/commands/new.sh" --plan-file "$side_plan" \
          ${side_opts[@]+"${side_opts[@]}"} slice "$side_topic" "$n" ${side_redo[@]+"${side_redo[@]}"}) || side_rc=$?
        rm -f "$side_plan"
        exit "$side_rc"
      fi
    fi
    # A slice rerun on Opus (build/redo-log.ts) runs on its rerun model, not the plan's.
    [[ -z $rerun_failed ]] ||
      die "couldn't read slice $topic-$n's rerun model (build/redo-log.ts model): $rerun_failed"
    model=${rerun:-$model}
    echo "plan: slice $n says Stack: $planned${stack:+ (overridden by --stack/--no-stack)}"
    [[ $planned == yes ]] && planned=1 || planned=0
    name=$topic-$n branch=$slice_prefix$topic/$n base=${base:-$prd_prefix$topic} stack=${stack:-$planned} ;;
  plan) name=plan-$topic branch=$plan_prefix$topic base=${base:-$trunk} stack=${stack:-0} ;;
  hotfix) name=hotfix-$topic branch=$hotfix_prefix$topic base=${base:-$trunk} stack=${stack:-0} ;;
  # A prototype worked by hand in an outside tool: its branch prefix is fixed, not a config key.
  review) name=review-$topic branch=review/$topic base=${base:-$trunk} stack=${stack:-0}
    ((!stack)) || { echo "refused: a review worktree is stackless: no --stack" >&2; exit 1; } ;;
  *) echo "kind must be prd, slice, plan, hotfix or review" >&2; exit 1 ;;
esac
# A repo with no stack hooks (Risa's own) has no stacks: no slot to lease and
# nothing to bring up, so every worktree there is stackless (RISA-985).
if ((stack)) && ! has_hook stackUp; then
  echo "no stack hooks in the config: $name gets no stack"
  stack=0
fi
dir=$loops/$name
# A rerun (--redo) continues on the existing worktree, after the checks below.
[[ -e $dir && -z ${redo:-} ]] && { echo "$dir already exists" >&2; exit 1; }
git -C "$main" rev-parse --verify --quiet "$base" >/dev/null || { echo "no branch $base" >&2; exit 1; }

# The drain (scheduling/drain-rules.ts): no new slice worktree near or past a usage limit, but while
# draining the allowance's topic (dispatch --allow) still makes them. A reading
# that can't be had never refuses (watching never hurts the work).
if [[ $kind == slice ]]; then
  # Judged by the drain of the CLI the slice runs on (sessions/agent-cli.ts); one that can't be
  # known (a machine config that can't be read: its line first) refuses the slice. Both read
  # in the start's probe (slice_probe).
  if [[ -n $cli_failed ]]; then
    echo "$cli_failed" >&2
    echo "refused: slice $topic-$n: its CLI is unknown" >&2
    exit 1
  fi
  if [[ -n $drain_why ]]; then echo "refused: slice $topic-$n: $drain_why" >&2; exit 1; fi
fi

# A Sonnet slice's rerun on Opus (RISA-2117), once the checks above passed:
# slice-front.ts redo readies it (the attempt tagged, the rerun logged; nothing
# reverted, its worktree and branch kept), then the Opus rerun continues on the kept
# worktree (RISA-2851): the --continue path's start where that path starts one, else
# the worktree's ready lines for the orchestrator's agent; never a second worktree.
# With no worktree, the slice starts below on opus (the kept branch checked out, or
# a cut from prd/<topic>). A slice it has nothing to rerun for (an Opus one, or one
# already rerun) stops here, changing nothing.
if [[ $kind == slice && -n $redo ]]; then
  redo_rc=0
  # A side's slice (--plan-file, its plan the home's) reads its planned model from that plan.
  redo_plan=()
  [[ -z $plan_file ]] || redo_plan=(--plan "$plan_file")
  (cd "$main" && node "$slice_session" redo "$topic" "$n" "$redo" ${redo_plan[@]+"${redo_plan[@]}"}) || redo_rc=$?
  ((redo_rc == 3)) && exit 0
  ((redo_rc == 0)) || exit 1
  rerun=$(rerun_model)
  model=${rerun:-$model}
  if [[ -e $dir ]]; then
    if [[ -z ${RISA_CROSS_HOME:-} ]] && headless_here; then
      slice_slot_wait
      waited=""
      for w in ${slice_waits[@]+"${slice_waits[@]}"}; do waited+="${waited:+, }$w"; done
      RISA_SLICE_WAITED=$waited RISA_SLICE_ITEMS=$sr_dir/items.json node "$slice_session" start "$topic" "$n" --continue || slice_start_failed $?
      exit 0
    fi
    test_facts=""
    if has_hook testDb; then
      test_facts=$(stack_hook testDb use "$name") || die "test database setup failed for $name"
    fi
    prd=$(tool_command prd)
    echo
    echo "Worktree $name ready (kept from its sonnet attempt, tag sonnet-attempt/$topic/$n) at $dir on $branch"
    echo "  checks       pnpm check; integration tests use $(fact summary "$test_facts")"
    echo "  a stack      $prd stack up   (dev server, browser checks), $prd stack down when done"
    echo "  model        spawn its agent on $model (the rerun's)"
    [[ -z ${RISA_CROSS_HOME:-} ]] ||
      echo "  risa         $RISA_CROSS_HOME/bin/risa (the topic's Risa; plain risa runs the pinned release)"
    exit 0
  fi
fi

# The slice budget's wait (slice_slot_wait, above): a new slice's, before its worktree.
[[ $kind != slice ]] || slice_slot_wait

# The load gate (queueing/load-gate.ts) at a slice start: no wait by default (RISA-4052).
# What a start does is light: a worktree, an install from the store, a prompt, an agent
# whose first turns read. The load that matters is its checks', and they wait at their
# own lease; the slice budget (above) holds the count. A wait here only made each start
# of a wave late: eight in a row on a load of 24-71 waited up to 150 s each, 20 minutes
# in all. So a busy load is read once and named; RISA_SLICE_LOAD_WAIT (seconds, 0 by
# default) turns a bounded wait back on, at most one trend window (RISA_LOAD_TREND, or
# RISA_LOAD_WAIT when lower; RISA-3314). A PRD started by hand only warns.
if [[ $kind == slice ]]; then
  load_max=${RISA_SLICE_LOAD_WAIT:-0}
  [[ $load_max =~ ^[0-9]+$ ]] || load_max=0
  trend_max=${RISA_LOAD_TREND:-150}
  [[ $trend_max =~ ^[0-9]+$ && $trend_max -gt 0 ]] || trend_max=150
  ((load_max <= trend_max)) || load_max=$trend_max
  [[ ! ${RISA_LOAD_WAIT:-} =~ ^[0-9]+$ ]] || ((RISA_LOAD_WAIT >= load_max)) || load_max=$RISA_LOAD_WAIT
  if ((load_max > 0)); then
    load_wait_tick=slice_claim_tick RISA_LOAD_LANE=light RISA_LOAD_WAIT=$load_max load_gate_wait "slice $topic-$n"
    ((load_waited == 0)) || slice_waits+=("${load_waited}s for the load")
  elif [[ ${RISA_LOAD_GATE:-} != off && ${RISA_LEASES:-} != off ]]; then
    read -r gstate gload gthr _ <<< "$(RISA_LOAD_LANE=light load_gate)"
    [[ $gstate != busy ]] ||
      echo "The machine is busy (5-minute load $gload, over $gthr): starting slice $topic-$n without waiting; its checks wait for the load at their own lease (RISA_SLICE_LOAD_WAIT=0)."
  fi
elif [[ $kind == prd ]]; then
  read -r gstate gload gthr _ <<< "$(load_gate)"
  [[ $gstate != busy ]] ||
    echo "Warning: the machine is busy (5-minute load $gload, over $gthr); starting $name anyway. Its checks will wait for the load."
fi

if ((stack)); then
  require_disk "a new stack for $name"
  lease_free_slot "$name" "$slot"
  # Give the slot back if anything fails before the worktree exists.
  trap '[[ -d $dir ]] || release_slot "$name"' ERR
fi

# A store topic's planner (RISA-1280): with inbox.planning on, a topic whose plans are
# the store's (planning/door.ts planHome) or in neither place (the pull below makes it a
# new store topic) gets a checkout detached at the trunk tip, and no plan/ branch: its
# plans are saved to the store, and a branch is made there (`git switch -c`) only to
# change area docs. A topic the trunk holds the PRD or plan of stays on its plan/
# branch, as does an existing plan/ branch (resumed as before). A store that can't be
# read leaves the branch.
plan_detached=""
if [[ $kind == plan && $(config_get inbox.planning 2>/dev/null || true) == true ]] &&
  ! git -C "$main" show-ref --verify --quiet "refs/heads/$branch"; then
  plans_dir=$(config_get paths.plans)
  in_repo=""
  for ref in "origin/$trunk" "$base"; do
    for k in plan prd; do
      git -C "$main" cat-file -e "$ref:$plans_dir/$topic-$k.md" 2>/dev/null && in_repo=1
    done
  done
  if [[ -z $in_repo ]]; then
    plan_detached=1
  else
    home=$(
      # shellcheck source=backlog-config.sh
      source "$loops_lib_dir/backlog-config.sh"
      backlog_config "$loops_lib_dir/.." || exit 2
      # The topic first: a module path as the first argument runs config.ts's own
      # command (its isMain reads argv[1]).
      cd "$main" && node --input-type=module -e '
        const [topic, configMod, homeMod] = process.argv.slice(1);
        const { loadConfig } = await import(configMod);
        const { planHome } = await import(homeMod);
        console.log(planHome(loadConfig().config, topic));
      ' "$topic" "$loops_lib_dir/config/config.ts" "$loops_lib_dir/planning/door.ts" 2>/dev/null
    ) || home=""
    [[ $home != store ]] || plan_detached=1
  fi
fi

progress "making the worktree $dir"
if [[ -n $plan_detached ]]; then
  git -C "$main" worktree add --detach "$dir" "$base"
elif git -C "$main" show-ref --verify --quiet "refs/heads/$branch"; then
  if [[ $kind == hotfix ]]; then
    # A failed earlier open can leave hotfix/<name> on an old base (RISA-2197): with
    # nothing of its own it moves to the base; with commits of its own it stays, and
    # the line says how far behind it is. Slices, plans and reviews resume as before.
    hf_ahead=$(git -C "$main" rev-list --count "$base..$branch")
    hf_behind=$(git -C "$main" rev-list --count "$branch..$base")
    if ((hf_behind > 0 && hf_ahead == 0)); then
      git -C "$main" branch -f "$branch" "$base" ||
        { echo "could not move $branch to $base" >&2; exit 1; }
      echo "$branch was $hf_behind commit(s) behind $base with nothing of its own: moved to $base"
      hf_moved=1
    elif ((hf_behind > 0)); then
      echo "$branch has $hf_ahead commit(s) of its own and is $hf_behind commit(s) behind $base: kept as is; its land will merge $base"
    fi
  fi
  [[ -n ${hf_moved:-} ]] || echo "branch $branch exists: checking it out (base $base ignored)"
  git -C "$main" worktree add "$dir" "$branch"
else
  # A side's slice (--plan-file) reads the caller's plan, so its forward waits until here.
  [[ $kind != slice || -z $plan_file ]] || forward_prd_base
  git -C "$main" worktree add -b "$branch" "$dir" "$base"
fi
# The run log (landing/run-log.ts): a slice's start, for the metrics command. Never fails.
[[ $kind != slice ]] || run_log slice-start "name=$name" "branch=$branch" "slice:=$n" "base=$base"
cd "$dir"
# A store topic's slice: the store's plan and PRD into the worktree (`plans pull`,
# excluded from git), so its prompt, fields and check hook read them as a repo plan's.
# A failed pull warns and the cut goes on.
# A PRD or plan worktree, with inbox.planning on: `plans pull` too, so an orchestrator
# reads and keeps a store topic's plan there; a plan worktree's pull is `--new`, so a
# topic in neither the store nor the repo starts as an empty store copy that `plans
# save` writes to the store. A standing fixes topic (`fixes-*`, no planning phase)
# pulls `--new` in its prd worktree too (RISA-1233): a new one gets the fixes plan
# skeleton (plan-copy.ts), saved to the store here in one store commit, so `plans
# status` reads saved and the prompt's store line shows. A repo topic pulls nothing. A
# failed pull or save warns, as a slice's pull does. Without the setting, no pull.
pull_opts=() pull_failed=""
if [[ $kind == prd || $kind == plan ]] && [[ $(config_get inbox.planning 2>/dev/null || true) == true ]]; then
  plan_from_store=1
  [[ $kind == prd && $topic != fixes-* ]] || pull_opts+=(--new)
fi
if ((plan_from_store)); then
  # A slice's pull takes the copy its start's read fetched (loops/commands/start-read.ts, RISA-4554).
  pull_cmd=(backlog_run plans pull "$topic" --dir "$dir" ${pull_opts[@]+"${pull_opts[@]}"})
  [[ $kind != slice ]] || pull_cmd=(backlog_node start-read.ts pull "$topic" --dir "$dir")
  if pulled=$("${pull_cmd[@]}"); then
    printf '%s\n' "$pulled"
    if [[ $kind == prd && $pulled == "new store topic: $topic "* ]]; then
      backlog_run plans save "$topic" --dir "$dir" -m "docs($topic): start the fixes plan" ||
        echo "Warning: plans save $topic failed: $dir's skeleton plan is unsaved (risa backlog plans save $topic there)" >&2
    fi
  else
    pull_failed=1
    [[ -z $pulled ]] || printf '%s\n' "$pulled"
    echo "Warning: plans pull $topic failed: $dir has no copy of the store's plan (risa backlog plans pull $topic there)" >&2
  fi
fi
# A plan worktree, with inbox.planning on: the store's preferences too (`prefs pull`,
# excluded from git), so a rule the planner writes there is kept with `prefs save`.
# The repo home pulls nothing; a failed pull warns, as the plan's does.
if [[ $kind == plan ]] && ((plan_from_store)); then
  if pulled=$(backlog_run prefs pull --dir "$dir"); then
    printf '%s\n' "$pulled"
  else
    [[ -z $pulled ]] || printf '%s\n' "$pulled"
    echo "Warning: prefs pull failed: $dir has no copy of the store's preferences (risa backlog prefs pull there)" >&2
  fi
fi
# The builder by default (RISA-4691): whether this start marks the row (its FLAGS, comma-separated,
# or -) `builder`, by commands/builder-default.ts: 0 to mark, why in builder_why. A plan or a config
# that can't be read marks nothing, with one warning, and the start goes on.
builder_why=""
builder_asked() {
  local out
  if [[ -n $pull_failed ]]; then
    echo "Warning: $topic's row isn't marked builder: its plan couldn't be read (by hand: risa backlog prd set $topic flags+=builder)" >&2
    return 1
  fi
  out=$(node "$loops_lib_dir/commands/builder-default.ts" "$kind" "$topic" "$main" "$1" \
    "$dir/$(config_get paths.plans)/$topic-plan.md") || {
    echo "Warning: $topic's row isn't marked builder: that couldn't be decided (by hand: risa backlog prd set $topic flags+=builder)" >&2
    return 1
  }
  [[ $out == "mark "* ]] || return 1
  builder_why=${out#mark }
}
builder_said() {
  echo "$topic: one builder builds it ($builder_why); to keep it on slices: risa backlog prd set $topic flags-=builder flags+=slices"
}
# The row's flags, comma-separated, - for none; nothing with no row. Nothing and 1, the read's
# error on stderr, when the registry can't be read (a hub that is down).
read_row_flags() {
  local out err rc=0
  err=$(mktemp "${TMPDIR:-/tmp}/risa-row-flags.XXXXXX") || return 1
  out=$(cd "$main" && backlog_run prd show "$topic" --json 2>"$err") || rc=$?
  if ((rc != 0)) && ! grep -q "no PRD row" "$err"; then
    cat "$err" >&2
    rm -f "$err"
    return 1
  fi
  rm -f "$err"
  ((rc == 0)) || return 0
  node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>{try{console.log(JSON.parse(s).flags.join(",")||"-")}catch(e){console.error(`prd show: ${e.message}`);process.exitCode=1}})' <<<"$out"
}
# A planner's start (RISA-1280): its row gets the `draft` flag (added with it when there
# is none), so the pick never starts a plan being written, and the draft's start is
# stamped beside the skeptic records (commands/plan-finish-front.ts --start), so only a plan skeptic
# verdict made since counts at its finish. A row already `draft` (a reopened planner)
# keeps its stamp, so its predecessor's verdict still counts; a `standing` row (and a
# fixes-* topic) has no planning phase and is left as it is. A failed write warns.
if [[ $kind == plan && $topic != fixes-* ]]; then
  row_flags=$(read_row_flags) || row_flags=""
  draft_set="" and_builder=""
  [[ ,$row_flags, == *,standing,* ]] || ! builder_asked "${row_flags:--}" || and_builder=,builder
  case ",$row_flags," in
    *,standing,*) ;;
    *,draft,*)
      [[ -z $and_builder ]] || (cd "$main" && backlog_run prd set "$topic" flags+=builder >/dev/null) || {
        and_builder=""
        echo "Warning: couldn't mark $topic builder in the PRD registry (risa backlog prd set $topic flags+=builder)" >&2
      }
      ;;
    ,,) (cd "$main" && backlog_run prd add "$topic" "flags=draft$and_builder" >/dev/null) && draft_set=1 ;;
    *) (cd "$main" && backlog_run prd set "$topic" "flags+=draft$and_builder" >/dev/null) && draft_set=1 ;;
  esac
  if [[ -n $draft_set ]]; then
    echo "$topic: a draft in the PRD registry (risa land $plan_prefix$topic finishes it)"
    (cd "$main" && node "$loops_lib_dir/commands/plan-finish-front.ts" --start "$topic") ||
      echo "Warning: couldn't stamp $topic's draft start (node loops/commands/plan-finish-front.ts --start $topic)" >&2
  elif [[ ,$row_flags, == *,draft,* ]]; then
    echo "$topic: already a draft in the PRD registry (a reopened planner)"
  elif [[ ,$row_flags, != *,standing,* ]]; then
    and_builder=""
    echo "Warning: couldn't flag $topic draft in the PRD registry (risa backlog prd set $topic flags+=draft)" >&2
  fi
  [[ -z $and_builder ]] || builder_said
fi
# A standing topic's fresh worktree: no planner marks its row, so its own start does (RISA-4691).
# Another project's side of a topic is its home's to mark.
if [[ $kind == prd && -z ${RISA_CROSS_HOME:-} ]]; then
  row_flags=$(read_row_flags) || {
    row_flags=""
    echo "Warning: $topic's row couldn't be read: if it is a fix topic, this run isn't marked builder (by hand: risa backlog prd set $topic flags+=builder)" >&2
  }
  if [[ ,$row_flags, == *,standing,* ]] && builder_asked "$row_flags"; then
    if (cd "$main" && backlog_run prd set "$topic" flags+=builder >/dev/null); then
      builder_said
    else
      echo "Warning: couldn't mark $topic builder in the PRD registry (risa backlog prd set $topic flags+=builder)" >&2
    fi
  fi
fi
# The protection hooks (the config's hooksInstall: core.hooksPath, shared by every
# worktree, here).
if project_command hooksInstall >/dev/null 2>&1; then run_project hooksInstall; fi

# The stackless env (.env.loop) first, stack or not, so a failed install leaves
# a worktree without a stack, its slot given back, that a later stack up can take.
# A repo with no stack hooks has neither step (RISA-973).
if has_hook stackDown; then
  stack_hook stackDown "$dir" --base "$base" >/dev/null || die "stackless env failed for $name"
fi
# Integration tests use this worktree's own test database (the testDb hook),
# stack or not; it's created on the first run.
test_facts=""
if has_hook testDb; then
  test_facts=$(stack_hook testDb use "$name") || die "test database setup failed for $name"
fi

use_node
progress "installing (the config's install command)"
run_project install || {
  ((stack)) && release_slot "$name"
  die "install failed for $name (it stays a worktree without a stack)"
}

prd=$(tool_command prd)
on_what="on $branch (from $base)"
[[ -z $plan_detached ]] || on_what="detached at $base (no branch: git switch -c $branch there only to change area docs)"
if ((stack)); then
  # The hook writes the stack's env files, starts it, migrates and seeds; the
  # slot lease is ours to give back when it fails.
  progress "bringing up the stack (slot $slot)"
  facts=$(stack_hook stackUp "$dir" --slot "$slot" --base "$base") || {
    release_slot "$name"
    die "stack up failed for $name (it stays a worktree without a stack; $prd stack up $name tries again)"
  }
  echo
  echo "Worktree $name ready (slot $slot) at $dir $on_what"
  echo "  dev server   $prd serve      → $(fact url "$facts")"
  echo "  $(fact summary "$facts") (project $(fact project "$facts"))"
  echo "  tests        pnpm test:integration → $(fact summary "$test_facts")"
  echo "  browser      $prd browser --changed   (or one check: $prd browser <check>)"
else
  echo
  echo "Worktree $name ready (no stack) at $dir $on_what"
  echo "  checks       pnpm check; integration tests use $(fact summary "$test_facts")"
  [[ $kind == review ]] || echo "  a stack      $prd stack up   (dev server, browser checks), $prd stack down when done"
fi
[[ $kind != slice ]] || echo "  model        spawn its agent on $model (the plan's Model field)"
[[ $kind != slice || -z ${RISA_CROSS_HOME:-} ]] ||
  echo "  risa         $RISA_CROSS_HOME/bin/risa (the topic's Risa; plain risa runs the pinned release)"
# A headless slice (RISA-912): its own session, when the machine lists `slice`.
if [[ $kind == slice && -z ${RISA_CROSS_HOME:-} ]] && headless_here; then
  start_opts=()
  ((continuing)) && start_opts+=(--continue)
  waited=""
  for w in ${slice_waits[@]+"${slice_waits[@]}"}; do waited+="${waited:+, }$w"; done
  progress "starting the headless session"
  RISA_SLICE_WAITED=$waited RISA_SLICE_ITEMS=$sr_dir/items.json node "$slice_session" start "$topic" "$n" ${start_opts[@]+"${start_opts[@]}"} || slice_start_failed $?
fi
if [[ $kind == prd && -z ${RISA_CROSS_HOME:-} ]]; then
  echo
  echo "Start its orchestrator in a new terminal:"
  # Its row's flags may name the model (builder-fable, RISA-5141); an unread row has none.
  flags_json='[]'
  [[ -z $row_flags || $row_flags == - ]] || flags_json="[\"${row_flags//,/\",\"}\"]"
  model=$(node "$loops_lib_dir/roles/role.ts" prd --when open --flags "$flags_json") || die "couldn't read an orchestrator's model (roles/role.ts)"
  echo "  cd $dir && $loops_lib_dir/sessions/session.sh prd-$topic -- --model $(fact model_claude "$model") --remote-control prd-$topic \"\$($loops_lib_dir/prompt.sh orchestrator $topic)\""
fi
