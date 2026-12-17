#!/usr/bin/env bash
# End a recorded session. (the end command)
#
#   end-session.sh [<name>]
#   end-session.sh <name> --twins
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
# A live headless record (RISA-438: a Claude Code background session, named or
# the caller's own) is never signalled: `headless.ts stop <name>` stops it
# through Claude Code (`claude stop <bgId>` under its config folder) and records
# its end. A dead one isn't running. So is a background session with no record
# (CLAUDE_JOB_DIR, its CLAUDE_PID an ancestor: the dispatcher's push helper): `claude stop
# <job id>`, since a TERM to it took the daemon and every background session down (RISA-4249).
# Claude Code's daemon is never taken for a session (sessions.ts ancestorClaude).
#
# An ended session's mailbox folder (.loops/.messages-to/<name>) goes once empty (RISA-2726).
#
# A session that ends itself (no name, or its own) marks its record selfEnded (the time) first:
# an end on purpose, no death, so the dispatcher neither reopens nor counts it until new work
# appears (dispatch-pick.ts rule 2, RISA-3188). session.sh clears the mark at the next start.
# A prd session's mark carries its topic's waiting ids then (selfEndItems, RISA-3324), so an item
# filed after the end and before the dispatcher's next look still reopens it.
set -euo pipefail
bin=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../shared/lib.sh
source "$bin/shared/lib.sh"
export RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions}
wait_secs=${RISA_END_WAIT:-10}

usage="usage: ${prd_cmd} end [<name>] | end <name> --twins"
twins=""
if [[ ${2:-} == --twins ]] && (($# == 2)); then twins=1; else (($# <= 1)) || die "$usage"; fi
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
# headless NAME → whether NAME's record is a headless session's.
headless() {
  node -e 'const r = JSON.parse(process.argv[1] || "{}"); process.exit(r.headless === true || r.headless === "true" ? 0 : 1)' \
    "$(node "$bin/sessions/sessions.ts" get "$1" 2>/dev/null || true)"
}
# drop_mailbox NAME → removes ended NAME's mailbox folder when empty (RISA-2726). It never
# fails the end: a failure, a missing pickup module's too, is one warning on stderr (RISA-2804).
drop_mailbox() {
  local out
  out=$(node "$bin/asks/message-pickup.ts" drop-mailbox --main "$main" "$1" 2>&1) ||
    echo "warning: couldn't remove $1's empty mailbox folder: $(grep -m1 -E 'Error|usage' <<< "$out" || head -n1 <<< "$out")" >&2
  return 0
}
# end_items NAME → a prd-<topic> NAME's topic's waiting ids now, as a JSON array (RISA-3324); none
# (another session, an unreadable backlog, no such row) prints nothing.
end_items() {
  [[ $1 == prd-* ]] || return 0
  local rows
  rows=$(cd "$main" && backlog_run prd list --json 2> /dev/null) || return 0
  node -e 'try { const r = JSON.parse(process.argv[1]).find((x) => x.topic === process.argv[2]);
    if (Array.isArray(r?.waitingIds)) console.log(JSON.stringify(r.waitingIds)); } catch {}' "$rows" "${1#prd-}"
}
# mark_self NAME → marks NAME's record as ended by itself (RISA-3188), with its topic's waiting
# ids at the end (selfEndItems, RISA-3324: the dispatcher's snapshot; none read, the field goes,
# so an earlier end's ids never pass for this one's). It never fails the end.
mark_self() {
  node "$bin/sessions/sessions.ts" set "$1" selfEnded="$(date -u +%Y-%m-%dT%H:%M:%SZ)" selfEndItems="$(end_items "$1")" > /dev/null 2>&1 ||
    echo "warning: couldn't mark $1's record as ended by itself" >&2
  return 0
}
# bg_job → the job id of the background session (claude --bg) this shell runs under: its
# CLAUDE_JOB_DIR's name, when its CLAUDE_PID is an ancestor of this shell (RISA-4249); else fails.
bg_job() {
  local p=$$ job=${CLAUDE_JOB_DIR%/}
  [[ -n $job && ${CLAUDE_PID:-} =~ ^[0-9]+$ ]] || return 1
  while [[ -n $p ]] && ((p > 1)); do
    if [[ $p == "$CLAUDE_PID" ]]; then
      echo "${job##*/}"
      return 0
    fi
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
  done
  return 1
}
# stop_headless NAME → ends NAME's headless session through Claude Code, if live.
stop_headless() {
  node "$bin/sessions/sessions.ts" live "$1" > /dev/null 2>&1 || {
    # Its end recorded, if known dead: an endless record is probed by every later reader (RISA-3500).
    node "$bin/sessions/sessions.ts" mark-dead "$1" ||
      echo "warning: couldn't record $1's end" >&2
    echo "$1 isn't running (its headless session has ended)"
    drop_mailbox "$1"
    exit 0
  }
  # Say it first: stopping the caller's own session may take this output with it.
  echo "Ending $1 (headless, through claude stop)."
  node "$bin/sessions/headless.ts" stop "$1" || exit 1
  drop_mailbox "$1"
  exit 0
}
case ${1:-} in -h | --help) sed -n '2,42p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; -*) die "end: unknown option $1" ;; esac
name=${1:-}

