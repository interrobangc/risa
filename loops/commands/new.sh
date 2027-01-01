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
# A planner's start, and a standing or fixes-* topic's prd worktree, mark the row `builder` unless the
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
# The rules are build's (build/new-rules.ts, new-start.ts, slot-wait.ts), asked through one front
# (commands/new-front.ts, which says what each word answers): this file sequences. ask WORD ARG… runs a
# word and takes its `key=value` answer from fd 3; the lines for the user pass as they come. Any ending
# but 0 is the front's own, said by it, and ends this with it; an answer cut short is no answer.
front=$(dirname "$0")/new-front.ts
ask() {
  local rc=0 line
  answered=()
  { answer=$(node "$front" "$@" 3>&1 >&4 4>&-); } 4>&1 || rc=$?
  ((rc == 0)) || exit "$rc"
  while IFS= read -r line; do answered+=("$line"); done <<<"$answer"
}
# told KEY → the answer's value for KEY (its last), nothing when it has none.
told() {
  local line value=""
  for line in ${answered[@]+"${answered[@]}"}; do [[ $line != "$1="* ]] || value=${line#*=}; done
  printf '%s' "$value"
}
# whole WORD → dies unless the answer came whole.
whole() { [[ $(told checked) == 1 ]] || die "new: new-front.ts $1 ended without its whole answer; nothing was made"; }
asked=(--main "$main" --loops "$loops" --kind "$kind" --topic "$topic" --trunk "$trunk"
  --prefixes "$prd_prefix $slice_prefix $plan_prefix $hotfix_prefix" --prd-cmd "$prd_cmd"
  --project "$project_name" --plans "$(config_get paths.plans)" --self "$(config_get tool.self 2>/dev/null || true)")
[[ $(config_get inbox.planning 2>/dev/null || true) != true ]] || asked+=(--planning 1)
! has_hook stackUp || asked+=(--stack-hook 1)
[[ -z $base ]] || asked+=(--base "$base")
[[ -z $stack ]] || asked+=(--stack "$stack")
[[ -z $plan_file ]] || asked+=(--plan-file "$plan_file")
[[ -z $slot ]] || asked+=(--slot "$slot")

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
  local waited
  sb_queue=$queue
  # The claim (if any) at this start's end: held on until the slice is live when it ended
  # well, given back when it failed (RISA-2913).
  trap 'if (($? == 0 && claim_failed == 0)); then slice_claim keep; else slice_claim release; fi; start_read_drop' EXIT
  # The wait itself (build's waitAtStart): its lines, and this start's file among the waiting starts,
  # named for this script's pid.
  ask wait --main "$main" --loops "$loops" --topic "$topic" --n "$n" --queue "$sb_queue" --pid $$
  whole wait
  sb_claimed=$SECONDS
  waited=$(told waited)
  [[ -z $(told said) ]] || slice_waits+=("${waited}s for a slice slot")
  slice_wait_max=$(told max)
  # This start has waited for its slot (RISA-3527): the --continue prompt slice-front.ts runs
  # next waits no second time. Its own reading there may differ (a claim spent by another start
  # of the slice since this one took it), and its wait would hold the start for minutes more.
  export RISA_SLICE_SLOT_HELD=1
  # Over the load's ceiling no slice starts, whatever slots are free (RISA-6117): nine of a wave
  # took a machine of 10 cores to a load of 527. As long as for a slot, then it goes ahead.
  if [[ ${RISA_LOAD_GATE:-} != off && ${RISA_LEASES:-} != off ]]; then
    slice_load=$(RISA_LOAD_LANE=light load_gate)
    slice_ceiling_wait
  fi
  # What was read before either wait may have changed in it.
  [[ -z $sr_dir ]] || { [[ -z $(told said) ]] && [[ -z $load_wait_on ]]; } || start_read
}
# slice_ceiling_wait: the start's wait while the load is over the ceiling; one that goes ahead over it is reported.
slice_ceiling_wait() {
  load_wait_tick=slice_claim_tick load_ceiling_wait "slice $topic-$n" "$slice_wait_max" "$slice_load"
  ((load_waited == 0)) || slice_waits+=("${load_waited}s for the load${load_gave_up:+, still over the most anything starts on}")
  [[ -z $load_gave_up ]] || start_over_told slice "$topic-$n: $load_gave_up"
}

# Every refusal before the worktree, in the order they have always been checked (build's newFirst): the
# topic's name, --restart and --continue on another kind, the PRD cap, a slice's number and words; then,
# for all but a slice, a stack with no stack hooks, a folder that is there and a base git doesn't know.
[[ $kind != prd ]] || asked+=(--prd-count "$(prd_count)" --max-prds "$max_prds" --max-from "$max_prds_from")
before=()
((!restart)) || before+=(--restart 1)
((!continuing)) || before+=(--continue 1)
ask first "${asked[@]}" ${before[@]+"${before[@]}"} -- "${@:3}"
# The shell's own words for a word that is missing.
case $(told say) in
  n) n=${3:?slice number} ;;
  redo) set --; : "${2:?--redo check-failed-twice, code-blocker or stepped-up}" ;;
