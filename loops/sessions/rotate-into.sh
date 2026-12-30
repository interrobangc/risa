#!/usr/bin/env bash
# Replace a session with a fresh one under the same name: the line `rotate` (sessions/rotate.sh)
# runs detached, in its own process session, its output in <sessions>/<name>.rotate.log (never
# run inside the session it ends). Every fresh session is a Claude Code background session
# (session.sh --headless: `claude --bg`, no tab), reached from Remote Control.
#
#   rotate-into.sh prd-<topic> <old pid> [--reason <text>]
#   rotate-into.sh backlog[-<name>]|researcher-<name>|lead-<area> <old pid> [--reason <text>] [--brief <file> | --no-brief] [--captain <C>]
#   rotate-into.sh inbox <old pid> [--reason <text>]
#   rotate-into.sh slice-<topic>-<n> <old pid> [--reason <text>] [--brief <file>]
#   rotate-into.sh plan-<topic> <old pid> [--reason <text>] [--brief <file>]
#   … [--waiter <pid>] [--model <model>]
#
# --waiter (RISA-2216) is the pid of the `rotate --self` that started this run and waits on its
# start: gone by step 1 (stopped, given up, killed), the run refuses before it marks anything,
# its reason in the refusal file, and exits 0; nothing is ended. Without it (plain rotate, the
# dispatcher's, a hand-run line) nothing is checked.
# --model (not a slice's or the inbox's) is the model named for the fresh session, which keeps it.
# A backlog session needs its live record at that pid (else nothing is ended).
# It reopens fresh in the main checkout with the backlog prompt, on the record's
# model and Remote Control name; --brief leads the prompt; --no-brief (the dispatcher,
# when none was written) says so at its top.
# With an inbox store (the config's inbox group), --brief is also put to the store
# (store/brief-home.ts, <folder>/brief-<name>.md) before the prompt is built and dropped
# (emptied) once the start succeeded; a store that fails or takes over 20 s warns once and the
# hand-off goes on with the local file. Nothing here reads a brief from the store.
# A slice's --brief is put the same way before its start and dropped once the start
# succeeded; a failed start keeps both copies for --restart (commands/slice-front.ts reads
# the local draft, else the store's copy, on any machine).
# A researcher-<name>, whose record has role researcher (session-roles, RISA-2082) reopens
# the same way with --role researcher and the researcher prompt (prompt.sh researcher
# <name>), the brief leading it; --no-brief adds nothing there. A lead-<area> (role lead) does as a researcher. One whose role is task
# refuses before anything ends: a task never rotates.
# The main one (backlog) reopens under a new captain's name (captain.ts): the
# --captain rotate drew, else one drawn here, unlike the last.
# The inbox session (its live record at that pid, too) reopens through the front door's inbox
# arm (commands/start-arms.ts, RISA-4100) in its recorded directory, as `inbox --headless --dir
# <dir>` from this checkout: the hop to the inbox keeper's checkout, the inbox prompt, the inbox's
# own model (roles/table.ts and the machine's inboxModel, never the record's, which may be an older default), no brief.
# Before step 1 the arm's --check runs its checks (the folder outside any repository, no
# CLAUDE.md, CLAUDE.local.md or AGENTS.md at or above it): one failing refuses, nothing ended.
# The keeper's checkout, the model and the Node version it read go to the start, which runs
# straight from that checkout (RISA_INBOX_FROM), so a rotation reads each once (RISA-4573).
# The steps:
#
# 1. Marks the record (.loops/.sessions/<name>.json) rotating, making one for an
#    orchestrator when there is none (a session started before session.sh), so an opener or
#    recovery that runs while this is cut short starts fresh, never --continue. Then it closes the
#    session to phone chat and waits while its turn holds a phone message, 3 minutes at most
#    (rotate-facts.ts chat-close, RISA-5548); a fault there costs the wait, never the rotation.
#    A refusal before it ("nothing was ended") is also written to
#    <sessions dir>/<name>.refused as "<old pid>\t<reason>", which `rotate
#    --self` waits on (it reads and removes it), since this runs detached.
# 2. Ends the old pid: a background session's record (headless, at that pid: its pid the
#    record's, or the one the daemon moved it to) through `headless.ts stop <name>` (claude
#    stop <bgId> under the record's config folder; it writes ended), else TERM. Where that stop fails
#    twice before the program was asked, nothing is ended and the rotation is over (RISA-5708). Then a wait
#    of up to RISA_ROTATE_WAIT seconds (default 20) for it to go, KILL after it, and, for a
#    record session.sh wrote in the foreground, for that session.sh to record the end, so
#    that write can't land on the new record. Then the old pid's mail waits and `asks --watch`
#    are stopped by that exact pid (rotate-facts.ts after-end, RISA-4347).
# 3. Starts the fresh session headless (`session.sh <name> --headless`) in its folder: an
#    orchestrator with the resume prompt (prompt.sh orchestrator <topic> --resume), plus --auto
#    when the record or the plan's _Status_ says run-through, --managed when the record is the
#    dispatcher's, and its model (below): always fresh, never --continue.
#    session.sh clears rotating as it starts. The brief (a backlog session's or a planner's)
#    is deleted, and the store's copy dropped, only once the start succeeded. A start that
#    fails clears rotating and exits 1, naming it and `open` to start it again, the brief
#    kept, its path in the line (RISA-4043).
#
# A slice (RISA-912: rotate --self from its own session) needs its live headless record of
# kind slice at that pid. Step 3 is `commands/slice-front.ts start <topic> <n> --continue
# --rotation [--brief <file>]` in its worktree: the brief leading its prompt (deleted once it
# started). Before step 1 it claims the slice's slot while the old session holds it
# (RISA-3646), so the successor's --continue prompt waits for no slot. A start that fails
# clears rotating, gives the claim back and leaves its reason in the refusal file, as a
# refusal before step 1 does, and keeps the brief: `risa slice <topic> <n> --restart` starts
# it again.
# A planner (plan-<topic>, RISA-1395: rotate --self from its own session) needs
# its live record of kind plan at that pid. Step 3 is `prd plan <topic> --open`'s
# session in .loops/plan-<topic>: session.sh plan-<topic> with the planning prompt
# (prompt.sh plan <topic>, --auto when the record was run-through), --managed when
# the record is the dispatcher's, on its model (below)
# and Remote Control name: always fresh, never --continue. --brief leads the prompt
# under "Brief from the session before".
# The fresh session's model and program are the one choice every start asks (start-choice.ts), by the old
# one's record and its topic's row, and its record says who chose it (session.sh --model-by).
# A session whose record names another program (cli codex; codex-adapter-4) is ended that program's way, by
# `headless.ts stop` (its run's process tree). One that goes on with another program starts as
# `session.sh <name> --headless --cli codex` with the role's model (none known, no --model: Codex's default,
# RISA-4044), no Remote Control name (Codex has none) and the prompt rendered with
# RISA_AGENT_CLI=codex (its Codex section), a planner's brief on top.
set -euo pipefail
bin=$(cd "$(dirname "$0")/.." && pwd)
# lib.sh's reads of the machine and project configs, when not in its cache, come with this script's
# facts in one node start (lib.sh read_ahead, RISA-4615).
# shellcheck disable=SC2034 # lib.sh reads it
lib_reads=("$bin/commands/rotate-front.ts" "$@")
# shellcheck source=../shared/lib.sh
source "$bin/shared/lib.sh"
# shellcheck source=end-own.sh
source "$bin/sessions/end-own.sh"
export RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions}
wait_secs=${RISA_ROTATE_WAIT:-20}

