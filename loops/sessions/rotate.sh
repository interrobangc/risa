#!/usr/bin/env bash
# Replace an orchestrator's session with a fresh one. (prd rotate)
#
#   rotate.sh [<topic>] [--mid-wave] [--reason <text>] [--model <model>]
#
# The topic defaults to the PRD worktree the shell is in. The session to end is
# prd-<topic>'s live record, else (called from that worktree) the calling
# shell's ancestor claude process: a session started before session.sh.
#
# Refuses when plans/<topic>-plan.md has uncommitted changes (commit _Status_
# first), or, for a topic whose plan is in the planning store, unsaved ones (`backlog
# plans status` in the PRD worktree reads unsaved: save it first), when it finds no session, or when slice worktrees of the topic exist
# (their agents would die with the session; a merged slice's clean worktree doesn't count) unless --mid-wave, which ends them
# too: the fresh session respawns them with --continue. A mid-wave rotation
# for context (--reason context) also waits for the slices still at work (a
# worktree whose _Status_ row isn't handed off or finished): each would come
# back as a --continue agent that reloads its base and reruns its check. Drain
# first; past the hard limit (the session's size record) it goes ahead. A slice
# worktree whose slice-<topic>-<n> record is live and headless runs as its own
# session and outlives this one: it counts for none of these (a plain rotate
# goes ahead with only such slices, saying it leaves them running), and the
# landing closes below wait while one exists (RISA-912).
#
# --model (with --self too) starts the fresh session on that model, whatever the old one ran on, and it
# keeps it at every later start and hand-over until another is named or its topic closes. The name may then be
# prd-<topic> as well, or plan-<topic>, its planner's live session (as --self does in it, with no brief).
# A model no program runs, a slice and the inbox are refused, ending nothing. A hand-over that closes its
# topic instead (below) says the model was not used.
#
# After a landing (not --mid-wave, no slice worktree, nothing but docs past
# the branch's last landing, none of its items still claimed in-progress), a
# standing (fixes) topic with nothing runnable waiting (commands/close-verdict.ts
# closes: the dispatcher's pick, as if the topic were closed) is
# closed instead: its commands/rm.sh, then its session ends, one line saying
# why; the dispatcher starts it again once it has work (RISA-952). A fixes-* topic whose row isn't
# standing closes too, once it landed whole with only finished or blocked items, unless held; else a line says why it
# rotates (RISA-6277).
#
# The replan close (RISA-998), after the same landing test and before the
# standing close: a row flagged replan (commands/close-verdict.ts replan-close: not done or
# hold) closes so its planner rewrites the slices still to run from the trunk.
# With the main checkout on the trunk and the branch merging cleanly into it
# (git merge-tree), commands/rm.sh --replan lands the Markdown tail past the last
# landing (the _Status_ after it, any docs) in the trunk with a local merge,
# removes the worktree and deletes the merged prd/<topic> (origin's too, by
# rm's rule); then the session ends. rm lands that tail before it removes
# anything, so a merge that fails there keeps the worktree, the record and the
# session (RISA-1167). The trunk then holds every landed slice
# and the latest _Status_; the next start branches fresh from it. Otherwise one
# line says why the replan waits, and rotate goes on as usual. When rm marks the
# topic done instead (every slice landed, every item done), done wins: the
# close says the replan is dropped. A failed rm leaves the session running.
#
# Every run, once it knows the topic (with --self, the session), appends one
# rotate event to the run log (landing/run-log.ts): topic, name, outcome (opened, once
# the hand-off is confirmed: rotate-into.sh started, and with --self the hand-off
# seen to start; failed, with its line, when rotate-into doesn't start or --self's
# wait sees no start (RISA-1168); closed; replan; refused, with its
# line), midWave and the reason when given (RISA-1040: a landing with no
# rotation after it shows; dispatch/land-idle.ts counts neither failed nor refused).
#
# Then it starts rotate-into.sh detached (its own process session, so the old session's stop
# never takes it along), its output in <sessions>/<name>.rotate.log, and returns at once, so
# the calling session can say its last line; rotate-into ends the old session and starts the
# fresh one headless (a Claude Code background session, reached from Remote Control) under
# the same name.
#
#   rotate.sh --self [--brief <file>] [--reason <text>] [--model <model>]
#   rotate.sh --self --brief-path
#
# --self rotates the calling session, found by its ancestor claude pid among the
# live records. A backlog session reopens fresh in the main checkout under the
# same name, model and Remote Control (the main one, backlog, under a new
# captain's name: captain.ts); --brief puts the file at the top of the
# new prompt (a file it can't use is refused before anything ends, and the file
# is deleted once read). --brief-path prints where to write one. A backlog-<name>
# whose record has role researcher or lead reopens the same way, as one (rotate-into.sh
# reads the role); one with role task is refused: a task never rotates. The inbox
# session reopens fresh the same way in its own directory, on Opus at low
# effort (prd.sh inbox), with no brief: what it handles is on origin/dev. An
# orchestrator behaves as plain rotate (its hand-over is _Status_, so no brief).
# A planner (plan-<topic>, RISA-1395) reopens fresh in its plan worktree under the
# same name: `prd plan <topic> --open`'s session, the planning prompt (--auto when
# its record was run-through), never a resume of the long conversation; --brief
# leads its prompt (--brief-path: .loops/.briefs/plan-<topic>.md). Any other kind,
# an unrecorded caller and a slice agent's shell are refused.
# Once rotate-into is started, --self waits for the hand-off to start (handoff, below)
# and exits 1 when it didn't: the session carries on.
# The line ends with --waiter <this script's pid>
# (RISA-2216): a --self stopped or given up before rotate-into's first step leaves no
# hand-off running behind it, since rotate-into then refuses, ending nothing.
# On a slice branch only a headless slice rotates itself (RISA-912): the calling
# session's record (RISA_SESSION_NAME, slice-<topic>-<n> of this branch) live and
# headless (commands/slice-front.ts live), and its own by the hooks' rule for an empty
# pid (heartbeat.ts sessionPidFor: RISA_SESSION_ID is the record's launchId, else sessionId).
# It reopens through commands/slice-front.ts start --continue; --brief
# leads its prompt (--brief-path: .loops/.briefs/slice-<topic>-<n>.md).
set -euo pipefail
bin=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../commands/stack-lib.sh
source "$bin/commands/stack-lib.sh"
# shellcheck source=end-own.sh
source "$bin/sessions/end-own.sh"
export RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions}

