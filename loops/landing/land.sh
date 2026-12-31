#!/usr/bin/env bash
# Land a PRD, hotfix or planning branch in dev. Run it only on the dev keeper's
# say-so for that landing.
#
#   land.sh <topic> [-m "feat(<topic>): what it adds (B-1, B-2)"] [--tier <t> [--why "<reason>"]] [--fixes B-n,…] [--force] [--no-review] [--skeptic <id>… | --by-user | --order <p-id>] [--local-check <p-id>] [--local] [--hot --by-user|--by-coordinator]
#   land.sh hotfix/<name> --pr|--local [-m "fix(<area>): …"] [--tier <t> [--why "<reason>"]] [--fixes B-n,…] [--force] [--no-review] [--skeptic <id>… | --by-user | --order <p-id>] [--local-check <p-id>] [--hot --by-user|--by-coordinator]
#   land.sh plan/<topic> [-m "docs(<topic>): …"] [--hot --by-user|--by-coordinator]
#   land.sh --resume <branch>   finish or undo a landing cut off midway (below)
#   land.sh --queue             the project's landing queue (below), then exit
#
# Two paths: a prd/ branch, and a hotfix/ one with --pr, lands through its PR on GitHub; a plan/ one, and a
# hotfix/ one with --local, by one merge in the main checkout. This script parses the command, runs the
# phases in order (run-phase.sh) and holds what must outlive them: the exits, the queue's holder, the
# journal's steps and the merge itself. PAGE.md, _A landing, start to end_, says what each phase refuses
# and why, and each phase's program says the rest.
#
# Exits: 0 landed, or nothing to do; 1 refused; 2 a usage or a folder that can't be read; 3 ask the user, or
# the journal; 5 landed with flakes not filed, or a red gate; 75 the hub or a lease.
#
# Test seams: RISA_LAND_KILL_AT=<step> (a throwaway branch only) kills land with SIGKILL just before it
# records that step, as a crash would. RISA_PR_THROWAWAY=1 (a branch with "throwaway" in its name only)
# measures against origin's trunk and stops the PR path before the merge, printing the one it would run.
set -euo pipefail
# shellcheck source=shared/lib.sh
source "$(dirname "$0")/../shared/lib.sh"
# shellcheck source=landing-lib.sh
source "$(dirname "$0")/landing-lib.sh"
# shellcheck source=unsynced.sh
source "$(dirname "$0")/unsynced.sh"
# shellcheck source=run-phase.sh
source "$(dirname "$0")/run-phase.sh"
use_node || true

what="" msg="" force="" path="" noreview="" tier="" why="" fixes=""
local_check="" order="" tierline="" gate_base="" gate_run="" gate_flakes="" to_test_file="" to_test_stem=""
unsynced_line="" unsynced_report="" cross_skipped="" fence_skipped="" code_row="" code_row_why="" codex_why=""
tip_state="" land_syncs=0 synced_report="" gate_reruns=0 rerun_report="" changed="" changed_refs="" land_here=$(cd "$(dirname "$0")" && pwd)
skeptics="" byuser="" skeptic_tip="" verdict_lines="" resume="" journal_at="" head_pushed="" closing="" codex_off="" pr_seen="" pr_head="" pr_tip="" stand_in="" number="" url="" code_gate_read=""
queue_list="" queue_live="" queue_id="" queue_holder="" queue_held="" queue_left="" queue_skipped="" local_only=""
hot="" bycoord="" hot_by="" queue_joined="" land_check=""
queue_cli=$land_here/land-queue-cli.ts
# queue_leave → leave the landing queue, once: the holder ends and the entry goes.
# Called as soon as the merge has succeeded, and from land_log_end on every path out.
queue_leave() {
  [[ -n $queue_id && -z $queue_left ]] || return 0
  queue_left=1
  if [[ -n $queue_holder ]]; then
    kill "$queue_holder" 2> /dev/null || true
    wait "$queue_holder" 2> /dev/null || true
  fi
  # A hub that doesn't answer is tried again (landing/hub-retry.ts); still down, the
  # command's line names the entry and the command that removes it.
  node "$queue_cli" leave --id "$queue_id" > /dev/null ||
    echo "warning: couldn't leave the landing queue (entry $queue_id): its lease drops it" >&2
  return 0
}
# phase_refused → ends the landing on a phase's refusal (run_phase), its cause, first line and
# exit the phase's; nothing on any other answer.
phase_refused() {
  [[ $phase_outcome == refuse ]] || return 0
  refuse_cause=$phase_cause
  refuse_why=$phase_why
  # `said`: its own line, or another, is on stderr already.
  [[ -n ${phase_said:-} ]] || echo "$phase_why" >&2
  exit "$phase_exit"
}
while (($#)); do
  case $1 in
    -m) msg=${2:?-m "subject"}; shift 2 ;;
    --force) force=1; shift ;;
    --tier)
      tier=${2:-}
      [[ -n $tier && $tier != -* ]] || die "--tier needs a tier (none, static, unit, integration, components, full)"
      shift 2 ;;
    --why)
      why=${2:-}
      [[ -n $why && $why != -* ]] || die "--why needs a reason: --why \"<reason>\""
      shift 2 ;;
    --fixes)
      fixes=${2:-}
      [[ $fixes =~ ^$backlog_id_re(,$backlog_id_re)*$ ]] ||
        die "--fixes takes backlog ids: --fixes ${backlog_id_prefix}1,${backlog_id_prefix}2"
      _f="" && IFS=, read -ra _ids <<< "$fixes"
      for _i in "${_ids[@]}"; do _f+="${_f:+,}$(backlog_id_normalize "$_i")"; done
      fixes=$_f && unset _f _i _ids
      shift 2 ;;
    --recheck) die "--recheck is gone: land waits for the CI tier itself (--tier <t>)" ;;
    --pr) path=pr; shift ;;
    --local) path=local; shift ;;
    --no-review) noreview=1; shift ;;
    --skeptic)
      [[ ${2:-} =~ ^s[0-9]+$ ]] || die "--skeptic takes a verdict's id: --skeptic s1"
      skeptics+=" $2"
      shift 2
      # --skeptic s1 s2: every following verdict id is one more (RISA-2562).
      while [[ ${1:-} =~ ^s[0-9]+$ ]]; do skeptics+=" $1"; shift; done ;;
    --by-user) byuser=1; shift ;;
    --order)
      order=${2:-}
      [[ $order =~ ^p[0-9]+$ ]] || die "--order takes the user's order: --order p1 (landing/on-order.ts)"
      shift 2 ;;
    --local-check)
      local_check=${2:-}
      [[ $local_check =~ ^p[0-9]+$ ]] || die "--local-check takes the user's order: --local-check p1 (landing/local-check.ts)"
      shift 2 ;;
    --hot) hot=1; shift ;;
    --by-coordinator) bycoord=1; shift ;;
    --resume) resume=1; shift ;;
    --queue) queue_list=1; shift ;;
    --*) die "unknown option $1" ;;
    *) what=$1; shift ;;
  esac