usage="usage: rotate-into.sh prd-<topic>|plan-<topic>|backlog[-<name>]|researcher-<name>|lead-<area>|inbox|slice-<topic>-<n> <old pid> [--reason <text>] [--brief <file> | --no-brief] [--captain <C>] [--waiter <pid>] [--model <model>]"
name=${1:-} old=${2:-}
[[ $name =~ ^[a-z0-9][A-Za-z0-9._-]*$ && $old =~ ^[0-9]+$ ]] || die "$usage"
# What the name says (kind, topic, slice_n, and hands_off, empty for a kind that never rotates:
# agent roles' word), its record, its live pid, run-through, the brief's check and the successor's
# start words, read in one node start (commands/rotate-front.ts, RISA-3719): rec_found, rec_<field>,
# live_pid, plan_auto, brief_why, start_words. A node start per field cost a rotation seconds. Read ahead
# with the configs (its start) for this repo and sessions folder: no second start.
if [[ -n $ahead_facts && $ahead_facts_at == "$main"$'\n'"$RISA_SESSIONS_DIR" ]]; then
  facts=$ahead_facts
else
  facts=$(node "$bin/commands/rotate-front.ts" facts "$main" "$loops" "$@") || facts=""
fi
kind="" topic="" slice_n="" hands_off="" model_by="" start_why="" start_words=()
eval "$facts"
[[ -z $facts || -n $hands_off ]] || die "$usage"
shift 2
# A refusal before step 1 is also left where `rotate --self` reads it (sessions/rotate.ts refusalFile):
# it runs detached, so no one sees this shell's last line (RISA-1082).
refused=$RISA_SESSIONS_DIR/$name.refused
die() {
  [[ -z $refused ]] || { mkdir -p "$RISA_SESSIONS_DIR" && printf '%s\t%s\n' "$old" "$*" >"$refused"; } 2>/dev/null || true
  echo "$*" >&2
  exit 1
}
reason="" brief="" no_brief="" captain="" waiter="" model=""
while (($#)); do
  case $1 in
    --reason) reason=${2:?--reason <text>}; shift ;;
    --brief) brief=${2:?--brief <file>}; shift ;;
    --no-brief) no_brief=1 ;;
    --captain) captain=${2:?--captain <C>}; shift ;;
    --waiter) waiter=${2:?--waiter <pid>}; shift ;;
    --model) model=${2:?--model <model>}; shift ;;
    *) die "rotate-into: unknown option $1 ($usage)" ;;
  esac
  shift