# rotate_log OUTCOME [LINE] → the run's one rotate event (landing/run-log.ts), once the topic or the
# session is known (log_name set); never fails.
log_name="" log_topic=""
rotate_log() {
  [[ -n $log_name ]] || return 0
  local fields=("name=$log_name" "outcome=$1" "midWave:=$([[ -n $mid_wave ]] && echo true || echo false)")
  [[ -z $log_topic ]] || fields+=("topic=$log_topic")
  [[ -z $reason ]] || fields+=("reason=$reason")
  [[ -z ${2:-} ]] || fields+=("line=$2")
  run_log rotate "${fields[@]}"
}
# refuse LINE → die, logging the refusal once the run's topic or session is known.
refuse() {
  rotate_log refused "$*"
  die "$@"
}

# shown NAME KIND REMOTE → the name the fresh session NAME will wear on Remote Control, as
# session.sh qualifies it (session-names.ts display; REMOTE as rotate-into.sh passes it), quoted
# for a line: ` as "<name>" on Remote Control`; "" when it can't be worked out, and the lines keep
# their old wording: the rotation never fails over it (RISA-1131). The old session, still running,
# never steps the fresh one's persona off its hash: the draw skips the record of NAME itself
# (captain.ts machineHeld), so this names the hash's one (or the one that record keeps), as
# session.sh's draw will; the draw itself is session.sh's, unchanged.
shown() {
  local d
  d=$(node "$bin/sessions/session-names.ts" display "$1" "$2" "$3" "${project_name:-}" 2>/dev/null) || d=""
  [[ -z $d || $d == *$'\n'* ]] || printf ' as "%s" on Remote Control' "$d"
}
# record_remote NAME → the Remote Control name NAME's record keeps, or "".
record_remote() {
  node -e 'try { const r = JSON.parse(process.argv[1]); if (typeof r.remote === "string") process.stdout.write(r.remote) } catch {}' \
    "$(node "$bin/sessions/sessions.ts" get "$1" 2>/dev/null || true)" 2>/dev/null || true
}

# detach LINE LOG → LINE run by bash in its own process session (a stop of this session's
# never takes it along), its output in LOG; non-zero when it couldn't be started.
detach() {
  node -e 'const fs = require("fs"); const fd = fs.openSync(process.argv[2], "w");
    fs.writeSync(fd, `rotate-into line: ${process.argv[1]}\n`);
    require("child_process").spawn("bash", ["-c", process.argv[1]], { detached: true, stdio: ["ignore", fd, fd] }).unref()' \
    "$1" "$2"
}

