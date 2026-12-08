#!/usr/bin/env bash
# End a recorded session. (the end command)
#
#   end-session.sh [<name>]
#
# With a name (prd-<topic>, plan-<topic>, hotfix-<name>, backlog, recover): the live session its record names.
# With none, the calling shell's own session: the record of the worktree it is
# in when that is live, else the shell's ancestor claude process (a session
# started before session.sh, or one whose worktree `rm` has removed).
# Refuses when it finds neither. A finished session runs it as its last step;
# its tab closes when the session ends (a tab the opener made execs it).
#
# A record's pid is ended only once it checks out as that session's claude
# (sessions.mjs target): under `session.sh <name>`, or running in the record's
# dir. A reopen the record doesn't name (its pid stale) ends the one live claude
# under `session.sh <name>` instead, and the record takes its pid; anything
# else (a pid that isn't the session's, two live sessions) is refused (B-810).
#
# It sends TERM, then KILL after RISA_END_WAIT seconds (default 10).
#
# A live headless record (RISA-438: a Claude Code background session, named or
# the caller's own) is never signalled: `headless.mjs stop <name>` stops it
# through Claude Code (`claude stop <bgId>` under its config folder) and records
# its end. A dead one isn't running.
#
# An ended session's mailbox folder (.loops/.messages-to/<name>) goes once empty (RISA-2726).
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
bin=$(cd "$(dirname "$0")" && pwd)
export RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions}
wait_secs=${RISA_END_WAIT:-10}

(($# <= 1)) || die "usage: ${prd_cmd} end [<name>]"

# checked NAME → "<pid> <how>" for NAME's record, once its pid checks out (exit 4: it has ended).
checked() {
  local out rc=0
  out=$(node "$bin/sessions.mjs" target "$1") || rc=$?
  ((rc == 0)) || return "$rc"
  case $out in
    *" record") echo "${out%% *} its record" ;;
    *" reopened "*) echo "${out%% *} the live session.sh $1 (its record's pid ${out##* } was stale)" ;;
    *) die "end: unexpected answer from sessions.mjs target: $out" ;;
  esac
}
# headless NAME → whether NAME's record is a headless session's.
headless() {
  node -e 'const r = JSON.parse(process.argv[1] || "{}"); process.exit(r.headless === true || r.headless === "true" ? 0 : 1)' \
    "$(node "$bin/sessions.mjs" get "$1" 2>/dev/null || true)"
}
# drop_mailbox NAME → removes ended NAME's mailbox folder when empty (RISA-2726). It never
# fails the end: a failure is one warning on stderr. A partial copy of loops/ without the
# pickup module (a test fixture's) has nothing to run it with and skips it.
drop_mailbox() {
  [[ -f $bin/message-pickup.mjs ]] || return 0
  local out
  out=$(node "$bin/message-pickup.mjs" drop-mailbox --main "$main" "$1" 2>&1) ||
    echo "warning: couldn't remove $1's empty mailbox folder: $(grep -m1 -E 'Error|usage' <<< "$out" || head -n1 <<< "$out")" >&2
  return 0
}
# stop_headless NAME → ends NAME's headless session through Claude Code, if live.
stop_headless() {
  node "$bin/sessions.mjs" live "$1" > /dev/null 2>&1 || {
    echo "$1 isn't running (its headless session has ended)"
    drop_mailbox "$1"
    exit 0
  }
  # Say it first: stopping the caller's own session may take this output with it.
  echo "Ending $1 (headless, through claude stop)."
  node "$bin/headless.mjs" stop "$1" || exit 1
  drop_mailbox "$1"
  exit 0
}
case ${1:-} in -h | --help) sed -n '2,26p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;; -*) die "end: unknown option $1" ;; esac
name=${1:-}

if [[ -n $name ]]; then
  [[ -n $(node "$bin/sessions.mjs" get "$name" 2>/dev/null) ]] || die "end: no session record $name"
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
  found=$(node "$bin/sessions.mjs" self ${session:+"$session"}) ||
    die "end: no session to end: no live record${session:+ for $session}, and this shell isn't under a claude process"
  pid=${found%% *}
  if [[ ${found#* } == record ]]; then
    name=$session
    ! headless "$name" || stop_headless "$name"
    found=$(checked "$name") || exit 1
    pid=${found%% *} how=${found#* }
  else
    # The ancestor may be a headless session whose record names its pid.
    caller=$(node "$bin/sessions.mjs" caller 2>/dev/null || true)
    if [[ -n $caller ]] && headless "${caller%%$'\t'*}"; then stop_headless "${caller%%$'\t'*}"; fi
    name="this shell's claude" how="the calling shell's ancestor"
  fi
fi

# Say it first: ending the caller's own session may take this output with it.
echo "Ending $name (pid $pid, from $how)."
end_pid "$pid" "$name" "$wait_secs"
# Its mailbox folder, when empty (an ancestor with no record has none of its own).
[[ $name == "this shell's claude" ]] || drop_mailbox "$name"
