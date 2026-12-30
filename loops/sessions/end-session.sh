#!/usr/bin/env bash
# End a recorded session. (the end command)
#
#   end-session.sh [<name>]
#   end-session.sh <name> --twins
#   end-session.sh [<name>] --after-turn
#   end-session.sh <name> --judged <process> <pid>
#
# With a name (prd-<topic>, plan-<topic>, hotfix-<name>, backlog, recover): the live session its record names.
# With none, the calling shell's own session: the record of the worktree it is
# in when that is live, else the shell's ancestor claude process (a session
# started before session.sh, or one whose worktree `rm` has removed).
# Refuses when it finds neither. A finished session runs it as its last step;
# its tab closes when the session ends (a tab the opener made execs it).
#
# A record's pid is ended only once it checks out as that session's claude
# (sessions.ts target): under `session.sh <name>`, or running in the record's
# dir. A reopen the record doesn't name (its pid stale) ends the one live claude
# under `session.sh <name>` instead, and the record takes its pid; anything
# else (a pid that isn't the session's, two live sessions) is refused (B-810).
#
# It sends TERM, then KILL after RISA_END_WAIT seconds (default 10).
#
# --twins (RISA-1965) ends the unrecorded duplicates of a recorded session instead: every
# other live claude under `session.sh <name>` in the record's dir, the record's own pid
# (checked as above) left running and its record unchanged. A twin's wrapper exits with
# its claude. A record that isn't the session's is still refused, and a headless session
# (stopped through claude, never signalled) has none to end.
#
# --after-turn (RISA-5548) is for the caller's own session, one that hands over by ending itself. With
# no phone message in its turn it ends as above. With one, nothing is ended or marked yet: a process
# of its own (this script, --turn-over <process>, its output in <sessions>/<name>.end.log) waits for the
# turn's end, 3 minutes at most (rotate-facts.ts chat-close), then ends the session by its name,
# marked as one that ended itself: that process of it alone, never another started, or resumed, under its name.
#
# --judged (RISA-5882) is for a caller that judged the session first (commands/rm.sh): it ends that very process alone
# (record.ts processIdOf), under the pid it ran under then. Exit 3, with nothing ended, when the name is another
# process's by now, or its service has started it again.
#
# A live headless record (RISA-438: a Claude Code background session, named or
# the caller's own) is never signalled: `headless.ts stop <name>` stops it
# through Claude Code (`claude stop <bgId>` under its config folder) and records
# its end. A dead one isn't running. So is a background session with no record
# (end-own.sh own_job: the dispatcher's push helper): its job's own stop, since a TERM to it took
# the daemon and every background session down (RISA-4249).
# Claude Code's daemon is never taken for a session (the providers' oursAbove).
#
# An ended session's mailbox folder (.loops/.messages-to/<name>) goes once empty (RISA-2726).
#
# A session that ends itself (no name, or its own) marks its record selfEnded (the time) first:
# an end on purpose, no death, so the dispatcher neither reopens nor counts it until new work
# appears (scheduling/pick.ts rule 2, RISA-3188). session.sh clears the mark at the next start.
# A prd session's mark carries its topic's waiting ids then (selfEndItems, RISA-3324), so an item
# filed after the end and before the dispatcher's next look still reopens it. An end that then fails takes its
# marks back (not_ended, RISA-5629): the session goes on, so its next death is one.
#
# A topic's session that ends itself (RISA-5225) has its topic looked at once: at rest when it waits on something
# named (its question to you, a wait declared with both its names, a topic its row is after) or has nothing in hand
# (no message, slice, uncommitted file, unsaved plan or commit not landed). Then its lane is free and the topic comes
# back on what it waits for, a message, a go or a new item. Not at rest, it says why, and a fresh session is opened.
set -euo pipefail
bin=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../shared/lib.sh
source "$bin/shared/lib.sh"
# shellcheck source=end-own.sh
source "$bin/sessions/end-own.sh"
export RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions}
wait_secs=${RISA_END_WAIT:-10}