done
# --queue: the project's landing queue, before any refusal.
if [[ -n $queue_list ]]; then
  queue_rc=0
  node "$queue_cli" list || queue_rc=$?
  exit "$queue_rc"
fi
[[ -n $what ]] || die "which PRD? (${prd_cmd} land <topic>)"
[[ -z $resume || -z $msg$force$path$noreview$tier$why$fixes$skeptics$byuser$hot$bycoord$local_check$order ]] ||
  die "--resume takes only the branch: the journal holds the rest"
case $what in
  "$prd_prefix"* | "$plan_prefix"* | "$hotfix_prefix"*) branch=$what ;;
  *) branch=$prd_prefix$what ;;
esac
topic=${branch#*/}
# --order: past the last review round, on an order of the user's in place of their word (landing/on-order.ts).
if [[ -n $order ]]; then
  [[ -z $byuser$skeptics$force$hot$noreview ]] ||
    die "--order stands for the code review alone: not with --by-user, --skeptic, --force, --no-review or --hot"
  byuser=1
  export RISA_LAND_ORDER=$order
fi
# --by-user alone passes a topic wave's code review (code_gate), and a hotfix's on an order of the user's
# (landing/on-order.ts LAND_ORDER, set by check-and-land or by --order).
[[ -z $byuser || -n $force$noreview$hot || $branch == "$prd_prefix"* || (-n ${RISA_LAND_ORDER:-} && $branch == "$hotfix_prefix"*) ]] ||
  die "--skeptic and --by-user go with --force or --no-review, and --by-user with --hot too"
# home: the branch's worktree, by whose name the records know it. dir and ref: where the landing works and what
# it reads, pushes and merges, a landing's own of check-and-land's or the same two.
home=$(land_dir "$branch")
name=$(basename "$home")
ref=$(landing_ref "$branch") || exit 1
dir=$home
landing_tree=""
[[ $ref == "$branch" ]] || dir=$RISA_LANDING_TREE landing_tree=$RISA_LANDING_TREE
# No further: a phase is told, and the project's own commands (its tests, its hooks) never see it.
export -n RISA_LANDING_TREE
case $branch in
  "$prd_prefix"*)
    if [[ $path == local ]]; then echo "landing $branch locally (--local): the fallback, on the user's word only"
    else path=pr; fi
    ;;
  "$plan_prefix"*) [[ $path != pr ]] || die "a $plan_prefix branch lands locally: drop --pr"; path=local ;;
  "$hotfix_prefix"*)
    if [[ -z $path && -z $resume ]]; then
      run_phase "$land_here/land-preconditions-acts.ts" path --main "$main" --worktree "$home"
      phase_refused
    fi
    ;;
esac
[[ -z $order || $path == pr ]] || die "--order is for the PR path only"
[[ -z $noreview || $path == pr ]] || die "--no-review is for the PR path only"
[[ -z $tier$why$fixes || -z $force ]] || die "--force skips the gate: drop --tier, --why and --fixes"
[[ -z $local_check || (-z $force && $branch != "$plan_prefix"*) ]] ||
  die "--local-check is for a landing the CI gate judges: not with --force, nor for a $plan_prefix branch"
[[ -z $skeptics || -z $byuser ]] || die "--skeptic or --by-user, not both"
[[ -z $skeptics || -n $force$noreview ]] || die "--skeptic and --by-user go with --force or --no-review"
# The hot lane: whose word sends the landing to the front.
[[ -z $hot || -n $byuser$bycoord ]] || die "--hot needs whose word it is: --by-user or --by-coordinator"
[[ -z $bycoord || -n $hot ]] || die "--by-coordinator goes with --hot"
[[ -z $bycoord || -z $byuser ]] || die "--hot is on one word: --by-user or --by-coordinator, not both"
if [[ -n $hot ]]; then
  hot_by=user
  [[ -z $bycoord ]] || hot_by=coordinator