if [[ -n $twins ]]; then
  [[ -n $(node "$bin/sessions/sessions.ts" get "$name" 2>/dev/null) ]] || die "end: no session record $name"
  ! headless "$name" || die "end: $name is a headless session: it is stopped through claude, never signalled, so --twins has nothing to end; $usage"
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
  [[ -n $(node "$bin/sessions/sessions.ts" get "$name" 2>/dev/null) ]] || die "end: no session record $name"
  # Its own session, named: the record's pid is this shell's ancestor claude.
  own=$(node "$bin/sessions/sessions.ts" ancestor 2> /dev/null || true)
  [[ -z $own || $own != "$(node "$bin/sessions/sessions.ts" get "$name" pid 2> /dev/null)" ]] || mark_self "$name"
  ! headless "$name" || stop_headless "$name"
  rc=0
  found=$(checked "$name") || rc=$?
  ((rc != 4)) || {
    echo "$name isn't running (its record says it has ended)"
    drop_mailbox "$name"
    exit 0
  }
  ((rc == 0)) || exit 1
  pid=${found%% *} how=${found#* }
else
  here=$(here_name 2>/dev/null || true) session=""
  if [[ -n $here ]]; then
    case $(git -C "$loops/$here" branch --show-current 2>/dev/null) in
      "$prd_prefix"*) session=prd-$here ;;
      "$plan_prefix"* | "$hotfix_prefix"*) session=$here ;;
    esac
  fi
  found=$(node "$bin/sessions/sessions.ts" self ${session:+"$session"}) || found=""
  if [[ ${found#* } == record ]]; then
    pid=${found%% *}
    name=$session
    mark_self "$name"
    ! headless "$name" || stop_headless "$name"
    found=$(checked "$name") || exit 1
    pid=${found%% *} how=${found#* }
  else
    # The ancestor may be a headless session whose record names its pid.
    caller=$(node "$bin/sessions/sessions.ts" caller 2>/dev/null || true)
    [[ -z $caller ]] || mark_self "${caller%%$'\t'*}"
    if [[ -n $caller ]] && headless "${caller%%$'\t'*}"; then stop_headless "${caller%%$'\t'*}"; fi
    # A background session with no record (claude --bg: the dispatcher's push helper) is never
    # signalled either: Claude Code stops it by its job's id, whatever the ancestor walk found. A
    # TERM to its claude, or to the daemon above a restarted one, took the background daemon down,
    # and every background session on the machine with it (RISA-4249).
    if job=$(bg_job); then
      # Say it first: stopping the caller's own session may take this output with it.
      echo "Ending this shell's claude (background session $job, through claude stop)."
      "${RISA_CLAUDE_BIN:-claude}" stop "$job" > /dev/null || die "end: claude stop $job failed"
      exit 0
    fi
    [[ -n $found ]] ||
      die "end: no session to end: no live record${session:+ for $session}, and this shell isn't under a claude process"
    pid=${found%% *}
    name="this shell's claude" how="the calling shell's ancestor"
  fi
fi

# Say it first: ending the caller's own session may take this output with it.
echo "Ending $name (pid $pid, from $how)."
end_pid "$pid" "$name" "$wait_secs"
# Its mailbox folder, when empty (an ancestor with no record has none of its own).
[[ $name == "this shell's claude" ]] || drop_mailbox "$name"
