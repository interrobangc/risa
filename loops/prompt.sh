#!/usr/bin/env bash
# Print the first prompt for a session, so starting one is a single command.
#
#   prompt.sh orchestrator <topic>     paste into a new session in .loops/<topic>:
#     cd .loops/<topic> && claude --model opus --remote-control prd-<topic> "$(loops/prompt.sh orchestrator <topic>)"
#     (prd start <topic> prints this)
#   prompt.sh orchestrator <topic> --auto   the same, landing every wave without asking (the dispatcher uses it)
#   prompt.sh orchestrator <topic> --resume [--auto]   take over after an interruption: reconcile
#     the plan's _Status_ with git, respawn in-flight slices with --continue
#   prompt.sh plan <topic> [B-n …]     a planning session in .loops/plan-<topic> (prd plan <topic> --open)
#   prompt.sh plan <topic> --auto [B-n …]   the same, unattended (the dispatcher's): questions and
#     the report through prd ask, never AskUserQuestion
#   prompt.sh slice <topic> <n>        the prompt an orchestrator gives a slice agent
#   prompt.sh slice <topic> <n> --continue   the same, for an agent picking up an interrupted slice
#     (either refuses, exit 1, while slice-<topic>-<n>'s record is live and headless:
#     sessions/slice-session.ts live; that slice is its own session, RISA-912)
#   prompt.sh hotfix <name> ["<the fix>"]   a hotfix session in .loops/hotfix-<name> (prd hotfix prints it)
#   prompt.sh backlog [--brief <file> | --no-brief | --guide [<task>]]   a backlog and inbox planning session in the main checkout (prd plan);
#     it reads whether the dispatcher runs: then deciding what runs next is moving and holding rows.
#     --brief puts the file's text at the top, under "Brief from the session before";
#     --no-brief says at the top that the context watch rotated the last session with none
#   prompt.sh researcher <name> [--brief <file>]   a research session (backlog-<name>) the user
#     talks to: read-only but for research notes (risa research), each topic an index note
#     linking subpage notes; the brief as the backlog's (session-roles, RISA-2082)
#   prompt.sh task <name> --brief <file>   a task session (backlog-<name>): the brief's known
#     steps, no edits, off-path questions to the coordinator; it never rotates
#   prompt.sh inbox                    the inbox agent, in its own directory outside the repository
#     (prd inbox): self-contained, so it reads no doc; it adds, rewords, moves and removes unfiled inbox lines, nothing else
#   prompt.sh recover                  the recovery agent, in the main checkout (prd recover opens it)
#   prompt.sh tidy                     the cleanup brief for a cheap session (haiku), in the main checkout
#   prompt.sh tender                   the tender, in the main checkout (open-session.mjs opens it): the
#     lanes kept moving on `tend`'s list, every act reported; it never talks to the user
#   prompt.sh coordinator              the coordinator, in the main checkout: the mailbox, reports,
#     self-healing, releases and row moves, every act reported; it never talks to the user
#   prompt.sh skeptic ask|land|plan|stall|hard --evidence <file>   the brief for a fresh skeptic (skeptic.mjs; hard: Fable)
#   prompt.sh skeptic plan --topic <t> --evidence <file> [--earlier <file>]   the one plan pass (Fable for a design row, else Opus)
#   prompt.sh skeptic code --topic <t> --tip <sha> --round 1|2 --evidence <file>   a topic wave's code review
#
# Where each part lives: this file only picks the kind's part and sources it,
# so open just the one you change.
#   prompts/shared.sh        default_rule (orchestrator, plan, coordinator), skeptic_rule (those
#                            and tender), bye_line (orchestrator, plan, hotfix, backlog, recover), report_rule
#                            (every kind's prompt but backlog and skeptic: risa report, RISA-1289),
#                            sendmessage_fallback (orchestrator, coordinator, backlog, tender, hotfix: RISA-1457),
#                            watches_line (the exit path's waits, RISA-1708), tmp_rule
#                            (report_rule's second line, and the backlog's: RISA-2522),
#                            override_rule and role_brief (researcher, task),
#                            ask_format_rule (backlog, task, researcher, coordinator, an ask-first hotfix)
#   prompts/backlog.sh       backlog and its --guide (and each task's part)
#   prompts/inbox.sh         inbox
#   prompts/recover.sh       recover
#   prompts/tidy.sh          tidy
#   prompts/tender.sh        tender
#   prompts/coordinator.sh   coordinator
#   prompts/hotfix.sh        hotfix
#   prompts/researcher.sh    researcher
#   prompts/task.sh          task
#   prompts/topic.sh         the topic's PRD and fixes lines (orchestrator, plan, slice)
#   prompts/orchestrator.sh  orchestrator, with --auto and --resume
#   prompts/plan.sh          plan, with --auto and B-n ids
#   prompts/slice.sh         slice, with --continue
#   skeptic.mjs              skeptic (its brief)
# The parts are sourced, not run: they share this shell's arguments and
# variables, and a part that exits ends the script.
# The flavor line (flavor.mjs's `line`, RISA-914) ends each prompt the user talks
# to (RISA-1688): backlog (its admiral, RISA_CAPTAIN), inbox, a researcher
# (backlog-<name>), and a hotfix the user started (its record's by: user, or none),
# each for its session's name. It goes
# through this script's exit path, so no part prints it: only on exit 0, and
# nothing under the `none` flavor or when it doesn't render. Orchestrator, plan,
# recover, an agent-started hotfix, slice, tidy, tender, coordinator, task, skeptic
# and the backlog's --guide get none.
# Before it, on the same path, the live waits that will tell the prompt's session
# (shared.sh watches_line, RISA-1708): `backlog` for the backlog (not its --guide) and
# the coordinator (both may read the project's mailbox), prd-<topic> for the
# orchestrator, plan-<topic> for the planner; no other kind lists any.
# prompt-golden.test.mjs holds every kind's output byte for byte.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

