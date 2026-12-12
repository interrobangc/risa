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
#   prompt.sh skeptic ask|land|plan|stall|hard --evidence <file>   the brief for a fresh skeptic (asks/skeptic.ts; hard: Fable)
#   prompt.sh skeptic plan --topic <t> --evidence <file> [--earlier <file>]   the one plan pass (Fable for a design row, else Opus)
#   prompt.sh skeptic code --topic <t> --tip <sha> --round 1|2 --evidence <file>   a topic wave's code review
#
# Where each part lives: this file only picks the kind's part and sources it,
# so open just the one you change. The words are Markdown beside the scripts, filled by
# prompts/prompt-text.ts (its header documents the {{…}} marks): where a kind has a
# prompts/<kind>.md, that file is all it says, and its script only works out the values and
# the sections.
#   prompts/shared.md        the rules several prompts print, each written once
#   prompts/shared.sh        fill, switch, section, print_prompt and fragment (how a script
#                            fills and prints its words), and the shared rules by their bash
#                            names: default_rule (orchestrator, plan, coordinator), skeptic_rule (those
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
#   prompts/topic.sh         this worktree's top, whether the topic has a PRD, and whether it is a
#                            store topic (orchestrator, plan, slice)
#   prompts/orchestrator.sh  orchestrator, with --auto and --resume
#   prompts/plan.sh          plan, with --auto and B-n ids
#   prompts/slice.sh         slice, with --continue
#   asks/skeptic.ts          skeptic (its brief)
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
# The prompt tests check each kind's sections (prompts/prompt-render.ts's renderSections), not its bytes.
set -euo pipefail
# shellcheck source=shared/lib.sh
source "$(dirname "$0")/shared/lib.sh"

kind=${1:?kind: orchestrator, plan, slice, hotfix, backlog, researcher, task, inbox, recover, tidy, tender, coordinator or skeptic}
flavor_role="" flavor_name=""
case $kind in
  backlog) [[ ${2:-} == --guide ]] || flavor_role=backlog flavor_name=${RISA_CAPTAIN:-} ;;
  hotfix)
    flavor_by=$(node "$(dirname "$0")/sessions/sessions.mjs" get "hotfix-${2:-}" by 2>/dev/null) || flavor_by=""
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
# What the parts print is held until flavor_end has checked for a fault (prompts/shared.sh
# prompt_text writes one to descriptor 5), so a prompt missing a rule never reaches stdout:
# the openers pass "$(prompt.sh …)" as an argument, where bash drops the exit code. On a
# fault stdout stays empty and the exit code is 1; a refusal keeps what it printed and its
# own code. The held text and the fault's pipe have no name from the rm on (3 is the real
# stdout, 4 reads the held text), so they end with the process, however that ends, and are
# no other prompt's. A pipe, not a file: a byte goes into it on a full disk too (RISA-3563).
held=$(mktemp "${TMPDIR:-/tmp}/risa-prompt.XXXXXX")
mkfifo "$held.fault"
exec 3>&1 4<"$held" 5<>"$held.fault" >"$held"
rm -f "$held" "$held.fault"
# no_fault → whether descriptor 5 holds no fault: it writes a byte of its own and reads the
# first one there, so it never waits. A descriptor it can't write to could have lost a
# fault, so that counts as one.
no_fault() {
  local first=""
  { printf . >&5; } 2>/dev/null && IFS= read -r -n 1 -u 5 first && [[ $first == . ]]
}
flavor_end() {
  local rc=$? line=""
  no_fault || exit 1
  if ((rc == 0)) && [[ -n $watch_session ]] && declare -F watches_line >/dev/null; then
    watches_line "$watch_session" || true
  fi
  if ((rc == 0)) && [[ -n $flavor_role && -n $flavor_name ]]; then
    line=$(node "$(dirname "$0")/prompts/flavor.mjs" line "$flavor_role" "$flavor_name" 2>/dev/null) || line=""
    [[ -z $line ]] || { section flavor; printf '%s\n' "$line"; }
  fi
  exec >&3
  # Read again: the lines above print shared rules too.
  no_fault || exit 1
  cat <&4
  exit "$rc"
}
trap flavor_end EXIT
prompts=$(dirname "$0")/prompts
# shellcheck source=prompts/shared.sh
source "$prompts/shared.sh"
section "$kind"
case $kind in
  backlog | inbox | recover | tidy | tender | coordinator | researcher | task)
    # shellcheck disable=SC1090
    source "$prompts/$kind.sh"
    ;;
  # exec skips the exit path, so the brief goes to the real stdout itself.
  skeptic) exec node "$(dirname "$0")/asks/skeptic.ts" brief "${@:2}" >&3 3>&- 4<&- 5>&- ;;
esac
topic=${2:?topic}
items=${*:3}
# A headless slice is its own session: a second agent on its worktree would fight it (RISA-912).
if [[ $kind == slice && ${3:-} =~ ^[0-9]+$ ]] && node "$(dirname "$0")/sessions/slice-session.ts" live "$topic" "$3" 2>/dev/null; then
  echo "slice $3 runs headless as slice-$topic-$3: spawn no agent; its hand-off comes through risa watch" >&2
  exit 1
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