# end_session PID NAME [RECORD] → ends NAME's session at PID after a close, whose rm has dropped its
# record: RECORD is a background session's, as hold_ending kept it, "" for any other. That one ends through
# headless.ts stop (its job, by its own id), the caller's own background claude through claude stop
# (end-own.sh end_own_pid), else end_pid. One whose stop was never asked (stop_headless's 5) is left
# running, never signalled: this says so and exits 1 (RISA-5723).
end_session() {
  local rc=0
  if [[ -n ${3:-} ]]; then
    stop_headless "$2" --as "$3" || rc=$?
    ((rc != 0)) || return 0
    ((rc != 5)) ||
      die "rotate: $2 (pid $1) is still running, though its topic is closed: its stop failed before its program was asked. End it in Claude Code's session list"
    echo "rotate: the headless stop of $2 failed: ending pid $1 by signal." >&2
  fi
  end_own_pid "$1" "$2"
}
# hold_ending → holds $name for a close until this script ends, by the start claim (sessions.ts claim; its rm is told, --held-by), so no
# start and no other rotation's fresh session takes the name while its rm runs, which drops the record by that
# name; then sets ending to the background session's record the close is to end, "" for any other, or for one
# found by the calling shell alone. Refuses when the name is held, or its record is no longer the session at
# $pid: another took it while the close was judged, and its job is not this one's to stop (RISA-5723).
hold_ending() {
  local held unrecorded=""
  ending=""
  held=$(node "$bin/sessions/sessions.ts" claim "$name" $$ --ending "$pid" 2>&1) ||
    refuse "rotate: another start or close of $name is under way ($held); nothing was closed"
  trap 'node "$bin/sessions/sessions.ts" release "$name" $$ || echo "rotate: the hold on $name was not dropped (above); it ends with this process" >&2' EXIT
  [[ $how == "its record" ]] || unrecorded=unrecorded
  ending=$(node "$bin/sessions/rotate-facts.ts" ending "$name" "$pid" $unrecorded) ||
    refuse "rotate: $name's session can't be ended by its record (above); nothing was closed"
}
# clear_refused NAME → drops NAME's refusal file (rotate-into.sh's, sessions/rotate.ts refusalFile)
# before a start, so a wait on this start (handoff-wait) never reads an earlier attempt's
# refusal as its own (RISA-3849). Run before rotate-into starts, never after: it may refuse at once.
clear_refused() {
  rm -f "$RISA_SESSIONS_DIR/$1.refused"
}

# start_into LINE NAME → LINE (a rotate-into.sh line) detached, its output in
# <sessions>/<NAME>.rotate.log; dies, logging failed, when it couldn't be started. NAME's earlier
# refusal goes first, so a wait on this start (handoff) never reads an old one as its own.
start_into() {
  local log=$RISA_SESSIONS_DIR/$2.rotate.log
  mkdir -p "$RISA_SESSIONS_DIR"
  clear_refused "$2"
  detach "$1" "$log" || {
    rotate_log failed "rotate-into didn't start"
    die "rotate: rotate-into for $2 didn't start; nothing was ended${self:+. This session carries on}"
  }
  echo "Started rotate-into for $2 in the background (its output: $log)."
}

# handoff LINE NAME PID AS → --self's start, then the truth of it (RISA-1082): rotate-into may
# still refuse. So wait up to RISA_ROTATE_START_WAIT seconds (default 30) for it to start on
# this session (its first step marks the record rotating, or the record is already replaced:
# sessions/rotate-facts.ts handoff-wait, clear of the namer: RISA-1131); none, and this says so, with rotate-into's reason when it
# left one, and exits 1. The run log's outcome follows: opened once started, failed when
# rotate-into doesn't start or no start is seen. AS is shown's phrase for the fresh session,
# or "".
handoff() {
  local line=$1 name=$2 pid=$3 as=${4:-} rc=0 why secs=${RISA_ROTATE_START_WAIT:-30}
  # This script's pid rides along (RISA-2216): stopped or given up before rotate-into's first step,
  # and rotate-into refuses, ending nothing.
  start_into "$line --waiter $$" "$name"
  why=$(node "$bin/sessions/rotate-facts.ts" handoff-wait "$name" "$pid" "$secs") || rc=$?
  case $rc in
    0)
      # Logged at once: rotate-into is about to end this session, maybe taking this script with it.
      rotate_log opened
      if [[ $name == slice-* ]]; then
        echo "The hand-off started ($why): this session (pid $pid) is about to be stopped; a fresh headless $name starts with --continue."
      else
        echo "The hand-off started ($why): this session (pid $pid) is about to be ended; a fresh headless $name starts${as}."
      fi
      ;;
    1)
      rotate_log failed "the hand-off did not start: $why"
      die "rotate --self: the hand-off did not start: $why. This session carries on (pid $pid)"
      ;;
    *)
      rotate_log failed "the hand-off did not start within ${secs}s"
      die "rotate --self: the hand-off did not start: no sign of rotate-into on $name within ${secs}s (its output: $RISA_SESSIONS_DIR/$name.rotate.log). This session carries on (pid $pid)"
      ;;
  esac
  exit 0
}

