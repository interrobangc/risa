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
#   open-session.sh --command <line> --title <title> [--print] [--background]
#                                      any command line in a new tab (rotation's)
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
# the tender fresh in the main checkout on RISA_TENDER_MODEL (sonnet). These
# kinds are refused while their record is live.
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
# Env: RISA_ITERM_APP (default /Applications/iTerm.app: where iTerm2 is
# looked for), RISA_TMUX_SESSION (default risa) and the rest of the host
# layer's (host.mjs), the saved conversations' folder among them.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"
bin=$(dirname "$0")
export RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions}

name="" print=0 background=0 command="" title="" carry=() failed=""
while (($#)); do
  case $1 in
    --print) print=1 ;;
    --background) background=1 ;;
    --carry-on) carry=(--carry-on) ;;
    --command) command=${2:?--command <line>}; shift ;;
    --title) title=${2:?--title <title>}; shift ;;
    -h | --help) sed -n '2,50p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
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
# the tab's shell is the session and the tab closes when it ends.
tab_line() {
  # An attach line may lead with CLAUDE_CONFIG_DIR=… or env -u …: exec env takes both.
  if [[ ${mode:-} == attach ]]; then echo "exec env $1"; return; fi
  if [[ $1 =~ ^(cd [^\&]+ \&\& )(.*)$ ]]; then echo "${BASH_REMATCH[1]}exec ${BASH_REMATCH[2]}"; else echo "exec $1"; fi
}

if ((print == 0)); then
  # The host layer (host.mjs) opens the tab and prints its kind: exit 3 is no tab here
  # (it prints where it looked).
  rc=0
  out=$(node "$bin/host.mjs" tab "$(tab_line "$command")" "${title:-$session}" "$background") || rc=$?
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