done
[[ -n $facts ]] || die "rotate-into: couldn't read $name's record; nothing was ended"
[[ -z $start_why ]] || die "rotate-into: $start_why; nothing was ended"
[[ -z $waiter || $waiter =~ ^[0-9]+$ ]] || die "rotate-into: --waiter takes a pid ($waiter)"
[[ -z $brief || -z $no_brief ]] || die "rotate-into: --brief or --no-brief, not both"
[[ -z $captain || $name == backlog ]] || die "rotate-into: --captain is for the main backlog session, not $name"
[[ -z $captain || $captain =~ ^[A-Za-z]+$ ]] || die "rotate-into: --captain takes a captain's name ($captain)"
[[ -z $model || ($hands_off != branch && $hands_off != line) ]] || die "rotate-into: no model can be named for $name; nothing was ended"
dir=$main
if [[ $hands_off == branch ]]; then
  dir=$loops/$topic-$slice_n
  [[ -z $no_brief ]] || die "rotate-into: --no-brief is for a backlog session"
  [[ -d $dir ]] || die "rotate-into: no worktree $topic-$slice_n in $loops; nothing was ended"
elif [[ $hands_off == line ]]; then
  [[ -z $brief && -z $no_brief ]] || die "rotate-into: the inbox session hands off with no brief"
elif [[ $hands_off == plan ]]; then
  dir=$loops/$name
  [[ -z $no_brief ]] || die "rotate-into: --no-brief is for a backlog session"
  [[ -d $dir ]] || die "rotate-into: no worktree $name in $loops; nothing was ended"