# slice_caller <topic>/<n> → the calling session as `sessions.ts caller` prints it
# ("<name>\tslice\t<pid>\t<topic>"), when it is that branch's headless slice: RISA_SESSION_NAME
# is slice-<topic>-<n>, its record live and headless, and the session its own by the hooks'
# rule (heartbeat.ts sessionPidFor, given RISA_SESSION_ID as the input's session_id). Else exit 1.
slice_caller() {
  local t=${1%/*} n=${1##*/}
  [[ -n $t && $n =~ ^[0-9]+$ && -n ${RISA_SESSION_NAME:-} ]] || return 1
  node --input-type=module -e '
    const [bin, topic, n] = process.argv.slice(1);
    const { nameOf } = await import(`${bin}/roles/door.ts`);
    const name = nameOf("slice", topic, n);
    if (process.env.RISA_SESSION_NAME !== name) process.exit(1);
    const { sessionPidFor } = await import(`${bin}/sessions/heartbeat.ts`);
    const { defaultDir, readRecord } = await import(`${bin}/sessions/record.ts`);
    const record = readRecord(defaultDir(), name);
    const pid = sessionPidFor(process.env, record, { session_id: process.env.RISA_SESSION_ID ?? "" });
    if (!pid || record?.kind !== "slice") process.exit(1);
    console.log([name, "slice", pid, topic].join("	"));
  ' "$bin" "$t" "$n" || return 1
  (cd "$main" && node "$bin/commands/slice-front.ts" live "$t" "$n") >/dev/null 2>&1
}

topic="" mid_wave="" reason="" self="" brief="" brief_path="" model=""
while (($#)); do
  case $1 in
    --mid-wave) mid_wave=1 ;;
    --reason) reason=${2:?--reason <text>}; shift ;;
    --self) self=1 ;;
    --brief) brief=${2:?--brief <file>}; shift ;;
    --brief-path) brief_path=1 ;;
    --model) model=${2:?--model <model>}; shift ;;
    --model=?*) model=${1#--model=} ;;
    -h | --help) sed -n '2,86p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "rotate: unknown option $1 (--mid-wave, --reason <text>, --self, --brief <file>, --brief-path, --model <model>)" ;;
    *) [[ -z $topic ]] || die "rotate: one topic at a time"; topic=$1 ;;
  esac
  shift
done

# check_model KIND → refuses the model named for a session of KIND that can't start on it (sessions/named-model.ts),
# before anything ends; model_line then holds the words that hand it to rotate-into.sh.
model_line=""
check_model() {
  [[ -n $model ]] || return 0
  local why
  why=$(node "$bin/sessions/named-model.ts" "$1" "$model" 2>&1) || refuse "rotate: $why; nothing was ended"
  model_line=" --model $(printf %q "$model")"
}
# model_unused → says, for a hand-over that closes its topic instead, that the model named went unused.
model_unused() {
  [[ -z $model ]] || echo "The model $model was not used: $topic closes, so there is no fresh session to run on it."
}

