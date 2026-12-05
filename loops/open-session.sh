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
# open-session.mjs chooses the command, started through session.sh so it is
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
# plan session the carry-on prompt as its first message (open-session.mjs).
#
# It opens the command in a new iTerm2 tab, else a tmux window (the host layer, host.mjs) and
# writes it to that tab as `exec`, so the tab closes when the session ends: in
# the current window, else (iTerm2 hidden, minimised, no key window) the first
# window, else a new window. --background leaves iTerm2 where it is (no
# activate) and selects the tab that was selected before. Without iTerm2 it
# opens a new window of the tmux session risa instead (`tmux attach -t risa`),
# with --background left unselected. With neither, or with --print, it
# prints the command instead, to paste into a terminal: the host layer says
# where it looked.
#
# A headless record (RISA-438; open-session.mjs chooses): a live one is attached
# to, its attach line (headless.mjs attach-line) opened in a tab like any other
# command, or printed with --print. A dead one comes back headless in the calling
# shell, with no tab, --print or not: resuming its conversation (session.sh
# --headless --resume) or, rotating or not its folder's, a fresh headless session;
# it prints `Reopened <name> headless (…)`. When that launch fails, today's tab
# command (a fresh session with the resume prompt) is opened instead, saying
# `headless reopen failed (<its line>); opened in a tab`, the record's headless
# fields (headless, sessionId, bgId, configDir, settingsFile) cleared first.
#
# A tab opened for a named session (or --command with --session; not an attach to a
# live headless one) is checked (RISA-1470): the opener writes the line into a tab
# whose shell may still be starting, and the line can be lost (the tab sits at an
# empty prompt). So it waits up to RISA_OPEN_START_WAIT seconds (default 20; 0: no
# wait) for the session's record to show a new live pid (sessions.mjs live); none,
# and it opens the tab once more and waits again, then exits 1 saying the tab opened
# but no session started, naming the tab's title. A live pid counts once it is still
# live RISA_OPEN_SETTLE seconds on (default 2; 0: at once). A session that starts and
# ends before then (a claude that exits at once, its tab closing with it) opens no
# second tab: it exits 1 saying the tab's session ended at once, with its exit code
# (RISA-1633). A new start claim (session.sh's, sessions.mjs pending) counts as started
# at once: a wrapper slow to reach claude gets no second tab (RISA-1961). --print and
# the no-terminal path print as before.
#
# Env: RISA_ITERM_APP (default /Applications/iTerm.app: where iTerm2 is
# looked for), RISA_TMUX_SESSION (default risa) and the rest of the host
# layer's (host.mjs), the saved conversations' folder among them.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
bin=$(dirname "$0")
export RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions}

name="" print=0 background=0 command="" title="" carry=() failed="" wait_for=""
while (($#)); do
  case $1 in
    --print) print=1 ;;
    --background) background=1 ;;
    --carry-on) carry=(--carry-on) ;;
    --command) command=${2:?--command <line>}; shift ;;
    --title) title=${2:?--title <title>}; shift ;;
    --session) wait_for=${2:?--session <name>}; shift ;;
    -h | --help) sed -n '2,69p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "open: unknown option $1 (--print, --background, --carry-on)" ;;
    *) [[ -z $name ]] || die "open: one worktree at a time"; name=$1 ;;
  esac
  shift
done
if [[ -n $command ]]; then
  [[ -z $name ]] || die "open: a worktree or --command, not both"
  session=${title:-session} how="its command" title=""
else
  [[ -n $name ]] || die "usage: ${prd_cmd} open <name> [--print] [--background]"
  [[ -z $wait_for ]] || die "open: --session goes with --command"
  dir=$loops/$name
  if [[ -d $dir ]]; then
    choice=$(node "$bin/open-session.mjs" "$dir" ${carry[@]+"${carry[@]}"}) || exit 1
  else
    choice=$(node "$bin/open-session.mjs" --main "$name" "$main") || exit 1
  fi
  field() { node -e 'process.stdout.write(String(JSON.parse(process.argv[1])[process.argv[2]] ?? ""))' "$choice" "$1"; }
  session=$(field session) mode=$(field mode) command=$(field command)
  # The tab's title: the choice's (the main backlog session's captain), else the session's name.
  title=$(field title)
  [[ $title != "$session" ]] || title=""
  # An attach starts no session: nothing new to wait for.
  [[ $mode == attach ]] || wait_for=$session
  case $mode in
    continue) how="continuing its saved conversation" ;;
    attach) how="attaching to its headless session" ;;
    *) how="a fresh session with the resume prompt" ;;
  esac
  if [[ $(field headless) == true ]]; then
    # Headless: launched here (session.sh exits once the session is listed), no tab.
    rc=0
    out=$(bash -c "$command" 2>&1) || rc=$?
    if ((rc == 0)); then
      if [[ $mode == resume ]]; then how="resuming its conversation"; else how="a fresh session with the resume prompt"; fi
      echo "Reopened $session headless ($how)."
      exit 0
    fi
    failed=$(printf '%s\n' "$out" | sed '/^[[:space:]]*$/d' | tail -n 1)
    failed=${failed:-exit $rc}
    command=$(field fallback) how="a fresh session with the resume prompt"
    # session.sh's tab path doesn't clear the headless fields: without this the tab's
    # record would still read as headless (attached to, stopped through claude stop).
    node "$bin/sessions.mjs" set "$session" headless= sessionId= bgId= configDir= settingsFile= ||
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