usage="usage: ${prd_cmd} end [<name>] [--after-turn] | end <name> --twins"
twins="" after_turn="" turn_over="" turn_pid="" judged=""
if [[ ${2:-} == --twins ]] && (($# == 2)); then twins=1
elif [[ ${2:-} == --turn-over && ${3:-} =~ ^[A-Za-z0-9_-]+\.[0-9]+$ ]] && (($# == 3)); then turn_over=$3 turn_pid=${3##*.}
elif [[ ${2:-} == --judged && ${3:-} =~ ^[A-Za-z0-9_-]*\.[0-9]+$ && ${4:-} =~ ^[0-9]+$ ]] && (($# == 4)); then judged=1 turn_over=$3 turn_pid=$4
elif [[ ${1:-} == --after-turn ]] && (($# == 1)); then after_turn=1; set --
elif [[ ${2:-} == --after-turn ]] && (($# == 2)); then after_turn=1
else (($# <= 1)) || die "$usage"; fi
[[ ${1:-} != --twins ]] || die "end --twins needs a session name: $usage"

# checked NAME → "<pid> <how>" for NAME's record, once its pid checks out (exit 4: it has ended).
checked() {
  local out rc=0
  out=$(node "$bin/sessions/sessions.ts" target "$1") || rc=$?
  ((rc == 0)) || return "$rc"
  case $out in
    *" record") echo "${out%% *} its record" ;;
    *" reopened "*) echo "${out%% *} the live session.sh $1 (its record's pid ${out##* } was stale)" ;;
    *) die "end: unexpected answer from sessions.ts target: $out" ;;
  esac
}
# first_reads named NAME [OPTION] | own [SESSION] [--after-turn] → sets end_found, end_name, end_pid,
# end_headless, end_later, end_process, end_refused and end_marked from one node start (commands/end-front.ts, RISA-4651), which also marks a session ending
# itself (selfEnded, above). All empty when it fails. Never what a kill rests on: `checked` and
# stop_headless read again.
first_reads() {
  local got
  end_found="" end_name="" end_pid="" end_headless="" end_later="" end_process="" end_refused="" end_marked=""
  got=$(node "$bin/commands/end-front.ts" "$1" "$main" "${@:2}") || true
  eval "$got"
}
# not_ended → takes back what first_reads marked on a session that didn't end. It never fails its
# caller, who is refusing already.
not_ended() {
  [[ -n $end_marked ]] || return 0
  node "$bin/sessions/sessions.ts" not-ended "$end_name" "$end_marked" ||
    echo "warning: $end_name's record still says that it ended itself" >&2
  end_marked=""
}
# put_off → with --after-turn, when the caller's turn holds a phone message, starts the process that ends
# the session once the turn is over, and exits. One that can't start ends the session now. Whenever it is, the
# end is that process's alone (turn_over).
put_off() {
  [[ -z $end_refused ]] || die "end --after-turn: $end_refused; nothing was ended"
  turn_over=$end_process turn_pid=${end_process##*.}
  [[ -n $end_later ]] || return 0
  if node -e 'const fd = require("fs").openSync(process.argv[1], "w");
    require("child_process").spawn("bash", process.argv.slice(2), { detached: true, stdio: ["ignore", fd, fd] }).unref()' \
    "$RISA_SESSIONS_DIR/$end_name.end.log" "$bin/sessions/end-session.sh" "$end_name" --turn-over "$turn_over"; then
    echo "This turn holds a phone message: answer it if you haven't, then end the turn. $end_name ends right after it, within 3 minutes."
    exit 0
  fi
  first_reads named "$end_name" --turn-over "$turn_over"
  still_same "$end_name"
  end_found=record
}
# still_same NAME [PID] → refuses when NAME is no longer turn_over's process: its record, or PID.
still_same() {
  [[ -z $turn_over ]] || [[ -n $end_found && ${2:-$turn_pid} == "$turn_pid" ]] || {
    not_ended
    [[ -z $judged ]] || {
      echo "end: $1 is another process's now, not $turn_over's; nothing was ended" >&2
      exit 3
    }
    die "end: $1 is another process's now, not $turn_over's; nothing was ended"
  }
}
# drop_mailbox NAME → removes ended NAME's mailbox folder when empty (RISA-2726). It never
# fails the end: a failure, a missing pickup module's too, is one warning on stderr (RISA-2804).
drop_mailbox() {
  local out
  out=$(node "$bin/commands/message-pickup.ts" drop-mailbox --main "$main" "$1" 2>&1) ||
    echo "warning: couldn't remove $1's empty mailbox folder: $(grep -m1 -E 'Error|usage' <<< "$out" || head -n1 <<< "$out")" >&2
  return 0
}
# stop_headless NAME → ends NAME's headless session through Claude Code, if live.
stop_headless() {
  local rc=0
  node "$bin/sessions/headless.ts" stop "$1" --if-live ${turn_over:+"$turn_over" "$turn_pid"} ${judged:+--judged} || rc=$?
  ((rc != 4)) || {
    echo "$1 isn't running (its headless session has ended)"
    drop_mailbox "$1"
    exit 0
  }
  # Not stopped, not known to run or not, or only moved to another pid by its service: it goes on.
  ((rc == 0)) || {
    not_ended
    [[ -z $judged ]] || ((rc != 3)) || exit 3
    exit 1
  }
  drop_mailbox "$1"
  exit 0
}
case ${1:-} in -h | --help) sed -n '2,55p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; -*) die "end: unknown option $1" ;; esac
name=${1:-}

if [[ -n $twins ]]; then
  first_reads named "$name" --twins
  [[ -n $end_found ]] || die "end: no session record $name"
  [[ -z $end_headless ]] || die "end: $name is a headless session: it is stopped through claude, never signalled, so --twins has nothing to end; $usage"
  rc=0
  out=$(node "$bin/sessions/sessions.ts" target "$name" --twins) || rc=$?
  ((rc != 4)) || {
    echo "$name isn't running (its record says it has ended): no twins to end"
    exit 0
  }
  ((rc == 0)) || exit 1
  ends=()
  while read -r p kind; do [[ $kind != twin ]] || ends+=("$p"); done <<< "$out"
  ((${#ends[@]})) || {
    echo "$name has no unrecorded twin (pid ${out%% *} is its session)"
    exit 0
  }
  # Say each first; the record's pid runs on, its record as it was.
  for p in "${ends[@]}"; do echo "Ending $name twin (pid $p)"; done
  for p in "${ends[@]}"; do end_pid "$p" "$name twin" "$wait_secs"; done
  exit 0
fi

if [[ -n $name ]]; then
  # Its own session, named (the record's pid is this shell's ancestor claude), is marked here too.
  if [[ -n $judged ]]; then
    first_reads named "$name"
  elif [[ -n $turn_over ]]; then
    node "$bin/sessions/rotate-facts.ts" chat-close "$name" "$turn_over" || true
    first_reads named "$name" --turn-over "$turn_over"
    still_same "$name"
  else
    first_reads named "$name" ${after_turn:+--after-turn}
    put_off
  fi
  [[ -n $end_found ]] || die "end: no session record $name"
  [[ -z $end_headless ]] || stop_headless "$name"
  rc=0
  found=$(checked "$name") || rc=$?
  ((rc != 4)) || {
    echo "$name isn't running (its record says it has ended)"
    drop_mailbox "$name"
    exit 0
  }
  ((rc == 0)) || {
    not_ended
    exit 1
  }
  pid=${found%% *} how=${found#* }
  still_same "$name" "$pid"
else
  here=$(here_name 2>/dev/null || true) session=""
  if [[ -n $here ]]; then
    case $(git -C "$loops/$here" branch --show-current 2>/dev/null) in
      "$prd_prefix"*) session=prd-$here ;;
      "$plan_prefix"* | "$hotfix_prefix"*) session=$here ;;
    esac
  fi
  first_reads own ${session:+"$session"} ${after_turn:+--after-turn}
  put_off
  if [[ $end_found == record ]]; then
    name=$end_name
    [[ -z $end_headless ]] || stop_headless "$name"
    found=$(checked "$name") || {
      (($? == 4)) || not_ended
      exit 1
    }
    pid=${found%% *} how=${found#* }
    still_same "$name" "$pid"
  else
    # The ancestor may be a headless session whose record names its pid.
    [[ -z $end_headless ]] || stop_headless "$end_name"
    # A background session with no record (claude --bg: the dispatcher's push helper) is never
    # signalled either: Claude Code stops it by its job's id, whatever the ancestor walk found. A
    # TERM to its claude, or to the daemon above a restarted one, took the background daemon down,
    # and every background session on the machine with it (RISA-4249).
    if job=$(own_job); then
      # Say it first: stopping the caller's own session may take this output with it.
      echo "Ending this shell's session (background session ${job%% *}, through ${job#* } stop)."
      stop_job "$job" || {
        not_ended
        die "end: stopping background session ${job%% *} failed"
      }
      exit 0
    fi
    [[ -n $end_found ]] || {
      not_ended
      die "end: no session to end: no live record${session:+ for $session}, and this shell isn't under a claude process"
    }
    pid=$end_pid
    name="this shell's claude" how="the calling shell's ancestor"
  fi
fi

# Say it first: ending the caller's own session may take this output with it.
echo "Ending $name (pid $pid, from $how)."
# The caller's own background session through its job, never a signal (end-own.sh, RISA-4340).
end_own_pid "$pid" "$name" "$wait_secs"
# Its mailbox folder, when empty (an ancestor with no record has none of its own).
[[ $name == "this shell's claude" ]] || drop_mailbox "$name"