esac
whole first
if [[ $kind == slice ]]; then
  n=$(told n) redo=$(told redo) queue=$(told queue)
  [[ -z $(told restart) ]] || restart=1
  [[ -z $(told continuing) ]] || continuing=1
  slice_session=$(dirname "$0")/slice-front.ts
  # Slice N's rerun model (build/redo-log.ts), or nothing; a failed read stops the start.
  # A new start reads it in its probe; a rerun reads it again once readied.
  rerun_model() {
    node "$(dirname "$0")/../build/redo-log.ts" model "$main" "$topic" "$n" ||
      die "couldn't read slice $topic-$n's rerun model (build/redo-log.ts model)"
  }
  # A headless slice's session on an existing worktree: --restart, or --continue (build's restartChoice).
  # Either takes a slot as a new slice does (RISA-2779): one already holding its slot keeps it at once;
  # one holding none waits for one.
  case $(told do) in
    restart)
      # The session to stop is one that ran as this command began: another that came up since,
      # during its checks or its wait (a rotation's), is left alone (RISA-3511). This pid's start is
      # the command's own: bin/risa, the launch and the front door each exec the next, down to here.
      slice_slot_wait
      restart_rc=0
      node "$slice_session" restart "$topic" "$n" --begun-by $$ || restart_rc=$?
      exit "$restart_rc"
      ;;
    continue)
      slice_slot_wait
      node "$slice_session" start "$topic" "$n" --continue || slice_start_failed $?
      exit 0
      ;;
  esac
  # The rest of a slice's refusals, once its backlog is read (build's newSlice): a topic flagged replan
  # (RISA-998, RISA-3565), its behind base's forward before the plan is read (RISA-3860), the plan and its
  # section (RISA-1015), the start's probe (commands/slice-probe-front.ts, RISA-4060) and the plan's
  # fields, its side, its rerun's model, then the folder, the base and the drain.
  trap start_read_drop EXIT
  start_read
  asked+=(--n "$n" --redo "$redo" --sr "$sr_dir" --allow "$loops/.drain-allow" --usage "$loops/.usage")
  ((!restart)) || asked+=(--restart 1)
  ((!continuing)) || asked+=(--continue 1)
  ask slice "${asked[@]}"
  whole slice
  # The Repo field: a slice in another project (a side) is made there, by this file run from the
  # side's main checkout (landing/cross.ts finds and names it), and this run ends with its status.
  if [[ $(told do) == side ]]; then
    side_main=$(told side_main) side_config=$(told side_config) side_topic=$(told side_topic)
    side_env=(env -u TRUNK -u RISA_MAIN "RISA_CONFIG=$side_config" "RISA_CONFIG_FOUND=$side_config"
      "RISA_CROSS_HOME=$loops/$topic")
    side_opts=() side_redo=()
    for line in "${answered[@]}"; do
      case $line in
        side_opt=*) side_opts+=("${line#*=}") ;;
        side_redo=*) side_redo+=("${line#*=}") ;;
      esac
    done
    if [[ -n $(told side_prd) ]]; then
      (cd "$side_main" && "${side_env[@]}" bash "$loops_lib_dir/commands/new.sh" prd "$side_topic") || exit $?
      node "$loops_lib_dir/landing/cross.ts" mark "$project_name" "$topic" --main "$side_main" --home-main "$main" >/dev/null
    fi
    side_plan=$(mktemp "${TMPDIR:-/tmp}/risa-side-plan.XXXXXX")
    cat "$(told side_plan)" >"$side_plan"
    side_rc=0
    # A rerun (--redo) is the side's (RISA-2877): its slice branch, worktree and rerun log
    # are there, so the side clears the way and starts the slice on the rerun's model.
    (cd "$side_main" && "${side_env[@]}" bash "$loops_lib_dir/commands/new.sh" --plan-file "$side_plan" \
      ${side_opts[@]+"${side_opts[@]}"} slice "$side_topic" "$n" ${side_redo[@]+"${side_redo[@]}"}) || side_rc=$?
    rm -f "$side_plan"
    exit "$side_rc"
  fi
  model=$(told model) headless=$(told headless) headless_warn=$(told headless_warn)
  [[ -z $(told from_store) ]] || plan_from_store=1
  # Whether this machine starts slices headless (the probe's slice-front.ts enabled).
  headless_here() {
    [[ -z $headless_warn ]] || echo "$headless_warn" >&2
    [[ $headless == yes ]]
  }