elif [[ $hands_off == status ]]; then
  dir=$loops/$topic
  [[ -z $brief && -z $no_brief ]] || die "rotate-into: an orchestrator hands over through _Status_, not a brief"
  [[ -d $dir ]] || die "rotate-into: no worktree $topic in $loops"
fi

sessions() { node "$bin/sessions/sessions.ts" "$@"; }

auto=""
[[ $rec_auto == true || -n $plan_auto ]] && auto=1
if [[ $kind == backlog || $kind == inbox || $kind == slice || $kind == plan ]]; then
  [[ $rec_kind == "$kind" ]] || die "rotate-into: $name has no $kind record; nothing was ended"
  [[ $live_pid == "$old" ]] || die "rotate-into: pid $old isn't $name's live session; nothing was ended"
  [[ -z $brief || -z $brief_why ]] || die "rotate-into: $brief_why; nothing was ended"
fi
# A backlog session's role (session-roles, RISA-2082): a task never rotates (one short known
# run); a researcher or a lead reopens with its role and prompt. Only backlog-<name> carries one.
role=""
[[ $kind != backlog || $name == backlog ]] || role=$rec_role
# Its mark goes with it (RISA-5728); a record with none, from before there were marks, comes out unmarked.
# Read again just before the start: the user may have it marked until this run says it is rotating.
interactive="" came_unmarked=""
[[ $role != task ]] ||
  die "rotate-into: $name is a task session, which never rotates (one short known run): it finishes its step, tells the coordinator what is left and ends; nothing was ended"
managed=""
[[ $rec_managed == true ]] && managed=1
# An inbox successor starts through the inbox arm (RISA-4100): its checks before anything ends.
inbox_args=() inbox_keeper="" inbox_model="" inbox_node=""
if [[ $kind == inbox ]]; then
  inbox_args=(--headless)
  [[ -z $rec_dir ]] || inbox_args+=(--dir "$rec_dir")
  [[ -z $managed ]] || inbox_args+=(--managed)
  code=0
  out=$(cd "$main" && node "$bin/commands/cli.ts" inbox --check "${inbox_args[@]}" 2>&1) || code=$?
  if ((code != 0)); then
    why=$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -1)
    die "rotate-into: the inbox's start would fail (${why:-exit $code}); nothing was ended"
  fi
  while IFS=$'\t' read -r mark key value; do
    [[ $mark == inbox-check ]] || continue
    case $key in keeper) inbox_keeper=$value ;; model) inbox_model=$value ;; node) inbox_node=$value ;; esac
  done <<<"$out"
fi
# A background session's record at that pid: its end is headless.ts stop's, not a signal's.
# Its pid is the record's, or the one the daemon moved it to (sessions.ts live resolves it).
headless=""
[[ $rec_headless == true ]] && [[ $rec_pid == "$old" || $live_pid == "$old" ]] && headless=1
[[ $kind != slice || -n $headless ]] || die "rotate-into: $name isn't a headless slice at pid $old; nothing was ended"
# Its session.sh will write ended when the old pid exits (only when the record is its).
wrapped=""
[[ -z $headless && -n $rec_found && $rec_pid == "$old" && -z $rec_ended ]] && wrapped=1