fi
[[ -z $tier$why$fixes || $branch != "$plan_prefix"* ]] || die "a $plan_prefix branch has no check gate: drop --tier, --why and --fixes"
pr_seam "$branch"
# The run log (landing/run-log.ts): this landing's start, and on every exit its end:
# the exit code, whether it merged, and its seconds. It never fails or stops a landing.
# One that ends non-zero without landing is a refusal: land-end carries its cause (refuse_cause, one of
# phase-result.ts's) and why, its first line, 200 characters at most. Every die after the EXIT trap below
# follows a refuse_cause= (land-causes.test.mjs); one before it logs no land-end, and a die inside lib.sh or
# landing-lib.sh and a set -e exit stay other.
landed=false refuse_cause="" refuse_why="" finishing=""
die() {
  refuse_why=${refuse_why:-$*}
  echo "$*" >&2
  exit 1
}
land_log_end() {
  local rc=$?
  trap - EXIT
  # Ended (TERM) while the steps past the merge ran: the journal knows how far they got.
  [[ -z $finishing ]] || journal_at=$(journal_step_left) || true
  # Every path out leaves the landing queue (once; queue_leave).
  queue_leave || true
  # Refused at the push, or by hub_held before the merge: nothing changed, so the journal goes.
  [[ -n $resume || $landed == true || ($journal_at != push && -z $holding) ]] || journal_drop || true
  local refusal=() first
  if [[ $landed != true ]] && ((rc)); then
    refusal=("cause=${refuse_cause:-other}")
    first=${refuse_why%%$'\n'*}
    [[ -z $first ]] || refusal+=("why=${first:0:200}")
  fi
  run_log land-end "branch=$branch" "path=$path" "exit:=$rc" "landed:=$landed" "seconds:=$SECONDS" "reruns:=$gate_reruns" \
    "step=$journal_at" ${refusal[@]+"${refusal[@]}"}
  exit "$rc"
}
# The landing journal (landing/land-journal.ts), by branch: a failed call stops the landing. Its local folder
# keeps the to-test drafts and the keep lists.
journal_dir=${RISA_LANDING_DIR:-$loops/.landing}
journal_body=$journal_dir/${branch//\//-}.to-test.md
# A kept place in the landing queue (land-queue-cli.ts keep; RISA-2274), beside the journal.
queue_keep_file=$journal_dir/${branch//\//-}.keep.json
journal_bin="$(dirname "$0")/land-journal.ts"
# kill_seam NAME → the tests' cut-off: RISA_LAND_KILL_AT=NAME kills a throwaway
# branch's landing here (each journal step, `quarantine`, and a local landing's `push`).
kill_seam() {
  if [[ -n ${RISA_LAND_KILL_AT:-} && $RISA_LAND_KILL_AT == "$1" && $branch == *throwaway* ]]; then
    kill -KILL $$
  fi
}
# journal VERB [args…] → the journal CLI on this branch's record; its error on stderr.
journal() { node "$journal_bin" "$1" --branch "$branch" --root "$loops" "${@:2}"; }
journal_failed() {
  refuse_cause=fence
  die "land: the landing journal of $branch couldn't $1 (${2:-no error given}): the landing stopped there; once the journal answers, \`${prd_cmd} land --resume $branch\` finishes or undoes what it recorded"
}
# journal_step STEP [key=value…] → record STEP as the one about to run. Before a landing's
# merge it waits for a hub that doesn't answer, its lines on stderr, and sets hub_waited.
hub_waited="" holding="" gated_tip=""
journal_step() {
  local err errf rc=0
  kill_seam "$1"
  journal_at=$1
  if [[ -z $resume && $landed != true ]]; then
    errf=$(mktemp "${TMPDIR:-/tmp}/risa-land-journal.XXXXXX")
    journal step --wait "$@" 2>&1 >/dev/null | tee "$errf" >&2 || rc=$?
    hub_waited=$(<"$errf")
    err=$(tail -1 "$errf")
    rm -f "$errf"
    ((rc == 0)) || journal_failed "record its $1 step" "$err"
    return 0
  fi
  err=$(journal step "$@" 2>&1 >/dev/null) || journal_failed "record its $1 step" "$err"
}
# journal_note key=value… → add fields to the step in hand (no kill seam).
journal_note() {
  local err
  err=$(journal note "$@" 2>&1 >/dev/null) || journal_failed "note ${1%%=*} at its $journal_at step" "$err"
}
# journal_drop → the record goes, and the to-test draft; returns 1 (its error printed)
# when the record couldn't be removed.
journal_drop() {
  local err
  rm -f "$journal_body"
  err=$(journal drop 2>&1 >/dev/null) || {
    echo "land: the landing journal of $branch couldn't be dropped (${err:-no error given})" >&2
    return 1
  }
}
# The landing's start, one process (landing/land-start.ts, RISA-3465): the skeptic records' folder, whether
# the landing queue is live (not asked by a resume), then the lines of the branch's retry signal.
start_out=$(node "$land_here/../commands/land-start-front.ts" start --main "$main" --branch "$branch" --path "$path" \
  ${resume:+--resume} </dev/null 2>/dev/null) ||
  { echo "land: couldn't read the skeptic folder (skeptic-dir.ts)" >&2; exit 2; }
{ IFS= read -r skeptic_dir; IFS= read -r queue_live; start_lines=$(cat); } <<< "$start_out" || true
unset start_out
trap land_log_end EXIT
[[ -z $start_lines ]] || printf '%s\n' "$start_lines"
# land_signal ARGS… → landing/land-retry.ts on this run log (a signal: it never fails or stops
# a landing). rescue land-resume: a third --resume in 7 days reports.
land_signal() {
  node "$land_here/../commands/land-start-front.ts" "$@" --loops "$loops" </dev/null 2>/dev/null || true
}

# Whether plans and reports are the store's (inbox.planning).
planning=""
[[ $(config_get inbox.planning 2>/dev/null || true) != true ]] || planning=1
# plan_text KIND REF → the topic's KIND file (prd, plan) at REF: with the setting on,
# `plans show` (the store's copy for a store topic, the repo's at REF for the rest);
# else the repo's at REF. Fails when there is none.
plan_text() {
  if [[ -n $planning ]]; then
    (cd "$main" && backlog_run plans show "$topic" "$1" --ref "$2" 2>/dev/null)
  else
    git -C "$main" show "$2:$(config_get paths.plans 2>/dev/null || echo plans)/$topic-$1.md" 2>/dev/null
  fi
}

# precondition STAGE [ARG…] → that stage of what refuses a landing before any gate
# (landing/land-preconditions-acts.ts: first, last, finish); its values in phase_*.
precondition() {
  local id ids=()
  for id in $skeptics; do ids+=(--skeptic "$id"); done
  phase_ended="" phase_plan_idle="" phase_verdicts="" phase_skeptic_tip="" phase_tier="" phase_tier_why="" phase_tierline=""
  phase_checkline="" phase_cross_skipped="" phase_fence_skipped=""
  run_phase "$land_here/land-preconditions-acts.ts" "$1" --branch "$branch" --ref "$ref" --main "$main" --loops "$loops" \
    --trunk "$trunk" --base "$drift_ref" --worktree "$dir" --home "$home" --skeptic-dir "$skeptic_dir" ${force:+--force} \
    ${byuser:+--by-user} ${ids[@]+"${ids[@]}"} "${@:2}"
  phase_refused
}
# tip_phase STAGE [ARG…] → that stage of the tip's way to its merge (landing/tip-acts.ts: enter, join, head,
# sync, gate, commit, turn, pickup). What the stages leave for each other is one value, tip_state, which
# only an answer that names it replaces: the bounds on syncs and lost places are counted in it.
tip_phase() {
  run_phase "$land_here/tip-acts.ts" "$1" "--state=$tip_state" --branch "$branch" --ref "$ref" --what "$what" --path "$path" \
    --main "$main" --loops "$loops" --worktree "$dir" --home "$home" --trunk "$trunk" --base "$drift_ref" "--docs=$docs_re" \
    --skeptic-dir "$skeptic_dir" "--row=$code_row" "--fixes=$fixes" "--tier=$tier" "--local-check=$local_check" ${force:+--force} ${byuser:+--by-user} \
    ${queue_live:+--queue} "--queue-id=$queue_id" --keep-file "$queue_keep_file" "${@:2}"
  tip_state=${phase_tip_state:-$tip_state}
}
# tip_sync WHY [--tooling] → the trunk synced into the branch, so the synced tip is what the gate tests; else a
# refusal. The PR and its code review, once read, are read again on the synced tip, before the gate asks for a
# CI run: a go that won't carry to it refuses here, naming the round to run (RISA-2707, RISA-2711).
tip_sync() {
  tip_phase sync "--reason=$1" "${@:2}"
  phase_refused
  synced_report=$phase_synced_report land_syncs=$phase_syncs
  if [[ -n $pr_seen ]]; then pr_ready; elif [[ -n $code_gate_read ]]; then code_gate; fi
}
# A resume skips every refusal: what it may do is the journal's (resume_landing).
if [[ -z $resume ]]; then
  # What refuses a landing before any gate, but the drift, which is judged between the two halves.
  if [[ $path == pr ]]; then precondition first --pr; else precondition first; fi
  [[ -z $phase_ended ]] || exit 0
  plan_idle=$phase_plan_idle verdict_lines+=$phase_verdicts skeptic_tip=$phase_skeptic_tip
  code_row=${phase_row:-} code_row_why=${phase_row_why:-} codex_why=${phase_codex_off:-}
  # A merge a killed landing left would read as uncommitted changes.
  if [[ -d $dir ]]; then unsynced_clear "$dir"; fi
  # With the queue live the drift waits for the head (queue_head): before the queue's wait, only what
  # would refuse there. A drift a sync fixes is synced once the tier is known.
  tip_phase enter --fresh
  phase_refused
  changed_refs=${phase_refs:-} drift_sync=$phase_reason
  precondition last "--tier=$tier" "--why=$why"
  cross_skipped=$phase_cross_skipped fence_skipped=$phase_fence_skipped
  if [[ $branch != "$plan_prefix"* && -z $force ]]; then
    tier=$phase_tier why=$phase_tier_why tierline=$phase_tierline checkline=$phase_checkline
  fi
  [[ -z $drift_sync ]] || tip_sync "$drift_sync"
fi
# land_pickup_ok SHA → true when the trunk land_push_trunk (landing-lib.sh) just picked up, at SHA, takes the branch as
# an unsynced landing would (RISA-1519). False, or a stage that failed, keeps land_push_trunk's refusal; the
# merge's typecheck refusing (a conflict, a held lease, a worktree off its tip) ends the landing with its own.
land_pickup_ok() {
  tip_phase pickup --sha "$1"
  [[ -z $phase_cause ]] || phase_refused
  [[ $phase_outcome == go && $phase_pickup == yes ]]
}
# project_check → the project's hooks.landCheck on the tip, before the queue (land-check-acts.ts), so its time
# holds up no other landing; a sync by land in the queue doesn't run it again. A plan has none, and
# check-and-land, which lands from a worktree of its own, ran it already.
project_check() {
  [[ $branch != "$plan_prefix"* ]] || return 0
  run_phase "$land_here/land-check-acts.ts" --branch "$branch" --main "$main" --loops "$loops" --worktree "$dir" \
    --trunk "$trunk" ${force:+--force} ${landing_tree:+--ran}
  phase_refused
  land_check=${phase_land_check:-}
}
# queue_enter → with the queue live, into the project's landing queue, waited in until its head, then queue_head.
queue_enter() {
  [[ -n $queue_live ]] || return 0
  queue_join
  queue_head
}
# queue_join [--fresh] → the wait in the queue, with a holder in the background renewing the entry while this
# process lives. Hot (--hot) on the first admission only (RISA-1583). A hub that can't answer: exit 75, unless
# --force --by-user, which lands without the queue (queue_skipped, for the report).
queue_join() {
  tip_phase join ${queue_joined:+--again} "--hot=$hot_by" "$@"
  phase_refused
  queue_joined=1 queue_id=$phase_queue_id queue_skipped=${phase_queue_skipped:-$queue_skipped}
  # One holder an entry: a re-entry that got its entry back keeps it; a new entry (the
  # old one gone) ends the old holder and starts its own.
  if [[ -n $queue_holder && ($queue_held != "$queue_id" || -z $queue_id) ]]; then
    kill "$queue_holder" 2> /dev/null || true
    wait "$queue_holder" 2> /dev/null || true
    queue_holder="" queue_held=""
  fi
  if [[ -n $queue_id && -z $queue_holder ]]; then
    node "$queue_cli" hold --id "$queue_id" --pid $$ < /dev/null > /dev/null 2>&1 &
    queue_holder=$! queue_held=$queue_id
  fi
}
# queue_head → at the head: the local trunk up to origin's (the landing ahead merged there), then the
# drift, synced where only a sync lands it; the gate runs next, on the synced tip.
queue_head() {
  tip_phase head
  phase_refused
  [[ $phase_outcome != sync ]] || tip_sync "$phase_reason"
}
# gate_to_commit → round the gate until its go for the merge: the tip's checks, the unsynced landing's, the
# landing check, the migrations and the queue's go, one stage. A sync it asks for, a flake's one rerun
# (counted before it runs) and a lost place in the queue each go round again.
gate_to_commit() {
  local rerun=""
  while :; do
    tip_phase gate "--reruns=$gate_reruns" "--rerun=$rerun" "--skipped=$fence_skipped" \
      "--changed=$changed" "--changed-at=$changed_refs"
    phase_refused
    checkline=${phase_checkline:-$checkline} fence_skipped=${phase_fence_skipped:-$fence_skipped}
    gate_base=${phase_gate_base:-$gate_base} gate_run=${phase_gate_run:-$gate_run}
    gate_flakes=${phase_gate_flakes:-} rerun_report=${phase_rerun_report:-$rerun_report} rerun=""
    if [[ $phase_outcome == sync ]]; then
      tip_sync "$phase_reason" ${phase_tooling:+--tooling}
      continue
    fi
    case ${phase_next:-} in
      rerun) gate_reruns=$((gate_reruns + 1)) rerun=$phase_rerun ;;
      lost)
        echo "$phase_lost: back to the landing queue"
        queue_enter
        ;;
      *)
        gated_tip=$phase_gated unsynced_line=${phase_unsynced_line:-} unsynced_report=${phase_unsynced_report:-}
        return 0
        ;;
    esac
  done
}
# hub_held → after a journal step that waited for the hub before the merge: the landing check, the queue's go
# and the tip again, since a lease lapses in two minutes. One lost refuses, and the journal goes.
hub_held() {
  [[ -n $hub_waited ]] || return 0
  hub_waited="" holding=1
  tip_phase commit --gated "$gated_tip" "--skipped=$fence_skipped"
  phase_refused
  fence_skipped=${phase_fence_skipped:-$fence_skipped}
  holding=""
}
# landed_how → what the landing went without or did on the way, a line each: the queue, the hot lane (named
# only in the queue, where it changed something), the tier, a sync, an unsynced tip, a rerun.
landed_how() {
  [[ -z $queue_skipped ]] || echo "Landed without the landing queue: $queue_skipped"
  if [[ -n $hot_by && -n $queue_id ]]; then
    if [[ $hot_by == user ]]; then echo "hot lane: by the user"; else echo "hot lane: by a coordinator"; fi
  fi
  [[ -z $tierline ]] || echo "Landed at $tierline"
  [[ -z $synced_report ]] || echo "Landed after a sync by land: $synced_report"
  [[ -z $unsynced_report ]] || echo "$unsynced_report"
  [[ -z $rerun_report ]] || echo "Landed after one rerun for a flake: $rerun_report"
}
# push_merge [HOW] → the trunk to origin, fast-forward only, under the backlog lock; false when refused.
push_merge() {
  (with_backlog_lock git -C "$main" push --quiet origin "refs/heads/$trunk:refs/heads/$trunk") || return 1
  pushed_short=$(git -C "$main" rev-parse --short "refs/heads/$trunk")
  echo "pushed $trunk to origin ($pushed_short)${1:-}"
}
# push_local_landing → a local landing's push after its merge, before it leaves the queue (RISA-1563); never
# fatal. Refused: dev-sync and one push more. Refused again: the merge stays local (local_only, for the
# report) and, in the queue, the coordinator gets a note.
push_local_landing() {
  local machine
  push_merge && return 0
  echo "origin refused the push of $trunk: dev-sync, then one push more"
  if (dev_sync "$branch") && push_merge " after dev-sync"; then return 0; fi
  local_only="the merge is in the main checkout's $trunk only: origin refused its push twice, and the next push of $trunk publishes it"
  echo "$local_only" >&2
  [[ -n $queue_id ]] || return 0
  machine=$(node --input-type=module -e 'const { thisMachine } = await import(process.argv[1]); console.log(thisMachine())' \
    "$land_here/../store/live-backend.ts" 2> /dev/null) || machine=""
  [[ -n $machine ]] || machine=$(hostname -s 2> /dev/null || echo "?")
  node "$queue_cli" note "$branch landed on $machine in the local $trunk only: the local $trunk holds a merge origin has not got (origin refused its push twice); the next push of $trunk publishes it" ||
    echo "warning: couldn't tell the coordinator that the merge is local only (ignored)" >&2
  return 0
}