[[ -n $self || (-z $brief && -z $brief_path) ]] || die "rotate: --brief and --brief-path go with --self"
[[ -z $brief || -z $brief_path ]] || die "rotate: --brief or --brief-path, not both"
if [[ -n $self ]]; then
  [[ -z $topic ]] || die "rotate --self: takes no topic (it rotates the calling session)"
  branch=$(git branch --show-current 2>/dev/null) || branch=""
  if [[ $branch == "$slice_prefix"* ]]; then
    # Only a headless slice's own session (RISA-912); a subagent's shell carries its orchestrator's.
    caller=$(slice_caller "${branch#"$slice_prefix"}") ||
      die "rotate --self: refused on a slice branch: this shell carries its orchestrator's session (hand off to your orchestrator)"
  else
    caller=$(node "$bin/sessions/sessions.ts" caller 2>&1) || die "rotate --self: $caller (only a recorded session rotates itself)"
    # An adopted record is said on stderr first: the answer is the last line (RISA-4608).
    caller=${caller##*$'\n'}
  fi
  IFS=$'\t' read -r self_name self_kind self_pid self_topic <<<"$caller"
  log_name=$self_name
  [[ $self_kind != prd && $self_kind != slice && $self_kind != plan ]] || log_topic=$self_topic
  case $self_kind in
    slice)
      [[ -z $mid_wave ]] || refuse "rotate --self: --mid-wave is for an orchestrator; $self_name is a slice"
      [[ -z $model ]] || refuse "rotate --self: a slice's model is its launcher's, so none can be named for $self_name; nothing was ended"
      if [[ -n $brief_path ]]; then
        mkdir -p "$loops/.briefs"
        echo "$loops/.briefs/$self_name.md"
        exit 0
      fi
      line="cd $(printf %q "$main") && $(printf %q "$bin/sessions/rotate-into.sh") $self_name $self_pid"
      if [[ -n $brief ]]; then
        why=$(node "$bin/sessions/rotate.ts" brief-check "$brief") || refuse "rotate --self: $why; nothing was ended"
        brief=$(cd "$(dirname "$brief")" && pwd)/$(basename "$brief")
        line+=" --brief $(printf %q "$brief")"
      fi
      [[ -z $reason ]] || line+=" --reason $(printf %q "$reason")"
      echo "Rotating $self_name: pid $self_pid (the calling session)${brief:+, with a brief}: a fresh headless session of the slice starts with --continue."
      handoff "$line" "$self_name" "$self_pid" ""
      ;;
    backlog)
      [[ -z $mid_wave ]] || refuse "rotate --self: --mid-wave is for an orchestrator; $self_name is a backlog session"
      # The record's role (session-roles, RISA-2082): a task is one short known run and never
      # rotates; a researcher and a lead reopen as a backlog session does, rotate-into carrying its role.
      self_role=$(node "$bin/sessions/sessions.ts" get "$self_name" role 2>/dev/null) || self_role=""
      [[ $self_role != task ]] ||
        refuse "rotate --self: $self_name is a task session, which never rotates (one short known run, like a hotfix): finish the step in flight, tell the coordinator what is left (with none live, $prd_cmd ask --report), and end with $prd_cmd bye; nothing was ended"
      check_model backlog
      if [[ -n $brief_path ]]; then
        mkdir -p "$loops/.briefs"
        echo "$loops/.briefs/$self_name.md"
        exit 0
      fi
      line="cd $(printf %q "$main") && $(printf %q "$bin/sessions/rotate-into.sh") $self_name $self_pid$model_line"
      if [[ -n $brief ]]; then
        why=$(node "$bin/sessions/rotate.ts" brief-check "$brief") || refuse "rotate --self: $why; nothing was ended"
        brief=$(cd "$(dirname "$brief")" && pwd)/$(basename "$brief")
        line+=" --brief $(printf %q "$brief")"
      fi
      [[ -z $reason ]] || line+=" --reason $(printf %q "$reason")"
      title=""
      if [[ $self_name == backlog ]]; then
        # The main backlog session's next one is a new captain (captain.ts): its Remote Control name.
        title=$(node "$bin/sessions/captain.ts" next) || refuse "rotate --self: couldn't pick the next captain; nothing was ended"
        line+=" --captain $title"
      fi
      # rotate-into.sh's Remote Control name: the captain drawn for the main one, else the record's.
      remote=$title
      [[ -n $remote ]] || remote=$(record_remote "$self_name")
      as=$(shown "$self_name" backlog "${remote:-$self_name}")
      if [[ $self_role == researcher || $self_role == lead ]]; then
        echo "Rotating $self_name: pid $self_pid (the calling session)${brief:+, with a brief}: a fresh $self_role opens${as:- under the same name}."
      elif [[ -n $as ]]; then
        echo "Rotating $self_name: pid $self_pid (the calling session)${brief:+, with a brief}: the fresh session opens$as."
      else
        echo "Rotating $self_name: pid $self_pid (the calling session)${brief:+, with a brief}${title:+, as $title}."
      fi
      handoff "$line" "$self_name" "$self_pid" "$as"
      ;;
    inbox)
      [[ -z $mid_wave ]] || refuse "rotate --self: --mid-wave is for an orchestrator; $self_name is the inbox session"
      [[ -z $brief && -z $brief_path ]] || refuse "rotate --self: the inbox session hands off with no brief (its lines are in its inbox: the inbox store, else the trunk)"
      check_model inbox
      line="cd $(printf %q "$main") && $(printf %q "$bin/sessions/rotate-into.sh") $self_name $self_pid"
      [[ -z $reason ]] || line+=" --reason $(printf %q "$reason")"
      remote=$(record_remote "$self_name")
      as=$(shown "$self_name" inbox "${remote:-$self_name}")
      echo "Rotating $self_name: pid $self_pid (the calling session)${as:+: the fresh session opens$as}."
      handoff "$line" "$self_name" "$self_pid" "$as"
      ;;
    plan)
      # A planner (RISA-1395): a fresh one in its plan worktree, never a resume of this conversation.
      [[ -z $mid_wave ]] || refuse "rotate --self: --mid-wave is for an orchestrator; $self_name is a planner"
      if [[ -n $brief_path ]]; then
        mkdir -p "$loops/.briefs"
        echo "$loops/.briefs/$self_name.md"
        exit 0
      fi
      pdir=$loops/$self_name
      [[ -n $self_topic && $self_name == "plan-$self_topic" && -d $pdir ]] ||
        refuse "rotate --self: no plan worktree $self_name in $loops; nothing was ended"
      check_model plan
      line="cd $(printf %q "$pdir") && $(printf %q "$bin/sessions/rotate-into.sh") $self_name $self_pid$model_line"
      if [[ -n $brief ]]; then
        why=$(node "$bin/sessions/rotate.ts" brief-check "$brief") || refuse "rotate --self: $why; nothing was ended"
        brief=$(cd "$(dirname "$brief")" && pwd)/$(basename "$brief")
        line+=" --brief $(printf %q "$brief")"
      fi
      [[ -z $reason ]] || line+=" --reason $(printf %q "$reason")"
      remote=$(record_remote "$self_name")
      as=$(shown "$self_name" plan "${remote:-$self_name}")
      echo "Rotating $self_name: pid $self_pid (the calling session)${brief:+, with a brief}: a new planner of $self_topic opens$as (a fresh session, not a resume)."
      handoff "$line" "$self_name" "$self_pid" "$as"
      ;;
    prd)
      [[ -z $brief && -z $brief_path ]] || refuse "rotate --self: an orchestrator hands over through _Status_, not a brief"
      topic=$self_topic
      ;;
    *)
      refuse "rotate --self: $self_name is a $self_kind session: only backlog, inbox and plan sessions and orchestrators rotate themselves (a hotfix has no _Status_ to resume from, and recovery is one-shot)"
      ;;
  esac