# Gone, or a zombie waiting for its parent.
alive() { local s; s=$(ps -o stat= -p "$1" 2>/dev/null) || return 1; [[ -n $s && $s != Z* ]]; }
# A slice's successor starts on its predecessor's slot (RISA-3646): the slot is claimed for the
# slice's worktree while the old session still holds it (commands/rotate-front.ts slot --claim, in
# the folder build/slot-wait.ts reads), so the --continue prompt finds the claim in force and
# waits for none; the successor's start spends it. A claim not taken says so: the prompt waits.
# Taken before the waiter's check below: the slot lock can hold it past rotate --self's own wait.
slot_path=""
release_slot() {
  [[ -z $slot_path ]] || node "$bin/commands/rotate-front.ts" slot --main "$main" --release "$slot_path" >/dev/null 2>&1 || true
}
if [[ $kind == slice ]]; then
  slot_path=$rec_dir
  [[ -n $slot_path ]] || slot_path=$dir
  slot_line=$(node "$bin/commands/rotate-front.ts" slot --main "$main" --claim "$slot_path") || slot_line=""
  case ${slot_line%% *} in
    held | ok) ;;
    *)
      echo "rotate-into: couldn't carry $name's slice slot to its successor (${slot_line:-the claim failed}): its --continue prompt may wait for one" >&2
      slot_path=""
      ;;
  esac
fi
# The rotate --self that asked is gone (RISA-2216): its session carries on, so this run must not
# end it minutes later. A refusal like the others, but exit 0: this run has nothing left to do.
if [[ -n $waiter ]] && ! alive "$waiter"; then
  why="rotate-into: the rotate --self that asked (pid $waiter) has stopped; nothing was ended"
  release_slot
  { mkdir -p "$RISA_SESSIONS_DIR" && printf '%s\t%s\n' "$old" "$why" >"$refused"; } 2>/dev/null || true
  echo "$why" >&2
  exit 0
fi
# Marked, then asked whether its worktree is being removed: that looks for the mark.
going="" code=0 fields=(rotating=true)
[[ -n $rec_found ]] || fields=(kind=prd topic="$topic" rotating=true)
going=$(sessions set "$name" "${fields[@]}" --in "$dir" 2>&1) || code=$?
((code == 0 || code == 4)) || die "$going"
((code == 4)) || { [[ -z $going ]] || echo "$going" >&2; going=""; }
refused=""
case $kind in
  prd) what="the resume prompt" ;;
  inbox) what="the inbox prompt" ;;
  slice) what="the --continue prompt${brief:+ and the brief}" ;;
  plan) what="the planning prompt${brief:+ and the brief}" ;;
  *) what="the ${role:-backlog} prompt${brief:+ and the brief}" ;;
esac
echo "Rotating $name${reason:+ ($reason)}: ending pid $old, then a fresh headless session with $what${agent_label:+ on $agent_label}${auto:+ (run-through)}."