if [[ -z $resume ]]; then
  [[ -n $msg ]] || msg=$(land_subject "$branch")
  # Decided before the merge, while the diff against dev still exists.
  want_to_test=""
  if [[ $branch != "$plan_prefix"* ]] && ! docs_only "$drift_ref" "$ref"; then want_to_test=1; fi
  changed=$(git -C "$main" diff --name-only "$drift_ref...$ref")
  # The gate reads these files again only when the trunk or the tip moved since `enter` read both
  # (changed_refs, RISA-3465).
fi
checkline=${checkline:-}
# render_to_test PR_URL → before the merge, the report's body (landing/land-report.ts) into $journal_body and
# its name: with the store holding reports ($planning) the stem, in $to_test_stem; else the main checkout's
# to-test/<stem>.md, in $to_test_file. The steps past the merge place it.
render_to_test() {
  [[ -n $want_to_test ]] || return 0
  local slug stem file="" title docs_only_diff=1 notes=() n
  slug=${topic//\//-}
  stem="$(date +%Y-%m-%d-%H%M)-$slug"
  [[ -n $planning ]] || file=$(free_to_test_file "$stem")
  mkdir -p "$journal_dir" 2>/dev/null || journal_body=$(mktemp "${TMPDIR:-/tmp}/risa-land-journal.XXXXXX")
  rm -f "$journal_body"
  # What this landing went without or did on the way, in the report's order; an empty one says nothing.
  [[ $path != local ]] || local_note="landed locally: no PR and no Codex review"
  for n in "$codex_off" "$head_pushed" "${local_note:-}" "$unsynced_report" "$synced_report" "$cross_skipped" "$fence_skipped" "$queue_skipped"; do
    notes+=("--note=$n")
  done
  # The topic's plain title: its PRD's (or plan's) first heading, on the branch (a
  # store topic's: the store's).
  title=$(plan_text prd "$ref" || plan_text plan "$ref" || true)
  [[ -n $changed ]] && ! grep -qEv "$exempt_re" <<< "$changed" || docs_only_diff=""
  backlog_run list --all --prd "$topic" --json 2>/dev/null |
    node "$land_here/land-report.ts" --out "$journal_body" "--topic=$topic" "--branch=$branch" "--ref=$ref" "--trunk=$trunk" \
      "--path=$path" "--worktree=$name" "--main=$main" "--subject=$msg" --heading="$(head -1 <<< "$title")" "--url=${1:-}" \
      --commits-since "$drift_ref" "--changed=$changed" "--docs-and-tooling=$docs_only_diff" "--check=$checkline" "--tier=$tierline" "--land-check=$land_check" \
      "--force=$force" "--no-review=$noreview" "--verdicts=$verdict_lines" "${notes[@]}" ||
    [[ -s $journal_body ]] || { echo "couldn't write the to-test file's body ($journal_body)"; return 0; }
  if [[ -n $planning ]]; then to_test_stem=$stem; else to_test_file=$file; fi
}
# free_to_test_file STEM → the main checkout's to-test/STEM.md, or the first free
# STEM-2.md, STEM-3.md, ….
free_to_test_file() {
  local file="$main/to-test/$1.md" n=1
  while [[ -e $file ]]; do n=$((n + 1)); file="$main/to-test/$1-$n.md"; done
  echo "$file"
}
skeptic_report() {
  local declines
  code_gate
  [[ -z $skeptic_tip || $(git -C "$main" rev-parse "$ref") == "$skeptic_tip" ]] || {
    refuse_cause=tip-moved
    die "$branch's tip moved after the skeptic's check: nothing landed"
  }
  declines=$(node "$(dirname "$0")/land-skeptic.ts" declines --dir "$skeptic_dir" --topic "$topic" 2>/dev/null) || declines=""
  [[ -z $declines ]] || verdict_lines+=$(sed 's/^/- /' <<< "$declines")$'\n'
  if [[ -n $verdict_lines ]]; then
    echo "The skeptic's verdicts, for the landing and run-through reports:"
    printf '%s' "$verdict_lines"
  fi
}
# pr_phase STAGE [ARG…] → that stage of the PR's checks, the code review or the merge
# (landing/pr-ready-acts.ts: ready, code, merge); a refusal ends the landing.
pr_phase() {
  run_phase "$land_here/pr-ready-acts.ts" "$1" --branch "$branch" --ref "$ref" "--tree=$landing_tree" --main "$main" ${byuser:+--by-user} "${@:2}"
  phase_refused
}
# code_gate → a topic wave lands only on its code review for the tip (landing/code-gate.ts, which says
# what one is), read afresh on every call: skeptic_report's sees a sync's new tip, and blockers recorded for
# the same tip while the landing waited in the queue or CI (RISA-2247). Once called, tip_sync asks again on
# the synced tip (code_gate_read). A hotfix's, and a standing row's, is asked for only where it stood in for
# Codex (stand_in, RISA-6011) or the hotfix lands on an order of the user's.
code_gate() {
  code_gate_read=1
  [[ $branch == "$prd_prefix"* || -n $stand_in || (-n ${RISA_LAND_ORDER:-} && $branch == "$hotfix_prefix"*) ]] || return 0
  local clean="" id args=()
  [[ $pr_seen != clean ]] || clean=$pr_head
  for id in $skeptics; do args+=(--skeptic "$id"); done
  pr_phase code --base "$drift_ref" "--docs=$docs_re" --skeptic-dir "$skeptic_dir" --row "$code_row" \
    "--row-why=$code_row_why" "--verdicts=$verdict_lines" "--codex-clean=$clean" "--tip=$pr_tip" "--stand-in=$stand_in" \
    ${noreview:+--no-review} ${args[@]+"${args[@]}"} $([[ $path != local ]] || echo --local)
  verdict_lines+=$phase_verdicts
}
# closing_items → the ids (comma-separated) of the topic's items marked done (ready), read before the merge
# makes them landed. A local landing whose merge can't hold the quarantine's list reads none (RISA-3465).
closing_items() {
  local list
  list=$(config_get paths.quarantine 2>/dev/null || true)
  [[ -n $list ]] || return 0
  [[ $path != local || -e $main/$list ]] || grep -qxF "$list" <<< "$changed" || return 0
  backlog_run list --all --prd "$topic" --json 2>/dev/null | node -e '
    let items = []; try { items = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch {}
    console.log(items.filter((i) => i.status === "ready").map((i) => i.id).join(","));
  ' 2>/dev/null || true
}
# quarantine_drop amend|commit|owed → the quarantine's lines for $closing leave the trunk
# (landing/quarantine-drop.ts): in the local merge just made, or as a commit; owed only asks.
quarantine_drop() {
  [[ -n $closing ]] || { [[ $1 != owed ]]; return; }
  node "$land_here/quarantine-drop.ts" "$1" --main "$main" --topic "$topic" --trunk "$trunk" --closing "$closing"
}
# quarantine_commit WHY → the PR path's quarantine commit, after a dev-sync, under the backlog lock; then
# `quarantined` in the journal, so the dev-sync step doesn't make it twice. 1 when dev-sync stopped.
quarantine_commit() {
  (dev_sync "$1") || return 1
  (with_backlog_lock quarantine_drop commit) || echo "warning: the quarantine's lines for $closing stay (ignored)" >&2
  journal_note quarantined=1
}
# quarantine_at_head → a PR landing's quarantine commit before it leaves the queue (RISA-1578), so the next
# head's gate never sees the trunk move under it. dev-sync stopped: the dev-sync step tries again.
quarantine_at_head() {
  [[ -n $queue_id ]] && quarantine_drop owed || return 0
  kill_seam quarantine
  quarantine_commit "$branch at the landing queue's head" ||
    echo "warning: dev-sync stopped at the landing queue's head: the quarantine commit waits for the dev-sync step" >&2
}
# queue_turn → the queue's go alone (tip-acts.ts turn); 1 when the head was lost, for another queue_join.
queue_turn() {
  tip_phase turn
  phase_refused
  [[ ${phase_next:-} == lost ]] || return 0
  echo "$phase_lost: back to the landing queue"
  return 1
}
# quarantine_resume → a resume at dev-sync that still owes the quarantine commit, with the queue live: through
# the queue as an ordinary entry, the commit made at the head.
quarantine_resume() {
  echo "the quarantine commit for $closing is still owed: into the landing queue for it"
  queue_join --fresh
  until queue_turn; do queue_join; done
  quarantine_commit "$branch at the landing queue's head" || true
  queue_leave
}

# journal_start STEP → the to-test body, then the journal's first record: STEP
# and everything a resume needs to finish without this shell.
journal_start() {
  render_to_test "${url:-}"
  closing=$(closing_items)
  journal_step "$1" "branch=$branch" "path=$path" "tip=${start_tip:-$(git -C "$main" rev-parse "$ref")}" "msg=$msg" \
    "topic=$topic" "number=${number:-}" "url=${url:-}" "wantToTest=$want_to_test" "toTest=$to_test_file" "toTestStem=$to_test_stem" \
    "toTestBody=$journal_body" "changed=$changed" "gateFlakes=$gate_flakes" "gateBase=$gate_base" \
    "gateRun=$gate_run" "pid=$$" "closing=$closing" "${@:2}"
}
# journal_step_left → the step the journal still names, for a phase past the merge that ended with no
# answer; with the record gone, the last one.
journal_step_left() {
  local k v out rc=0
  out=$(mktemp "${TMPDIR:-/tmp}/risa-land-journal.XXXXXX")
  journal fields > "$out" 2>/dev/null || rc=$?
  ((rc != 1)) || echo splits
  while IFS= read -r -d '' k && IFS= read -r -d '' v; do
    [[ $k != step ]] || echo "$v"
  done < "$out"
  rm -f "$out"
}
# finish_from STEP → the steps past the merge, from STEP on (landing/land-after.ts), then the
# end: exit 0, 5 when the flakes weren't all filed, 3 when the journal's record is left. A resume
# that owes the quarantine's commit takes its turn in the landing queue between two runs.
finish_from() {
  local backlog_config="" after=()
  backlog_config=$(
    # shellcheck source=backlog-config.sh
    source "$loops_lib_dir/backlog-config.sh"
    cd "$main" && backlog_config "$loops_lib_dir/.." || exit 2
    # Still marked as found from the current directory: the environment's own, unchanged.
    [[ -n ${RISA_CONFIG_FOUND:-} ]] || echo "${RISA_CONFIG:-}"
  ) || backlog_config=none
  after=(--branch "$branch" --main "$main" --loops "$loops" --trunk "$trunk" --worktree "$name" --skeptic-dir "$skeptic_dir"
    --land-pid "$$" "--local-only=$local_only" "--backlog-config=$backlog_config" ${resume:+--resume})
  finishing=1
  run_phase "$land_here/land-after-acts.ts" --from "$1" "${after[@]}"
  if [[ $phase_outcome == go && ${phase_queue:-} == quarantine ]]; then
    quarantine_resume
    run_phase "$land_here/land-after-acts.ts" --from dev-sync --queued "${after[@]}"
  fi
  finishing=""
  journal_at=${phase_step:-$(journal_step_left)}
  phase_refused
  exit "${phase_exit_code:-1}"
}
# resume_push → a resumed local landing's push of the trunk, when origin's trunk
# doesn't hold the local one's tip (or can't be fetched).
resume_push() {
  if git -C "$main" fetch --quiet origin "$trunk" 2>/dev/null &&
    git -C "$main" merge-base --is-ancestor "refs/heads/$trunk" "refs/remotes/origin/$trunk" 2>/dev/null; then
    return 0
  fi
  push_local_landing
}
# resume_landing → --resume: what a landing cut off midway left (landing/land-resume-acts.ts), then its steps
# still to run. It never reruns a merge.
resume_landing() {
  local step from
  run_phase "$land_here/land-resume-acts.ts" --branch "$branch" --main "$main" --loops "$loops" --trunk "$trunk" \
    "--path=$path" --land-pid "$$"
  phase_refused
  path=${phase_path:-$path} closing=${phase_closing:-} step=${phase_step:-} from=${phase_from:-}
  # Only a resume that finds a journal rescued something (RISA-1821).
  [[ -z ${phase_found:-} ]] || land_signal rescue land-resume --evidence "land --resume $branch"
  [[ -z ${phase_ended:-} ]] || exit "$phase_ended"
  journal_step "$step" "pid=$$"
  landed=true
  # A local landing cut off between its merge and its push (RISA-1563): the push runs now
  # (fast-forward only, safe to repeat); refused twice, local_only and the publish line say so.
  [[ $path != local ]] || resume_push
  finish_from "$from"
}
[[ -z $resume ]] || resume_landing

if [[ $path == local ]]; then
  code_gate
  project_check
  queue_enter
  gate_to_commit
  skeptic_report
  [[ $branch != "$plan_prefix"* || -n ${plan_idle:-} ]] || precondition finish
  # The trunk's commit before the merge and the tip the journal records, in one read.
  { read -r trunk_before; read -r start_tip; } < <(git -C "$main" rev-parse HEAD "$ref" 2>/dev/null) || true
  [[ -n $trunk_before ]] || trunk_before=$(git -C "$main" rev-parse HEAD)
  journal_start merge
  hub_held
  git -C "$main" merge --no-ff -m "$msg" ${unsynced_line:+-m "$unsynced_line"} "$ref" || {
    refuse_cause=resume
    die "the merge of $branch stopped: \`${prd_cmd} land --resume $branch\` undoes it"
  }
  landed=true
  relink_types "$main" "$trunk_before"
  # The merge is in and not yet pushed: nothing about a list may stop the landing here.
  quarantine_drop amend || echo "warning: the quarantine's lines for $closing stay (ignored)" >&2
  kill_seam push
  push_local_landing
  queue_leave
  echo
  # The main checkout is on the trunk (checked before the merge): its pushed tip is HEAD's.
  echo "Landed $branch in $trunk as ${pushed_short:-$(git -C "$main" rev-parse --short HEAD)}: $msg"
  [[ -z $local_only ]] || echo "Landed in the local $trunk only: $local_only"
  landed_how
  finish_from mark
fi

# The PR path.
# pr_ready → the PR's checks and its code review on the branch's local tip (landing/pr-ready.ts), and
# the merge pinned to that tip; tip_sync asks again once it moves the tip. Its first answer
# opened or found the PR. What Codex said (pr_seen) and of which head goes in with the next call.
pr_ready() {
  local id args=("--codex-off=$codex_why")
  for id in $skeptics; do args+=(--skeptic "$id"); done
  ((land_syncs == 0)) || args+=(--synced)
  pr_phase ready --what "$what" --trunk "$trunk" --base "$drift_ref" "--docs=$docs_re" --skeptic-dir "$skeptic_dir" \
    "--subject=$msg" "--tier=$tier" "--why=$why" "--number=$number" "--repo=${_gh_repo:-}" "--row=$code_row" \
    "--row-why=$code_row_why" "--verdicts=$verdict_lines" "--before=$pr_seen" ${noreview:+--no-review} ${args[@]+"${args[@]}"}
  number=$phase_number url=$phase_url _gh_repo=$phase_repo pr_seen=$phase_state pr_head=$phase_head pr_tip=$phase_tip stand_in=$phase_stand_in
  codex_off=$phase_codex_off head_pushed=${phase_head_pushed:-$head_pushed} verdict_lines+=$phase_verdicts
  merge=(pr merge "$number" -R "$_gh_repo" --merge --subject "$msg" --match-head-commit "$phase_tip" --delete-branch)
}
pr_ready
project_check
queue_enter
gate_to_commit
[[ -z $unsynced_line ]] || merge+=(--body "$unsynced_line")
skeptic_report
if [[ ${RISA_PR_THROWAWAY:-} == 1 ]]; then
  echo "RISA_PR_THROWAWAY: every refusal passed; stopping before the merge. It would push $trunk, then run:"
  [[ -z $unsynced_report ]] || echo "$unsynced_report"
  printf ' %q' gh "${merge[@]}"; echo
  exit 0
fi

journal_start push
hub_held
land_push_trunk
journal_step merge
hub_held
pr_phase merge --number "$number" --repo "$_gh_repo" "--url=$url" -- "${merge[@]}"
landed=true
quarantine_at_head
queue_leave
echo
echo "Landed $branch in $trunk through PR #$number ($url): $msg"
landed_how
finish_from mark
