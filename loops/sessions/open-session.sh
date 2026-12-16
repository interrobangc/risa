#!/usr/bin/env bash
# Reopen a recorded session in a new iTerm2 tab or tmux window. (prd open)
#
#   open-session.sh <name> [--print] [--background] [--carry-on]
#                                      <name> is a .loops worktree
#                                      on a prd/, plan/ or hotfix/ branch (a topic,
#                                      plan-<topic>, hotfix-<name>), else a recorded
#                                      backlog or recovery session (main checkout)
#                                      or the inbox session (its own directory)
#                                      or the tender (main checkout)
#   open-session.sh --command <line> --title <title> [--session <name>] [--print] [--background]
#                                      any command line in a new tab (rotation's);
#                                      --session names the session it starts, to
#                                      wait for as a named one's (hotfix --open's)
#
# sessions/open-session.ts chooses the command, started through session.sh so it is
# recorded: `claude --continue --remote-control <session>` when the worktree has
# a saved Claude conversation (and its record isn't marked rotating), else a
# fresh session with the resume prompt (prompt.sh orchestrator <topic> --resume,
# plus --auto when the plan's _Status_ or the last record says run-through;
# prompt.sh plan for a planner, with --auto for a run-through one). The record's
# managed (the dispatcher's) is carried over. Sessions keep their names (the
# main backlog session's tab and Remote Control take a new captain's). A
# hotfix continues in its worktree; backlog and recovery sessions always start
# fresh in the main checkout, whose saved conversations may be anyone's, and
# the inbox session fresh in its recorded directory (prd.sh inbox --dir), and
# the tender fresh in the main checkout on RISA_TENDER_MODEL (sonnet). Every
# kind is refused while its record is live (a live headless one is attached to),
# a prd or plan worktree's too, so a resume and a fresh start never run two
# orchestrators on one worktree (RISA-2022).
#
# --carry-on (the dispatcher's resume after a usage limit) gives a continued prd or
# plan session the carry-on prompt as its first message (sessions/open-session.ts).
#
# It opens the command in a new iTerm2 tab, else a tmux window (the host layer, host.ts) and
# writes it to that tab as `exec`, so the tab closes when the session ends: in
# the current window, else (iTerm2 hidden, minimised, no key window) the first
# window, else a new window. --background leaves iTerm2 where it is (no
# activate) and selects the tab that was selected before. Without iTerm2 it
# opens a new window of the tmux session risa instead (`tmux attach -t risa`),
# with --background left unselected. With neither, or with --print, it
# prints the command instead, to paste into a terminal: the host layer says
# where it looked.
#
# A headless record (RISA-438; sessions/open-session.ts chooses): a live one is attached
# to, its attach line (headless.ts attach-line) opened in a tab like any other
# command, or printed with --print. A dead one comes back headless in the calling
# shell, with no tab, --print or not: resuming its conversation (session.sh
# --headless --resume) or, rotating or not its folder's, a fresh headless session;
# it prints `Reopened <name> headless (…)`. When that launch fails, today's tab
# command (a fresh session with the resume prompt) is opened instead, saying
# `headless reopen failed (<its line>); opened in a tab`, the record's headless
# fields (headless, sessionId, launchId, bgId, configDir, settingsFile) cleared first.
# A choice with no fallback (a Codex session's) exits 1 naming that line instead, its
# record untouched and no tab opened (RISA-4042). A launch's session.sh exiting 3
# (--alone: another start of the name won the race, RISA-2123) counts as opened.
#
# A tab opened for a named session (or --command with --session; not an attach to a
# live headless one) is checked (RISA-1470) and runs a launcher (RISA-2177, RISA-2178):
# the opener writes the command to <session>.<pid>-<n>.launch in the sessions folder
# and the tab's line is just `exec bash <launcher>`. The launcher's first act is to
# rename itself to its .ran name (atomic) and write its pid there; a failed rename
# (revoked) runs nothing, and so does a run past its deadline (written plus the start
# wait plus 10s: an opener killed outright), renaming it .revoked. It then runs the
# command with only its last command exec'd (a leading cd and assignments as written),
# so the .ran pid is the wrapper's. The opener waits up to RISA_OPEN_START_WAIT seconds
# (default 20; 0: no wait, no launcher, the line typed as before) for the session's
# record to show a new live pid (sessions.ts live), still live RISA_OPEN_SETTLE seconds
# on (default 2; 0: at once). No .ran file in that wait: the launcher is revoked (lost to
# the launcher's own rename means it ran) and the tab opened once more; again nothing,
# and it exits 65 saying the tab opened (twice) but no session started. A .ran file gives
# the start a full wait counted from it; with no claim or record by its end it exits 65
# ("the tab ran its line, but … didn't start"), opening no second tab, after a TERM to
# the .ran pid's process group; the .ran pid gone with no claim or record exits 66 at once
# (RISA-3909). Each of these names the last line of the session's start trace
# (<session>.log) since its wrapper began, or that it wrote none. The launcher exports the
# opener's RISA_SESSIONS_DIR, so the tab's wrapper records where the opener waits. A session that starts and ends before it settles opens
# no second tab: exit 66, the tab's session ended at once, with its exit code
# (RISA-1633). A new start claim (session.sh's, sessions.ts pending) counts as started
# (RISA-1961) once the settle time (at least 3s) passes with it still held. With
# --claim-wait <s>, the wait goes on, while a live wrapper holds the claim, up to s from
# the claim for a settled live record. Either way a record that ends, or a claim whose
# wrapper died with no record, exits 66; past s it exits 67
# ("still starting"), signalling nothing: the opener never stops a live wrapper that
# holds a claim. A TERM, INT or exit revokes any launcher of this open that hasn't run.
# Leftover launchers (.launch, .ran, .revoked) older than a day go on the next open.
# A tab host's own failure exits 1, but iTerm2 not answering the tab's AppleEvent in time
# (host.ts TAB_HUNG, -1712: a dialog open in it) exits 124, so a caller can start the
# session another way (RISA-2298); no terminal here (its exit 3) prints the command and
# exits 0. --print and the no-terminal path print as before.
#
# Env: RISA_ITERM_APP (default /Applications/iTerm.app: where iTerm2 is
# looked for), RISA_TMUX_SESSION (default risa) and the rest of the host
# layer's (host.ts), the saved conversations' folder among them.
set -euo pipefail
bin=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../shared/lib.sh
source "$bin/shared/lib.sh"
export RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions}