# The old turn's rest, when it holds a phone message (step 1); a session with no chat files has none.
# In that time it may have ended and another process taken its name (a new launch, or its own resumed), which is never this run's to end.
replaced() { ends_nothing "$name is another process's now, no longer pid $old's"; }
# ends_nothing WHY → gives this run up with the old session left as it was.
ends_nothing() {
  release_slot
  # The same record where its service only moved it to another pid: it goes on, so no longer as one being replaced.
  [[ -z $rec_pid ]] || sessions set "$name" --if-pid "$rec_pid" rotating= >/dev/null 2>&1 || true
  [[ ! -d ${RISA_SESSIONS_DIR%/*}/.chat/$name ]] ||
    node "$bin/sessions/rotate-facts.ts" chat-reopen "$name" "$rec_process" || true
  die "rotate-into: $1; nothing was ended"
}
# A worktree on its way out takes no fresh session (removal-hold.ts, RISA-5882).
[[ -z $going ]] || ends_nothing "$going"
code=0
[[ ! -d ${RISA_SESSIONS_DIR%/*}/.chat/$name ]] ||
  node "$bin/sessions/rotate-facts.ts" chat-close "$name" "$rec_process" || code=$?
((code != 3)) || replaced

if [[ -n $headless ]]; then
  code=0
  stop_headless "$name" ${rec_process:+"$rec_process" "$old"} || code=$?
  ((code != 3)) || replaced
  ((code != 5)) || ends_nothing "the stop of $name failed before its program was asked to stop it"
  ((code == 0)) ||
    echo "rotate-into: the headless stop of $name failed: ending pid $old by signal." >&2
else
  kill -TERM "$old" 2>/dev/null || true
fi
for ((i = 0; i < wait_secs * 5; i++)); do
  alive "$old" || break
  sleep 0.2
done
if alive "$old"; then
  kill -KILL "$old" 2>/dev/null || true
  if [[ -n $headless ]]; then
    echo "pid $old outlived its stop for ${wait_secs}s: killed it."
  else
    echo "pid $old ignored TERM for ${wait_secs}s: killed it."
  fi
  for ((i = 0; i < 50; i++)); do alive "$old" || break; sleep 0.2; done
  if alive "$old"; then
    # This rotation is over: marked still, the --restart it names would wait out the grace (RISA-3511).
    [[ $kind != slice ]] || { sessions set "$name" rotating= >/dev/null 2>&1 || true; release_slot; }
    [[ $kind == slice ]] && die "rotate-into: pid $old is still running; no fresh session was started (${prd_cmd} slice $topic $slice_n --restart starts it again)"
    die "rotate-into: pid $old is still running; $name is left marked rotating (${prd_cmd} open ${topic:-$name} starts it fresh)"
  fi
fi
# One node start polls the wrapper's end (up to 10 s, when wrapped), not two a poll, then stops the
# old session's mail waits and `asks --watch` by its exact pid (RISA-4347).
node "$bin/sessions/rotate-facts.ts" after-end "$name" "$old" "$([[ -n $wrapped ]] && echo 10 || echo 0)" || true

# The old session has ended: its fresh one is started past any removal's hold since (removal-hold.ts, RISA-5882).
export RISA_ROTATES=$name
cd "$dir"
# With an inbox store, a --brief is kept there too until the fresh session has it
# (store/brief-home.ts, from this checkout's config: exit 2 is no store, the brief stays
# local); a store that fails or takes over 20 s costs its copy, never the hand-off.
put_brief() {
  local code=0 out why
  out=$(node "$bin/store/brief-home.ts" put "$name" --file "$brief" --timeout 20 2>&1) || code=$?
  ((code != 0)) || return 0
  if ((code != 2)); then
    why=$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -1)
    echo "rotate-into: the brief didn't reach the private store (${why:-exit $code}): handing off with the local copy" >&2
  fi
  return 1
}
drop_brief() {
  local code=0 out why
  out=$(node "$bin/store/brief-home.ts" drop "$name" --timeout 20 2>&1) || code=$?
  ((code != 0)) || return 0
  why=$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -1)
  echo "rotate-into: couldn't drop the brief's copy in the private store (${why:-exit $code}); left there, it never leads a prompt" >&2
}

if [[ $kind == slice ]]; then
  # The launcher starts it in its worktree, headless.
  # The store's copy is put first (from the main checkout's config) and kept until the start succeeded.
  stored=""
  [[ -z $brief ]] || ! (cd "$main" && put_brief) || stored=1
  code=0
  out=$(node "$bin/commands/slice-front.ts" start "$topic" "$slice_n" --continue --rotation ${brief:+--brief "$brief"} 2>&1) || code=$?
  [[ -z $out ]] || echo "$out"
  if ((code == 0)); then
    [[ -z $brief ]] || rm -f "$brief"
    [[ -z $stored ]] || (cd "$main" && drop_brief)
    exit 0
  fi
  why=$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -1)
  sessions set "$name" rotating= >/dev/null 2>&1 || true
  release_slot
  refused=$RISA_SESSIONS_DIR/$name.refused
  die "rotate-into: the fresh start of $name failed (${why:-exit $code}); pid $old was stopped: ${prd_cmd} slice $topic $slice_n --restart starts it again"
fi
# The brief kept until the start succeeded (RISA-4043): a failed start keeps it for the next open.
kept_brief="" stored=""
# start_fresh ARGS… → session.sh ARGS (a headless start) in this folder. Started: the brief and
# the store's copy go, and this exits 0. Failed: rotating is cleared, the brief left where it
# is (session.sh drops .loops/.briefs/<name>.md only once its launch succeeded, RISA-4104), and
# this exits 1, naming it. No copy is made aside, so none is left by a kill mid-start (RISA-4103).
# The inbox's start is the front door's inbox arm (starter), not session.sh itself.
starter=("$bin/sessions/session.sh")
start_fresh() {
  local code=0 out why again=$name
  [[ $kind != prd ]] || again=$topic
  out=$("${starter[@]}" "$@" 2>&1) || code=$?
  if ((code == 0)); then
    [[ -z $kept_brief ]] || rm -f "$kept_brief"
    [[ -z $stored ]] || drop_brief
    # The keeper hop may have started it on the keeper's record: this one is not left rotating.
    [[ $kind != inbox ]] || sessions set "$name" rotating= >/dev/null 2>&1 || true
    echo "$name rotated into a fresh headless session${agent_label:+ on $agent_label}."
    # The user may talk to it daily, and it no longer answers them itself (RISA-5749).
    [[ -z $came_unmarked ]] || node "$bin/commands/session-front.ts" unmarked "$name" ||
      echo "rotate-into: the main backlog session wasn't told that $name is no longer interactive (the line above): on the user's word, $prd_cmd session mark $name --interactive" >&2
    exit 0
  fi
  why=$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -1)
  sessions set "$name" rotating= > /dev/null 2>&1 || true
  echo "rotate-into: the headless start of $name failed (${why:-exit $code}); pid $old was ended: ${prd_cmd} open $again starts it fresh${kept_brief:+; its brief is kept at $kept_brief}" >&2
  exit 1
}
if [[ $kind == inbox ]]; then
  # The front door's inbox arm, from this checkout: the keeper hop, the inbox model and prompt,
  # its recorded directory checked again, then session.sh.
  # --check's answers spare it the hop and the model's read; the records go where the hop puts them.
  start_inbox() (
    if [[ -n $inbox_keeper ]]; then
      cd "$inbox_keeper" || exit 1
      export RISA_INBOX_FROM=$main
      [[ $inbox_keeper -ef $main ]] || export RISA_SESSIONS_DIR=$inbox_keeper/.loops/.sessions
    fi
    [[ -z $inbox_node ]] || export RISA_NODE_SEEN=$inbox_node
    exec node "$bin/commands/cli.ts" inbox "$@"
  )
  [[ -z $inbox_model ]] || inbox_args+=(--model "$inbox_model")
  starter=(start_inbox)
  start_fresh "${inbox_args[@]}"
fi
# start_args REMOTE → args: the program's own words for the model and the Remote Control name
# (rotate-facts.ts start_words), REMOTE in the name's place; the prompt goes after them. The model is
# the facts' (a by-hand Fable orchestrator stays on Fable); none, no word of it and the CLI's own
# default (a Claude model is one Codex can't run, RISA-4044).
start_args() {
  local word
  args=()
  for word in ${start_words[@]+"${start_words[@]}"}; do
    [[ $word != "@remote@" ]] || word=$1
    args+=("$word")
  done
}
# Another program's prompt carries its section (sessions/prompt-facts.ts reads RISA_AGENT_CLI).
agent_env=()
[[ -z $agent_cli ]] || agent_env=(RISA_AGENT_CLI="$agent_cli")
if [[ $kind == backlog ]]; then
  remote=$rec_remote
  if [[ $name == backlog ]]; then
    # A new session, a new captain; with none drawn, Remote Control backlog rather than no session.
    remote=${captain:-$(node "$bin/sessions/captain.ts" next 2>/dev/null || echo backlog)}
  fi
  if [[ $name != backlog ]]; then
    # again FIELD SAVED → FIELD of its record as it is now, else SAVED, read before the old session ended, saying so (RISA-6007).
    again() {
      node "$bin/sessions/sessions.ts" get "$name" "$1" && return
      echo "rotate-into: $name's record couldn't be read again for $1: going by what it said before its session ended (${2:-nothing})" >&2
      printf '%s\n' "$2"
    }
    mark=$(again interactive "$rec_interactive")
    [[ $mark != true ]] || interactive=1
    if [[ $mark != true && $role != lead ]]; then
      # An earlier hand-over's that nobody was told of yet goes on under its own time (RISA-5756).
      came_unmarked=$(again cameUnmarked "$rec_cameUnmarked")
      [[ -n $mark || -n $came_unmarked ]] || came_unmarked=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    fi
  fi
  # The prompt names the captain (sessions/prompt-facts.ts personaFor); none drawn, no line.
  [[ $name != backlog || $remote == backlog ]] || export RISA_CAPTAIN=$remote
  # With an inbox store, the brief is kept there too until the fresh session has it
  # (store/brief-home.ts: exit 2 is no store, the brief stays local); a store that fails or
  # takes over 20 s costs its copy, never the hand-off.
  [[ -z $brief ]] || ! put_brief || stored=1
  # The old session is gone, so a brief that went bad now costs the brief, never the session.
  prompt=""
  # A researcher's prompt (prompt.sh researcher <name>, the name after its lead: researcher-, or backlog-
  # for one opened before researchers had names of their own); its brief leads it as the backlog's does.
  pkind=(backlog ${topic:+--name "$topic"})
  [[ $role != researcher && $role != lead ]] || pkind=("$role" "$topic") no_brief=""
  [[ -z $interactive ]] || pkind+=(--interactive)
  if [[ -n $brief ]]; then
    if prompt=$(env ${agent_env[@]+"${agent_env[@]}"} "$bin/prompt.sh" "${pkind[@]}" --brief "$brief"); then
      kept_brief=$brief
    else
      echo "rotate-into: couldn't read the brief $brief: starting without it" >&2
      prompt=""
    fi
  fi
  [[ -n $prompt ]] || prompt=$(env ${agent_env[@]+"${agent_env[@]}"} "$bin/prompt.sh" "${pkind[@]}" ${no_brief:+--no-brief})
  unset RISA_CAPTAIN
  start_args "${remote:-$name}"
  args+=("$prompt")
  start_fresh "$name" --kind backlog ${role:+--role "$role"} ${interactive:+--interactive} ${came_unmarked:+--came-unmarked "$came_unmarked"} ${managed:+--managed} ${model_by:+--model-by "$model_by"} --headless ${agent_cli:+--cli "$agent_cli"} -- "${args[@]}"
fi
if [[ $kind == plan ]]; then
  # prd plan <topic> --open's session: the planning prompt, fresh; the brief, if any, on top.
  prompt=$(env ${agent_env[@]+"${agent_env[@]}"} "$bin/prompt.sh" plan "$topic" ${auto:+--auto})
  if [[ -n $brief ]]; then
    if text=$(cat "$brief") && [[ -n ${text//[[:space:]]/} ]]; then
      prompt=$(printf '## Brief from the session before\n\nThe last session wrote this for you.\n\n%s\n\n---\n\n%s' "$text" "$prompt")
      kept_brief=$brief
    else
      echo "rotate-into: couldn't read the brief $brief: starting without it" >&2
    fi
  fi
  remote=$rec_remote
  start_args "${remote:-$name}"
  args+=("$prompt")
  set -- --kind plan --topic "$topic"
else
  start_args "$name"
  args+=("$(env ${agent_env[@]+"${agent_env[@]}"} "$bin/prompt.sh" orchestrator "$topic" --resume ${auto:+--auto})")
  set --
fi
start_fresh "$name" "$@" ${model_by:+--model-by "$model_by"} --headless ${agent_cli:+--cli "$agent_cli"} ${auto:+--auto} ${managed:+--managed} -- "${args[@]}"