fi

# With --model a session may go by its own name: a planner's (its folder on no orchestrator's branch), else prd-<topic>.
if [[ -n $model && $topic == plan-?* && $(git -C "$loops/$topic" branch --show-current 2>/dev/null) != "$prd_prefix$topic" ]]; then
  log_name=$topic log_topic=${topic#plan-}
  [[ -z $mid_wave ]] || refuse "rotate: --mid-wave is for an orchestrator; $topic is a planner"
  [[ -d $loops/$topic ]] || refuse "rotate: no plan worktree $topic in $loops; nothing was ended"
  check_model plan
  pid=$(node "$bin/sessions/sessions.ts" live "$topic" 2>/dev/null) && [[ $pid =~ ^[0-9]+$ ]] ||
    refuse "rotate: no session to end: no live record $topic ($prd_cmd open $topic --model $model starts it on that model)"
  line="cd $(printf %q "$loops/$topic") && $(printf %q "$bin/sessions/rotate-into.sh") $topic $pid$model_line"
  [[ -z $reason ]] || line+=" --reason $(printf %q "$reason")"
  echo "Rotating $topic: pid $pid (from its record): a new planner of ${topic#plan-} opens on $model (a fresh session, not a resume)."
  start_into "$line" "$topic"
  rotate_log opened
  exit 0
fi
[[ -z $model || $topic != prd-?* || -d $loops/$topic ]] || topic=${topic#prd-}

here=$(here_name)
here_topic=""
[[ -n $here && $(git -C "$loops/$here" branch --show-current 2>/dev/null) == "$prd_prefix"* ]] && here_topic=$(topic_of "$here")
topic=${topic:-$here_topic}
[[ -n $topic ]] || die "rotate: name a topic, or run it inside a PRD's worktree"
dir=$loops/$topic
# A worktree folder that is gone while origin has the topic's branch (pushed each tick, RISA-4171): made
# again first, from origin's branch when the local one went with it (commands/new.sh's cut).
if [[ ! -e $dir ]] && git -C "$main" ls-remote --exit-code origin "refs/heads/$prd_prefix$topic" >/dev/null 2>&1; then
  echo "rotate: $dir is gone and origin has $prd_prefix$topic: making the worktree again"
  # Checked and claimed first, as any start by hand (commands/hand-start.ts, RISA-6299): on a machine that lacks what
  # the topic needs, or with another holding it, nothing is made.
  claimed=$(cd "$main" && node "$bin/commands/hand-start.ts" claim "$topic") ||
    die "rotate: $topic's worktree isn't made again here (above); no session was ended or opened"
  # A step after the worktree that failed (its install, a stack) leaves the worktree: the test below decides.
  (cd "$main" && RISA_NEW_AGAIN=1 "$bin/commands/new.sh" prd "$topic") ||
    echo "rotate: making $dir again didn't finish (above)" >&2
  [[ -e $dir || $claimed != claimed ]] ||
    (cd "$main" && node "$bin/commands/hand-start.ts" give-back "$topic") || true
fi
[[ $(git -C "$dir" branch --show-current 2>/dev/null) == "$prd_prefix$topic" ]] || die "rotate: no PRD worktree for $topic ($dir on $prd_prefix$topic)"
name=prd-$topic
log_name=$name log_topic=$topic
check_model prd

plan=plans/$topic-plan.md
[[ -z $(git -C "$dir" status --porcelain -- "$plan" 2>/dev/null) ]] ||
  refuse "rotate: $plan has uncommitted changes: commit _Status_ first, so the fresh session reads where you are"
# What the areas above say of the topic, in one node start (commands/rotate-front.ts plan): its plan's
# unsaved edits, its outstanding runs (not mid-wave) and its plan's rows, for the reads below. Best effort.
f_saved="" f_out=5 f_runs="" f_rows="[]"
facts=$(cd "$main" && node "$bin/commands/rotate-front.ts" plan "$topic" "$main" "$dir" "$dir/$plan" ${mid_wave:+--mid-wave} 2>/dev/null) || true
while IFS=$'\t' read -r k v; do
  case $k in
    unsaved) f_saved+=${f_saved:+$'\n'}$v ;;
    outstanding) f_out=$v ;;
    outstanding-runs) f_runs=$v ;;
    rows) f_rows=$v ;;
  esac
done <<<"$facts"
# A store topic's pulled plan is excluded from git: its unsaved edits hold the same way.
# A status that can't be read (no config, no store) holds nothing.
[[ -z $f_saved ]] ||
  refuse "rotate: $topic's plan has unsaved changes (${f_saved#unsaved: }): $backlog_cmd plans save $topic first, so the fresh session reads where you are"