fi
name=$(told name) branch=$(told branch) base=$(told base) stack=$(told stack) plan_detached=$(told detached)
dir=$loops/$name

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
# in all. So a busy load is read once and named, unless it is over the ceiling, which
# slice_slot_wait waited on; RISA_SLICE_LOAD_WAIT (seconds, 0 by
# default) turns a bounded wait back on, at most one trend window (RISA_LOAD_TREND, or
# RISA_LOAD_WAIT when lower; RISA-3314). A PRD started by hand only warns.
if [[ $kind == slice ]]; then
  load_max=${RISA_SLICE_LOAD_WAIT:-0}
  [[ $load_max =~ ^[0-9]+$ ]] || load_max=0
  trend_max=${RISA_LOAD_TREND:-150}
  [[ $trend_max =~ ^[0-9]+$ && $trend_max -gt 0 ]] || trend_max=150
  ((load_max <= trend_max)) || load_max=$trend_max
  [[ ! ${RISA_LOAD_WAIT:-} =~ ^[0-9]+$ ]] || ((RISA_LOAD_WAIT >= load_max)) || load_max=$RISA_LOAD_WAIT
  if [[ -n $load_wait_on ]]; then
    : # Let go over the ceiling, or after it, in its turn: it waits no second time.
  elif ((load_max > 0)); then
    load_wait_tick=slice_claim_tick RISA_LOAD_LANE=light RISA_LOAD_WAIT=$load_max load_gate_wait "slice $topic-$n"
    ((load_waited == 0)) || slice_waits+=("${load_waited}s for the load")
    # That wait may have ended on a load still rising.
    if [[ -n ${slice_load-} && -n $load_wait_on ]]; then
      slice_ceiling_wait
      [[ -z $sr_dir ]] || start_read
    fi
  elif [[ ${RISA_LOAD_GATE:-} != off && ${RISA_LEASES:-} != off ]]; then
    read -r gstate gload gthr _ <<< "$slice_load"
    [[ $gstate != busy ]] ||
      echo "The machine is busy (5-minute load $gload, over $gthr): starting slice $topic-$n without waiting; its checks wait for the load at their own lease (RISA_SLICE_LOAD_WAIT=0)."
  fi
elif [[ $kind == prd ]]; then
  read -r gstate gload gthr _ <<< "$(load_gate)"
  [[ $gstate != busy ]] ||
    echo "Warning: the machine is busy (5-minute load $gload, over $gthr); starting $name anyway. Its checks will wait for the load."
fi