# started PRIOR PRIOR_START → 0 when WAIT_FOR's record shows a live pid other than
# PRIOR within RISA_OPEN_START_WAIT seconds (RISA-1470) that is still live
# RISA_OPEN_SETTLE seconds on; 2 when the record shows a start other than
# PRIOR_START that has already ended (RISA-1633); else 1. A start claim (session.sh's,
# sessions.mjs pending) by a wrapper other than PRIOR_CLAIM counts as started at once: the
# tab's line ran, and its session.sh is on its way to claude however long it takes (RISA-1961).
started() {
  local prior=$1 prior_start=$2 prior_claim=$3 pid claim seen="" settled=0 end=$((SECONDS + start_wait)) at
  while :; do
    claim=$(node "$bin/sessions.mjs" pending "$wait_for" 2>/dev/null) || claim=""
    [[ -z $claim || $claim == "$prior_claim" ]] || return 0
    pid=$(node "$bin/sessions.mjs" live "$wait_for" 2>/dev/null) || pid=""
    if [[ -n $pid && $pid != "$prior" ]]; then
      [[ $pid == "$seen" ]] || seen=$pid settled=$((SECONDS + settle))
      ((SECONDS < settled)) || return 0
    else
      seen=""
      at=$(node "$bin/sessions.mjs" get "$wait_for" started 2>/dev/null) || at=""
      if [[ -n $at && $at != "$prior_start" && -n $(node "$bin/sessions.mjs" get "$wait_for" ended 2>/dev/null) ]]; then
        return 2
      fi
      ((SECONDS < end)) || return 1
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
    prior=$(node "$bin/sessions.mjs" live "$wait_for" 2>/dev/null) || prior=""
    prior_start=$(node "$bin/sessions.mjs" get "$wait_for" started 2>/dev/null) || prior_start=""
    prior_claim=$(node "$bin/sessions.mjs" pending "$wait_for" 2>/dev/null) || prior_claim=""
  fi
  # The host layer (host.mjs) opens the tab and prints its kind: exit 3 is no tab here
  # (it prints where it looked).
  rc=0 tries=0
  while :; do
    tries=$((tries + 1)) rc=0
    out=$(node "$bin/host.mjs" tab "$(tab_line "$command")" "${title:-$session}" "$background") || rc=$?
    ((rc == 0)) && [[ -n $wait_for ]] || break
    up=0
    started "$prior" "$prior_start" "$prior_claim" || up=$?
    ((up != 0)) || break
    if ((up == 2)); then
      # It started and ended: another tab would run it again to the same end (RISA-1633).
      code=$(node "$bin/sessions.mjs" get "$wait_for" exit 2>/dev/null) || code=""
      die "open: the tab titled ${title:-$session} started $wait_for, but it ended at once (exit ${code:-unknown}), and the tab closed with it. Run the command yourself to see why: $command"
    fi
    if ((tries == 1)); then
      echo "open: the tab titled ${title:-$session} opened, but $wait_for didn't start within ${start_wait}s; opening it once more." >&2
      continue
    fi
    die "open: the tab titled ${title:-$session} opened (twice), but no session started: $wait_for's record shows no new live pid within ${start_wait}s. Look at that tab, or run the command yourself: $command"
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
  ((rc == 3)) || exit "$rc"
fi

[[ -z $failed ]] || echo "headless reopen failed ($failed)"
if ((print == 0)); then echo "No terminal tab here (iTerm2, else tmux; $out): run this in a new terminal to open $session${title:+ as $title} ($how):"; else echo "$session${title:+ as $title} ($how):"; fi
echo "  $command"