name="" print=0 background=0 command="" title="" carry=() failed="" wait_for="" claim_wait=""
while (($#)); do
  case $1 in
    --print) print=1 ;;
    --background) background=1 ;;
    --carry-on) carry=(--carry-on) ;;
    --command) command=${2:?--command <line>}; shift ;;
    --title) title=${2:?--title <title>}; shift ;;
    --session) wait_for=${2:?--session <name>}; shift ;;
    --claim-wait) claim_wait=${2:?--claim-wait <seconds>}; shift ;;
    -h | --help) sed -n '2,93p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "open: unknown option $1 (--print, --background, --carry-on, --claim-wait)" ;;
    *) [[ -z $name ]] || die "open: one worktree at a time"; name=$1 ;;
  esac
  shift
done
[[ -z $claim_wait || $claim_wait =~ ^[0-9]+$ ]] || die "open: --claim-wait takes whole seconds, not '$claim_wait'"
if [[ -n $command ]]; then
  [[ -z $name ]] || die "open: a worktree or --command, not both"
  session=${title:-session} how="its command" title=""
else
  [[ -n $name ]] || die "usage: ${prd_cmd} open <name> [--print] [--background]"
  [[ -z $wait_for ]] || die "open: --session goes with --command"
  dir=$loops/$name
  if [[ -d $dir ]]; then
    choice=$(node "$bin/sessions/open-session.ts" "$dir" ${carry[@]+"${carry[@]}"}) || exit 1
  else
    choice=$(node "$bin/sessions/open-session.ts" --main "$name" "$main") || exit 1
  fi
  # One node start for all six, NUL-ended (a command may hold newlines): an absent one is "".
  for field in session mode command title headless fallback; do
    IFS= read -r -d '' "$field"
  done < <(node -e 'const c = JSON.parse(process.argv[1]); for (const k of process.argv.slice(2)) process.stdout.write(`${c[k] ?? ""}\0`)' "$choice" session mode command title headless fallback)
  # The tab's title: the choice's (the main backlog session's captain), else the session's name.
  [[ $title != "$session" ]] || title=""
  # An attach starts no session: nothing new to wait for.
  [[ $mode == attach ]] || wait_for=$session
  case $mode in
    continue) how="continuing its saved conversation" ;;
    attach) how="attaching to its headless session" ;;
    *) how="a fresh session with the resume prompt" ;;
  esac
  if [[ $headless == true ]]; then
    # Headless: launched here (session.sh exits once the session is listed), no tab.
    rc=0
    out=$(bash -c "$command" 2>&1) || rc=$?
    if ((rc == 0)); then
      if [[ $mode == resume ]]; then how="resuming its conversation"; else how="a fresh session with the resume prompt"; fi
      echo "Reopened $session headless ($how)."
      exit 0
    fi
    # session.sh --alone's exit 3 (RISA-2123): another start of this name won the race
    # since the choice's checks, so it is live or starting; that counts as opened.
    if ((rc == 3)); then
      echo "Opened $session: another start of it was already live or starting, so this one started nothing."
      exit 0
    fi
    failed=$(printf '%s\n' "$out" | sed '/^[[:space:]]*$/d' | tail -n 1)
    failed=${failed:-exit $rc}
    # No fallback (a Codex session's: Codex has no tab): the failure is the answer, the
    # record left as it was, never a tab running nothing (RISA-4042).
    [[ -n $fallback ]] || die "open: headless reopen of $session failed ($failed); it has no tab to fall back to"
    command=$fallback how="a fresh session with the resume prompt"
    # session.sh's tab path doesn't clear the headless fields: without this the tab's
    # record would still read as headless (attached to, stopped through claude stop).
    node "$bin/sessions/sessions.ts" set "$session" headless= sessionId= launchId= bgId= configDir= settingsFile= ||
      die "open: couldn't clear $session's headless record for its tab"
  fi