# The topic's slice worktrees, by number: the facts below read whether each runs headless.
slice_dirs=() slice_branches=() slice_nums=()
for d in "$loops"/*/; do
  b=$(git -C "$d" branch --show-current 2>/dev/null) || continue
  [[ $b == "$slice_prefix$topic/"* ]] || continue
  slice_dirs+=("$d") slice_branches+=("$b") slice_nums+=("${b##*/}")
done
# What the rest reads of the sessions, in one node start (sessions/rotate-facts.ts, RISA-3710: each was its
# own, ~2 s a rotation): the held slices of the plan's rows, which slices run headless, the session's live
# pid and the fresh session's Remote Control name. Best effort, each read as its old call's failure read.
f_held="" f_headless="" f_pid="" f_shown=""
facts=$(cd "$main" && node "$bin/sessions/rotate-facts.ts" rotation "$topic" "$name" "${project_name:-}" \
  ${slice_nums[@]+"${slice_nums[@]}"} 2>/dev/null <<<"$f_rows") || true
while IFS=$'\t' read -r k v; do
  case $k in
    held) f_held=$v ;;
    headless) f_headless=$v ;;
    pid) f_pid=$v ;;
    shown) f_shown=$v ;;
  esac
done <<<"$facts"

# A wave's run decides whether its slices have more to do: no new session until it's back.
if [[ -z $mid_wave ]]; then
  case $f_out in
    0) ;;
    10) refuse "rotate: $topic has a requested run with no verdict: $f_runs. Wait for it, or pass --mid-wave on the user's word" ;;
    *) refuse "rotate: can't tell whether $topic has a requested run out (GitHub can't be read). Try again, or pass --mid-wave on the user's word" ;;
  esac
fi

# A slice whose slice-<topic>-<n> record is live and headless (commands/slice-front.ts live) is its own
# session: it outlives this one, so it neither stops a plain rotate nor is held (RISA-912).
# A merged slice (slice_merged) with a clean tree is done: the handbook keeps its worktree until
# the wave's run is green, and the context hook says to rotate then, so it counts for nothing
# (RISA-1338). Unmerged commits or uncommitted changes to tracked files still count; untracked
# files don't (test output, a copied env file: rotate removes nothing, so nothing is lost), and
# the refusal names each counted worktree's reason (RISA-1420). A clean worktree whose only reason
# is unmerged commits and whose _Status_ row reads `held` (handed off, merged later on purpose) is
# kept: it stops nothing, and the output names it (RISA-1711).
slices="" headless="" kept="" counted=()
# Best effort: a plan that can't be read holds nothing.
held_nums=" $f_held "
for i in ${slice_dirs[@]+"${!slice_dirs[@]}"}; do
  d=${slice_dirs[$i]} b=${slice_branches[$i]}
  dirty=$(git -C "$d" status --porcelain --untracked-files=no 2>/dev/null | wc -l | tr -d ' ')
  if slice_merged "$d" && ((dirty == 0)); then
    continue
  fi
  if [[ " $f_headless " == *" ${b##*/} "* ]]; then
    headless+="${headless:+ }$(basename "$d")"
  elif ((dirty == 0)) && [[ $held_nums == *" ${b##*/} "* ]] &&
    [[ -n $(git -C "$d" rev-list -n 1 "$(parent_of "$b")..HEAD" 2>/dev/null) ]]; then
    kept+="${kept:+ }$(basename "$d")"
  else
    slices+="${slices:+ }$(basename "$d")"
    why=()
    if ! slice_merged "$d"; then
      if [[ -n $(git -C "$d" rev-list -n 1 "$(parent_of "$b")..HEAD" 2>/dev/null) ]]; then
        why+=("unmerged commits")
      else
        why+=("no commits yet")
      fi
    fi
    ((dirty == 0)) || why+=("uncommitted changes in $dirty file$( ((dirty == 1)) || echo s)")
    counted+=("$(basename "$d"): $(IFS=,; echo "${why[*]}" | sed 's/,/, /g')")
  fi
done
if [[ -n $slices && -z $mid_wave ]]; then
  refuse "rotate: slice worktrees of $topic still exist ($(IFS=';'; echo "${counted[*]}" | sed 's/;/; /g')): merge them first, or pass --mid-wave on the user's word (their agents end too)"
fi