# The stack's slot (commands/slot-front.ts, build's freeSlot): slot_free leases $slot, or the lowest free one,
# for $name and sets it; slot_back gives it back. 10 is the front's refusal, said by it; any other ending but 0
# is its failure, never an answer.
slots_bin=$loops_lib_dir/commands/slot-front.ts
slot_free() {
  local rc=0 told
  { told=$(node "$slots_bin" free "$loops" "$name" "$prd_cmd" ${slot:+"$slot"} 3>&1 >&4 4>&- </dev/null); } 4>&1 || rc=$?
  ((rc != 10)) || exit 1
  ((rc == 0)) && [[ $told == slot=* ]] || die "slot-front.ts free $name: failed (exit $rc)"
  slot=${told#slot=}
}
slot_back() {
  node "$slots_bin" release "$loops" "$name" </dev/null || die "slot-front.ts release $name: failed (exit $?)"
}
if ((stack)); then
  require_disk "a new stack for $name"
  slot_free
  # Give the slot back if anything fails before the worktree exists.
  trap '[[ -d $dir ]] || slot_back' ERR
fi

# A store topic's planner (RISA-1280): with inbox.planning on, a topic whose plans are
# the store's (planning/door.ts planHome) or in neither place (the pull below makes it a
# new store topic) gets a checkout detached at the trunk tip, and no plan/ branch: its
# plans are saved to the store, and a branch is made there (`git switch -c`) only to
# change area docs. A topic the trunk holds the PRD or plan of stays on its plan/
# branch, as does an existing plan/ branch (resumed as before). A store that can't be
# read leaves the branch.
plan_ask=(--name "$name" --dir "$dir" --branch "$branch" --base "$base")
if [[ $plan_detached == ask ]]; then
  plan_detached=$(
    # shellcheck source=backlog-config.sh
    source "$loops_lib_dir/backlog-config.sh"
    backlog_config "$loops_lib_dir/.." || exit 2
    cd "$main" && node "$front" plan-home "$topic" 2>/dev/null
  ) || plan_detached=""
fi
[[ -z $plan_detached ]] || plan_ask+=(--detached 1)
[[ $kind != slice ]] || plan_ask+=(--n "$n")

progress "making the worktree $dir"
# The worktree's adding (build's worktreeAdd): detached for a store topic's planner; a branch that is there
# checked out, a hotfix's on an old base with nothing of its own moved to the base first (RISA-2197); else
# cut from its base, a side's slice (--plan-file) forwarding its behind base only here. Then a slice's
# start in the run log (landing/run-log.ts), for the metrics command.
node "$front" add --main "$main" --loops "$loops" --kind "$kind" --topic "$topic" --trunk "$trunk" \
  --prefixes "$prd_prefix $slice_prefix $plan_prefix $hotfix_prefix" --prd-cmd "$prd_cmd" \
  ${plan_file:+--plan-file "$plan_file"} ${base_opt:+--base-opt "$base_opt"} "${plan_ask[@]}"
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
# status` reads saved and the prompt's store line shows. Any other repo topic pulls nothing. A
# failed pull or save warns, as a slice's pull does. Without the setting, no pull.
pull_opts=() pull_failed=""
if [[ $kind == prd || $kind == plan ]] && [[ $(config_get inbox.planning 2>/dev/null || true) == true ]]; then
  plan_from_store=1
  [[ $kind == prd && $topic != fixes-* ]] || pull_opts+=(--new)
fi
# Without that setting, a new fixes topic's plan is the repo's: the same skeleton, or its builder has no plan to
# read (RISA-6003). It is committed on its branch only once the row is marked, below: a branch with a commit of its
# own reads as work an orchestrator began. One that has its plan pulls nothing, silently.
seeded=""
if [[ $kind == prd && $topic == fixes-* ]] && ((!plan_from_store)); then
  plan_rel="$(config_get paths.plans)/$topic-plan.md"
  if [[ ! -e $dir/$plan_rel ]]; then
    if backlog_run plans pull "$topic" --dir "$dir" --new && [[ -e $dir/$plan_rel ]]; then
      seeded=$plan_rel
    else
      pull_failed=1
      echo "Warning: $topic has no plan and none could be started (risa backlog plans pull $topic --new in $dir)" >&2
    fi
  fi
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
# Marks a row that is there, saying so; a failed write warns.
mark_builder() {
  if (cd "$main" && backlog_run prd set "$topic" flags+=builder >/dev/null); then
    builder_said
  else
    echo "Warning: couldn't mark $topic builder in the PRD registry (risa backlog prd set $topic flags+=builder)" >&2
  fi
}
# Takes the row's mark for one machine off (`on-<machine>`, RISA-6299): the topic is started, and the mark would hold
# its next start to that machine. A failed write warns.
unmark_machine() {
  [[ ,$row_flags, =~ ,(on-[^,]+), ]] || return 0
  local kept=${BASH_REMATCH[1]}
  (cd "$main" && backlog_run prd set "$topic" "flags-=$kept" >/dev/null) ||
    echo "Warning: couldn't take $kept off $topic's row (risa backlog prd set $topic flags-=$kept)" >&2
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
  node "$front" row-flags <<<"$out"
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
# A fix topic's planner writes no draft, but its plan's shape hangs on the mark as any topic's does
# (RISA-6282). A topic with no row has nothing to mark.
if [[ $kind == plan && $topic == fixes-* ]]; then
  row_flags=$(read_row_flags) || row_flags=""
  if [[ -n $row_flags && ,$row_flags, != *,standing,* ]] && builder_asked "$row_flags"; then mark_builder; fi
fi
# A standing or fixes-* topic's fresh worktree: a planner may never have marked its row, so its own start
# does (RISA-4691, RISA-6282).
# Another project's side of a topic is its home's to mark.
if [[ $kind == prd && -z ${RISA_CROSS_HOME:-} ]]; then
  row_flags=$(read_row_flags) || {
    row_flags=""
    echo "Warning: $topic's row couldn't be read: if it is a fix topic, this run isn't marked builder (by hand: risa backlog prd set $topic flags+=builder)" >&2
  }
  if [[ ,$row_flags, == *,standing,* || ($topic == fixes-* && -n $row_flags) ]] && builder_asked "$row_flags"; then
    mark_builder
  fi
  unmark_machine
fi
if [[ -n $seeded ]]; then
  git -C "$dir" add -- "$seeded" &&
    git -C "$dir" commit -q --no-verify -m "docs($topic): start the fixes plan" -- "$seeded" ||
    echo "Warning: $dir's skeleton plan isn't committed: commit $seeded there" >&2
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
  ((stack)) && slot_back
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
    slot_back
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
  # Its row's flags may name the model (builder-fable, RISA-5141); an unread row's are read again there.
  flags_json=""
  [[ -z $row_flags ]] || flags_json='[]'
  [[ -z $row_flags || $row_flags == - ]] || flags_json="[\"${row_flags//,/\",\"}\"]"
  line=$(node "$loops_lib_dir/commands/start-facts.ts" line "$topic" "$main" ${flags_json:+"$flags_json"}) || die "couldn't tell what $topic's orchestrator runs on (above)"
  echo "  $line"
fi