fi

# tab_line COMMAND → what the tab runs: the command exec'd (after its cd), so
# the tab's shell is the session and the tab closes when it ends. A command that
# leads with an assignment (a session request's prompt="$(…)" && …) is kept as
# it is: `exec prompt=…` is no command (exit 127), so such a line execs its own
# last command.
tab_line() {
  # An attach line may lead with CLAUDE_CONFIG_DIR=… or env -u …: exec env takes both.
  if [[ ${mode:-} == attach ]]; then echo "exec env $1"; return; fi
  local cd='' rest=$1
  if [[ $1 =~ ^(cd [^\&]+ \&\& )(.*)$ ]]; then cd=${BASH_REMATCH[1]} rest=${BASH_REMATCH[2]}; fi
  if [[ $rest =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; then echo "$1"; else echo "${cd}exec $rest"; fi
}

# A refusal: its reason, and 65 (no start), 66 (ended at once) or 67 (still starting).
refuse() { echo "$2" >&2; exit "$1"; }
pending_of() { node "$bin/sessions/sessions.ts" pending "$wait_for" 2>/dev/null || true; }
live_of() { node "$bin/sessions/sessions.ts" live "$wait_for" 2>/dev/null || true; }

# write_launcher → a new launcher for the command (the header's), its path in $launcher.
launcher="" launches=0
write_launcher() {
  local base deadline
  mkdir -p "$RISA_SESSIONS_DIR"
  launches=$((launches + 1))
  base=$RISA_SESSIONS_DIR/$wait_for.$$-$launches
  deadline=$(($(date +%s) + start_wait + 10))
  # One function, parsed whole before it runs: the pid written over the file (its .ran
  # name) can't cut the script short.
  {
    echo '#!/usr/bin/env bash'
    echo "# $wait_for's tab launcher (open-session.sh): runs once, before its deadline, never once revoked."
    echo '__risa_launch() {'
    printf '  if (($(date +%%s) > %s)); then mv -f -- %q %q 2>/dev/null; exit 0; fi\n' "$deadline" "$base.launch" "$base.revoked"
    printf '  mv -- %q %q 2>/dev/null || exit 0\n' "$base.launch" "$base.ran"
    printf '  echo $$ > %q\n' "$base.ran"
    # The folder this open waits on, so the tab's wrapper writes its claim, record and start
    # trace there: a tab's fresh shell would find its own, and a folder inherited here from
    # another project's session left the two apart (RISA-3909).
    printf '  export RISA_SESSIONS_DIR=%q\n' "$RISA_SESSIONS_DIR"
    printf '  %s\n' "$(tab_line "$command")"
    echo '}; __risa_launch'
  } > "$base.tmp"
  mv -f -- "$base.tmp" "$base.launch"
  launcher=$base.launch
}

# revoke → 0 when this open's unrun launcher was renamed .revoked (it will run nothing);
# else (it ran: the launcher won the rename) non-zero.
revoke() {
  [[ -n $launcher ]] || return 1
  local l=$launcher
  launcher=""
  mv -- "$l" "${l%.launch}.revoked" 2>/dev/null
}
trap 'revoke || true' EXIT
trap 'exit 143' TERM
trap 'exit 130' INT

# trace_of PID → the last line session.sh's start trace (<sessions>/<wait_for>.log) wrote
# since its start as PID began, its time and name taken off; else saying it wrote none there.
trace_of() {
  local f=$RISA_SESSIONS_DIR/$wait_for.log line last="" mine=""
  if [[ -n $1 && -f $f ]]; then
    while IFS= read -r line; do
      if [[ $line == *" start: begun (pid $1)" ]]; then mine=1 last=""; continue; fi
      [[ -z $mine ]] || last=${line#* start: }
    done < "$f"
  fi
  if [[ -n $last ]]; then
    echo "its start trace's last line: $last"
  elif [[ -n $mine ]]; then
    echo "its start trace ($f) says only that it began"
  else
    echo "its wrapper wrote no start trace to $f"
  fi
}

# stop_ran FILE: TERM to the pid a launcher recorded, its whole group when it leads one
# (a tab's shell does), else it and its children. Never a claim's live wrapper: the
# caller checked there is none.
stop_ran() {
  local p pg
  p=$(head -n 1 "$1" 2>/dev/null) || p=""
  [[ $p =~ ^[0-9]+$ ]] || return 0
  ran_pid=$p
  pg=$(ps -o pgid= -p "$p" 2>/dev/null | tr -d ' ') || pg=""
  if [[ $pg == "$p" ]]; then
    kill -TERM -- "-$p" 2>/dev/null || true
  else
    pkill -TERM -P "$p" 2>/dev/null || true
    kill -TERM "$p" 2>/dev/null || true
  fi
}

# started PRIOR PRIOR_START PRIOR_CLAIM → 0 when WAIT_FOR's record shows a live pid other
# than PRIOR (RISA-1470) still live RISA_OPEN_SETTLE seconds on, or (no --claim-wait) a
# start claim by a wrapper other than PRIOR_CLAIM (RISA-1961) still held after a short
# grace; 1 when the launcher didn't
# run within the start wait (revoked); 2 when the record shows a start other than
# PRIOR_START that has already ended (RISA-1633); 3 when the launcher ran but nothing
# started within a start wait of its run (its pid stopped); 4 when a claim is still held
# --claim-wait seconds on (its pid in $claimer); 5 when a claim's wrapper died with no record;
# 6 when the launcher's process (its pid in $ran_pid) ended with no claim or record (RISA-3909).
started() {
  local prior=$1 prior_start=$2 prior_claim=$3 pid claim seen="" settled=0 end=$((SECONDS + start_wait)) at
  local ran="" ranfile=${launcher%.launch}.ran claim_end="" gone=0 p dead=0
  claimer=""
  while :; do
    claim=$(pending_of)
    [[ $claim != "$prior_claim" ]] || claim=""
    if [[ -n $claim ]]; then
      # Without --claim-wait, the claim counts once a short grace (the settle time, at least
      # 3s) has given its record a chance to show a start that ended at once.
      [[ -n $claimer ]] || claim_end=$((SECONDS + ${claim_wait:-$((settle > 3 ? settle : 3))}))
      claimer=$claim
    fi
    pid=$(live_of)
    if [[ -n $pid && $pid != "$prior" ]]; then
      [[ $pid == "$seen" ]] || seen=$pid settled=$((SECONDS + settle))
      ((SECONDS < settled)) || return 0
    else
      seen=""
      at=$(node "$bin/sessions/sessions.ts" get "$wait_for" started 2>/dev/null) || at=""
      if [[ -n $at && $at != "$prior_start" && -n $(node "$bin/sessions/sessions.ts" get "$wait_for" ended 2>/dev/null) ]]; then
        return 2
      fi
      if [[ -n $claimer ]]; then
        # A claim seen: its wrapper is on its way, however long; the claim wait bounds it.
        if [[ -n $claim ]]; then
          gone=0
          ((SECONDS < claim_end)) || { [[ -z $claim_wait ]] || return 4; return 0; }
        else
          # Gone with no record: give the record a moment (written as the claim goes).
          gone=$((gone + 1))
          ((gone < 4)) || return 5
        fi
      else
        if [[ -z $ran && -e $ranfile ]]; then ran=1 end=$((SECONDS + start_wait)); fi
        # Its process gone with no claim or record: a start that stopped at once (a refusal
        # in session.sh, a failed cd), said now, not at the wait's end; a poll more first,
        # for a record written as it went.
        if [[ -n $ran ]]; then
          p=$(head -n 1 "$ranfile" 2>/dev/null) || p=""
          if [[ $p =~ ^[0-9]+$ ]] && ! kill -0 "$p" 2>/dev/null; then
            dead=$((dead + 1))
            ((dead < 3)) || { ran_pid=$p; return 6; }
          fi
        fi
        if ((SECONDS >= end)); then
          if [[ -z $ran ]]; then
            revoke && return 1
            # The launcher won the rename: it ran just now, and gets its full wait.
            ran=1 end=$((SECONDS + start_wait))
          else
            # A claim or a record that came at the last moment counts.
            # (Not the claim or live pid there before the open: those are no start.)
            claim=$(pending_of) pid=$(live_of)
            [[ ( -z $claim || $claim == "$prior_claim" ) && ( -z $pid || $pid == "$prior" ) ]] || continue
            stop_ran "$ranfile"
            return 3
          fi
        fi
      fi
    fi
    sleep 0.5
  done
}

if ((print == 0)); then
  start_wait=${RISA_OPEN_START_WAIT:-20}
  [[ $start_wait =~ ^[0-9]+$ ]] || die "open: RISA_OPEN_START_WAIT must be a whole number of seconds, not '$start_wait'"
  settle=${RISA_OPEN_SETTLE:-2}
  [[ $settle =~ ^[0-9]+$ ]] || die "open: RISA_OPEN_SETTLE must be a whole number of seconds, not '$settle'"
  ((start_wait > 0)) || wait_for=""
  prior="" prior_start="" prior_claim=""
  if [[ -n $wait_for ]]; then
    prior=$(node "$bin/sessions/sessions.ts" live "$wait_for" 2>/dev/null) || prior=""
    prior_start=$(node "$bin/sessions/sessions.ts" get "$wait_for" started 2>/dev/null) || prior_start=""
    prior_claim=$(node "$bin/sessions/sessions.ts" pending "$wait_for" 2>/dev/null) || prior_claim=""
  fi
  if [[ -d $RISA_SESSIONS_DIR ]]; then
    find "$RISA_SESSIONS_DIR" -maxdepth 1 -type f \( -name '*.launch' -o -name '*.ran' -o -name '*.revoked' \) -mtime +0 -delete 2>/dev/null || true
  fi
  # The host layer (host.ts) opens the tab and prints its kind: exit 3 is no tab here
  # (it prints where it looked).
  rc=0 tries=0 tab=${title:-$session} claimer="" ran_pid=""
  while :; do
    tries=$((tries + 1)) rc=0
    if [[ -n $wait_for ]]; then
      write_launcher
      line="exec bash $(printf %q "$launcher")"
    else
      line=$(tab_line "$command")
    fi
    out=$(node "$bin/config/host.ts" tab "$line" "$tab" "$background") || rc=$?
    ((rc == 0)) && [[ -n $wait_for ]] || break
    up=0
    started "$prior" "$prior_start" "$prior_claim" || up=$?
    case $up in
      0) break ;;
      1)
        if ((tries == 1)); then
          echo "open: the tab titled $tab opened, but $wait_for didn't start within ${start_wait}s; opening it once more." >&2
          continue
        fi
        refuse 65 "open: the tab titled $tab opened (twice), but no session started: its tab ran nothing, and $wait_for's record shows no new live pid within ${start_wait}s. Look at that tab, or run the command yourself: $command"
        ;;
      2)
        # It started and ended: another tab would run it again to the same end (RISA-1633).
        code=$(node "$bin/sessions/sessions.ts" get "$wait_for" exit 2>/dev/null) || code=""
        refuse 66 "open: the tab titled $tab started $wait_for, but it ended at once (exit ${code:-unknown}), and the tab closed with it. Run the command yourself to see why: $command"
        ;;
      3) refuse 65 "open: the tab ran its line, but $wait_for didn't start: no start claim or record within ${start_wait}s of its run; its process${ran_pid:+ (pid $ran_pid)} was stopped; $(trace_of "$ran_pid"). Run the command yourself to see why: $command" ;;
      4) refuse 67 "open: $wait_for still starting ${claim_wait}s after its claim (pid $claimer); left running." ;;
      6) refuse 66 "open: the tab ran its line, but its process (pid $ran_pid) ended before $wait_for started, with no start claim or record; $(trace_of "$ran_pid"). Run the command yourself to see why: $command" ;;
      *) refuse 66 "open: the tab titled $tab started $wait_for (its session.sh, pid $claimer), but it ended at once, before its record; $(trace_of "$claimer"). Run the command yourself to see why: $command" ;;
    esac
  done
  if ((rc == 0)); then
    bg=""
    ((background == 0)) || bg="background "
    if [[ $out == tmux ]]; then
      s=${RISA_TMUX_SESSION:-risa}
      where="a new ${bg}tmux window in session $s (tmux attach -t $s)"
    else
      where="a new ${bg}iTerm2 tab"
    fi
    [[ -z $failed ]] || echo "headless reopen failed ($failed); opened in a tab"
    echo "Opened $session${title:+ as $title} in $where ($how)."
    exit 0
  fi
  # The host's own failure: 1, never one of the refusals' codes; iTerm2's timeout: 124.
  ((rc != 124)) || exit 124
  ((rc == 3)) || exit 1
fi

[[ -z $failed ]] || echo "headless reopen failed ($failed)"
if ((print == 0)); then echo "No terminal tab here (iTerm2, else tmux; $out): run this in a new terminal to open $session${title:+ as $title} ($how):"; else echo "$session${title:+ as $title} ($how):"; fi
echo "  $command"