# The record's live pid; the ancestor only from the topic's own worktree, and never a claude
# with a live record of its own under another name (RISA-4268: a coordinator's shell in the PRD
# worktree ended the coordinator). The facts are best effort, so the record is read once more
# here (sessions.ts self --named: the named record first, namedTarget).
named_rc=0 found=""
if [[ -z $f_pid ]]; then
  found=$(node "$bin/sessions/sessions.ts" self "$name" --named 2>&1) || named_rc=$?
  found=${found##*$'\n'}
fi
if [[ -n $f_pid ]]; then
  pid=$f_pid how="its record"
elif ((named_rc == 0)) && [[ ${found#* } == record ]]; then
  pid=${found%% *} how="its record"
elif [[ $here_topic == "$topic" ]] && ((named_rc == 3)); then
  refuse "rotate: $found"
elif [[ $here_topic == "$topic" ]] && ((named_rc == 0)); then
  pid=${found%% *} how="the calling shell's ancestor claude"
elif [[ $here_topic == "$topic" ]]; then
  refuse "rotate: no session to end: no live record $name, and this shell isn't under a claude process"
else
  refuse "rotate: no session to end: no live record $name (without one, run it from $topic's own session)"
fi

# A standing topic with no slice in flight and nothing runnable waiting closes instead (RISA-952):
# a fresh session would hold the lane idle. Its rm (from the main checkout, so no shell is left in
# a removed directory) leaves the row standing, not done; then the session ends here.
# Only after a landing: not mid-wave, and nothing but docs past the branch's last landing in the
# trunk. commands/close-verdict.ts closes reads that, the registry and the dispatcher's facts, and says:
# 4, a replan close now (RISA-998: only on the trunk, and only for a branch that merges cleanly, so
# rm --replan lands its Markdown tail and the branch it deletes is merged); a replan that waits says why,
# then the standing verdict (or a numbered fix topic's): 0 closes, 1 rotates, anything else couldn't be told.
if [[ -z $mid_wave && -z $slices && -z $headless && -z $kept ]]; then
  rc=0 waits="" why="" next="the dispatcher starts it again when it has work"
  closes=$(node "$bin/commands/close-verdict.ts" closes "$topic" "$main" "$trunk" "$prd_prefix$topic") || rc=$?
  while IFS=$'\t' read -r k v; do
    case $k in waits) waits=$v ;; why) why=$v ;; next) next=$v ;; esac
  done <<<"$closes"
  [[ -z $waits ]] || echo "The replan of $topic waits: $waits. Rotating as usual."
  if ((rc == 4)); then
    rc=0
    hold_ending
    out=$(cd "$main" && "$bin/commands/rm.sh" "$topic" --replan --held-by=$$) || rc=$?
    if ((rc == 0)) && grep -q "^Marked $topic done" <<<"$out"; then
      echo "Replan dropped: $topic is done."
    elif ((rc == 0)); then
      echo "Closing $name for a replan: the dispatcher plans $topic again from the trunk."
    fi
    [[ -z $out ]] || echo "$out"
    ((rc == 0)) || refuse "rotate: closing $topic for a replan failed (above); $name was left running"
    model_unused
    echo "Ending $name (pid $pid): its worktree is gone."
    # Logged before the end: ending the caller's own session may take this script with it.
    rotate_log replan
    end_session "$pid" "$name" "$ending"
    exit 0
  fi
  case $rc in
    0)
      echo "Closing $name instead of rotating: $why ($next)."
      hold_ending
      (cd "$main" && "$bin/commands/rm.sh" "$topic" --held-by=$$) || refuse "rotate: closing $topic failed (above); $name was left running"
      model_unused
      echo "Ending $name (pid $pid): its worktree is gone."
      # Logged before the end: ending the caller's own session may take this script with it.
      rotate_log closed
      end_session "$pid" "$name" "$ending"
      exit 0
      ;;
    1) [[ -z $why ]] || echo "$topic isn't closed: $why." ;;
    *) echo "rotate: couldn't tell whether $topic has anything runnable ($why): rotating as usual" >&2 ;;
  esac
fi

# A context rotation under the hard limit waits for the slices still at work (B-877).
if [[ -n $mid_wave && $reason == context && -n $slices ]]; then
  nums=()
  for s in $slices; do nums+=("${s##*-}"); done
  rc=0
  held=$(node "$bin/sessions/rotate.ts" context-hold "$name" "$pid" "${nums[@]}" <<<"$f_rows") || rc=$?
  ((rc != 1)) || refuse "rotate: a context rotation under the hard limit waits for the slices still at work ($held): each would come back as a --continue agent that reloads its base and reruns its check. Drain first: merge their hand-offs, then plain rotate (past the hard limit it goes ahead; on the user's word, --reason user)"
fi

line="cd $(printf %q "$dir") && $(printf %q "$bin/sessions/rotate-into.sh") $name $pid$model_line"
[[ -z $reason ]] || line+=" --reason $(printf %q "$reason")"
# rotate-into.sh opens an orchestrator under its own name (the facts' shown, as shown phrases it).
as=""
[[ -z $f_shown ]] || as=$(printf ' as "%s" on Remote Control' "$f_shown")
echo "Rotating $name: pid $pid (from $how)${slices:+, mid-wave (the agents of $slices end too)}${headless:+, leaving $headless running headless}${kept:+, leaving $kept held unmerged}${model:+, on $model}${as:+: the fresh session opens$as}."
[[ -z $self ]] || handoff "$line" "$name" "$pid" "$as"
start_into "$line" "$name"
rotate_log opened