kind=${1:?kind: orchestrator, plan, slice, hotfix, backlog, researcher, task, inbox, recover, tidy, tender, coordinator or skeptic}
flavor_role="" flavor_name=""
case $kind in
  backlog) [[ ${2:-} == --guide ]] || flavor_role=backlog flavor_name=${RISA_CAPTAIN:-} ;;
  hotfix)
    flavor_by=$(node "$(dirname "$0")/sessions.mjs" get "hotfix-${2:-}" by 2>/dev/null) || flavor_by=""
    [[ -n $flavor_by && $flavor_by != user ]] || flavor_role=hotfix flavor_name=hotfix-${2:-}
    ;;
  inbox) flavor_role=inbox flavor_name=inbox ;;
  researcher) [[ -z ${2:-} ]] || flavor_role=researcher flavor_name=backlog-$2 ;;
esac
watch_session=""
case $kind in
  backlog) [[ ${2:-} == --guide ]] || watch_session=backlog ;;
  coordinator) watch_session=backlog ;;
  orchestrator) watch_session=prd-${2:-} ;;
  plan) watch_session=plan-${2:-} ;;
esac
flavor_end() {
  local rc=$? line=""
  if ((rc == 0)) && [[ -n $watch_session ]] && declare -F watches_line >/dev/null; then
    watches_line "$watch_session" || true
  fi
  if ((rc == 0)) && [[ -n $flavor_role && -n $flavor_name ]]; then
    line=$(node "$(dirname "$0")/flavor.mjs" line "$flavor_role" "$flavor_name" 2>/dev/null) || line=""
    [[ -z $line ]] || printf '%s\n' "$line"
  fi
  exit "$rc"
}
trap flavor_end EXIT
prompts=$(dirname "$0")/prompts
# shellcheck source=prompts/shared.sh
source "$prompts/shared.sh"
case $kind in
  backlog | inbox | recover | tidy | tender | coordinator | researcher | task)
    # shellcheck disable=SC1090
    source "$prompts/$kind.sh"
    ;;
  skeptic) exec node "$(dirname "$0")/skeptic.mjs" brief "${@:2}" ;;
esac
topic=${2:?topic}
items=${*:3}
# A headless slice is its own session: a second agent on its worktree would fight it (RISA-912).
if [[ $kind == slice && ${3:-} =~ ^[0-9]+$ ]] && node "$(dirname "$0")/sessions/slice-session.ts" live "$topic" "$3" 2>/dev/null; then
  echo "slice $3 runs headless as slice-$topic-$3: spawn no agent; its hand-off comes through risa watch" >&2
  exit 1
fi
# A --continue prompt re-spawns a slice agent, so it takes a slice slot as new.sh's starts do
# (dispatch/slice-budget.ts --wait, RISA-2779): a slice holding its slot keeps it at once; one
# holding none waits (RISA_SLICE_WAIT, every RISA_LOAD_POLL), its lines on stderr, then its
# claim holds the slot two minutes, until the agent's heartbeat does. A headless start's own
# prompt (slice-session.ts sets RISA_SLICE_SLOT=held) skips it: its start took the slot. So does
# a copy of loops/ without the budget module (prompt.test.mjs's fixture; an install has it).
sp_budget=$(dirname "$0")/dispatch/slice-budget.ts
if [[ $kind == slice && ${3:-} =~ ^[0-9]+$ && " ${*:4} " == *" --continue "* && ${RISA_SLICE_SLOT:-} != held && -f $sp_budget ]]; then
  sp_wait=${RISA_SLICE_WAIT:-1800}
  [[ $sp_wait =~ ^[0-9]+$ ]] || sp_wait=1800
  node "$sp_budget" --main "$main" --claim "$loops/$topic-$3" \
    --state "${RISA_SLICE_QUEUE:-$(dirname "${machine_file:-$loops/machine.json}")/.slice-queue}" \
    --hold 120 --wait "$sp_wait" >/dev/null ||
    echo "couldn't claim a slice slot for $topic-$3 (dispatch/slice-budget.ts exited $?): continuing without one" >&2
fi
if [[ $kind == hotfix ]]; then
  # shellcheck source=prompts/hotfix.sh
  source "$prompts/hotfix.sh"
fi
# shellcheck source=prompts/topic.sh
source "$prompts/topic.sh"
case $kind in
  orchestrator | plan | slice)
    # shellcheck disable=SC1090
    source "$prompts/$kind.sh"
    ;;
  *) echo "kind must be orchestrator, plan, slice, hotfix, backlog, researcher, task, inbox, recover, tidy, tender, coordinator or skeptic" >&2; exit 1 ;;
esac
