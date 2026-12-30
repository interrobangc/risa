#!/usr/bin/env bash
# Reopen a recorded session as a background session. (prd open)
#
#   open-session.sh <name> [--carry-on] [--model <model>] [--main-checkout]
#                                      <name> is a .loops worktree
#                                      on a prd/, plan/ or hotfix/ branch (a topic or
#                                      prd-<topic>, plan-<topic>, hotfix-<name>), else a recorded
#                                      backlog or recovery session (main checkout)
#                                      or the inbox session (its own directory)
#                                      or the tender (main checkout)
#
# commands/open-front.ts chooses the command, started through session.sh --headless
# so it is recorded (`claude --bg`): a dead session with a saved Claude conversation
# resumes it (session.sh --headless --resume); any other starts fresh with the resume
# prompt (prompt.sh orchestrator <topic> --resume, plus --auto when the plan's _Status_
# or the last record says run-through; prompt.sh plan for a planner, with --auto for a
# run-through one). The record's managed (the dispatcher's) is carried over. Sessions
# keep their names (the main backlog session's Remote Control name takes a new
# captain's). A hotfix continues in its worktree; backlog and recovery sessions always
# start fresh in the main checkout, whose saved conversations may be anyone's, and the
# inbox session fresh in its recorded directory (prd.sh inbox --dir), and the tender
# fresh in the main checkout on RISA_TENDER_MODEL (sonnet). A live prd or plan
# worktree's session is never started twice, so a resume and a fresh start never run
# two orchestrators on one worktree (RISA-2022).
#
# A dead planner's detached checkout with nothing of its own is moved to the trunk first (RISA-4752).
#
# A live background session is not started again: it prints its attach line (headless.ts
# attach-line) and that it is live and reachable from Remote Control, opening nothing.
# A dead one comes back in the calling shell, resuming its conversation or, rotating or
# not its folder's, a fresh session; it prints `Reopened <name> headless (…)`. A launch
# that fails exits 1 naming its last line, the record untouched (RISA-4042). A launch's
# session.sh exiting 3 (--alone: another start of the name won the race, RISA-2123)
# counts as opened. A reopened session's iTerm2 tab from an earlier release closes once
# no process runs in it (sessions/tabs.ts close-ended).
#
# --carry-on (the dispatcher's resume after a usage limit) gives a continued prd or
# plan session the carry-on prompt as its first message (sessions/open-choice.ts).
#
# --model starts a fresh session on that model, never the saved conversation; the session keeps it
# at every later start and hand-over until another is named or its topic closes. A live session, one
# whose model is its own (the tender, the coordinator, the inbox, a recovery, a task) and a model no
# program runs are refused, starting nothing.
#
# --main-checkout opens the recorded session of that name in the main checkout, whatever worktree has the
# name: the dispatcher's, for the lead of an area (RISA-1427).
set -euo pipefail
bin=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../shared/lib.sh
source "$bin/shared/lib.sh"
export RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions}

name="" carry=() named=() on_main=""
while (($#)); do
  case $1 in
    --carry-on) carry=(--carry-on) ;;
    --main-checkout) on_main=1 ;;
    --model) named=(--model "${2:?--model <model>}"); shift ;;
    --model=?*) named=(--model "${1#--model=}") ;;
    -h | --help) sed -n '2,46p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "open: unknown option $1 (--carry-on, --model <model>, --main-checkout)" ;;
    *) [[ -z $name ]] || die "open: one worktree at a time"; name=$1 ;;
  esac
  shift
done
[[ -n $name ]] || die "usage: ${prd_cmd} open <name>"
dir=$loops/$name
# A topic's session by its own name, prd-<topic>, is in the topic's worktree.
[[ -d $dir || $name != prd-?* || ! -d $loops/${name#prd-} ]] || dir=$loops/${name#prd-}
[[ -z $on_main ]] || dir=""
if [[ -d $dir ]]; then
  choice=$(node "$bin/commands/open-front.ts" "$dir" ${carry[@]+"${carry[@]}"} ${named[@]+"${named[@]}"}) || exit 1
else
  choice=$(node "$bin/commands/open-front.ts" --main "$name" "$main" ${named[@]+"${named[@]}"}) || exit 1
fi
# One node start for all fields, NUL-ended (a command may hold newlines): an absent one is "".
for field in session mode live command; do
  IFS= read -r -d '' "$field"
done < <(node -e 'const c = JSON.parse(process.argv[1]); for (const k of process.argv.slice(2)) process.stdout.write(`${c[k] ?? ""}\0`)' "$choice" session mode live command)

if [[ $mode == attach ]]; then
  echo "$session is live as a background session, reachable from Remote Control; nothing opened. Attach here:"
  echo "  $command"
  exit 0
fi

# A dead planner's detached checkout is as old as its first start: with nothing of its own (clean, no
# commit the trunk lacks) it moves to the trunk first, so the plan is written against today's code and
# its pin runs the commands the prompt names (RISA-4752).
# The trunk is origin's as last fetched when that is ahead of the local one. A live one (a Codex driver
# takes the prompt as input) is at work there: its checkout is never moved.
if [[ -d $dir && $session == plan-* && -z $live ]] && ! git -C "$dir" symbolic-ref -q HEAD > /dev/null &&
  at=$(git -C "$dir" rev-parse -q --verify HEAD) && to=$(git -C "$main" rev-parse -q --verify "$trunk^{commit}"); then
  ! origin=$(git -C "$main" rev-parse -q --verify "origin/$trunk^{commit}") ||
    ! git -C "$main" merge-base --is-ancestor "$to" "$origin" || to=$origin
else
  at="" to=""
fi
if [[ $at != "$to" ]] && ! git -C "$dir" merge-base --is-ancestor "$to" "$at"; then
  if [[ -z $(git -C "$dir" status --porcelain 2>&1) ]] && git -C "$dir" merge-base --is-ancestor "$at" "$to"; then
    # An ignored file where the trunk now tracks one is the planner's own: git refuses rather than replace it.
    if moved=$(git -C "$dir" switch -q --no-overwrite-ignore --detach "$to" 2>&1); then
      echo "$session's checkout moved from ${at:0:9} to $trunk (${to:0:9})."
    else
      echo "open: $session's checkout stays at ${at:0:9}, behind $trunk: $moved"
    fi
  else
    echo "open: $session's checkout stays at ${at:0:9}, not $trunk's ${to:0:9}: it holds work of its own"
  fi
fi

rc=0
out=$(bash -c "$command" 2>&1) || rc=$?
if ((rc == 0)); then
  if [[ $mode == resume ]]; then how="resuming its conversation"; else how="a fresh session with the resume prompt"; fi
  echo "Reopened $session headless ($how)."
  # Its tab from an earlier release, ended, closes (never one still running, RISA-4128).
  node "$bin/sessions/tabs.ts" close-ended "$session" || true
  exit 0
fi
# session.sh --alone's exit 3 (RISA-2123): another start of this name won the race
# since the choice's checks, so it is live or starting; that counts as opened.
if ((rc == 3)); then
  echo "Opened $session: another start of it was already live or starting, so this one started nothing."
  exit 0
fi
failed=$(printf '%s\n' "$out" | sed '/^[[:space:]]*$/d' | tail -n 1)
die "open: headless reopen of $session failed (${failed:-exit $rc})"
