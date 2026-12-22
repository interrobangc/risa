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
# Where each part lives: the words are Markdown, filled by shared/prompt-text.ts, whose header
# documents the {{…}} marks.
#   roles/words/<kind>.md    a standing role's words, and roles/words/shared.md, the rules several
#                            prompts print. What each turns on is roles/kinds/, composed by
#                            roles/compose.ts; its facts are gathered by sessions/standing-prompt.ts,
#                            behind commands/prompt-front.ts.
#   asks/skeptic.ts          skeptic (its brief), behind the same front
#   prompts/<kind>.md        a topic kind's words, until they move there too (RISA-4803), each with its
#                            script, prompts/<kind>.sh, which works out the values and the sections:
#     prompts/shared.sh        fill, switch, section, print_prompt and fragment, and the values and
#                              the waits every prompt may print
#     prompts/topic.sh         this worktree's top, whether the topic has a PRD, and whether it is a
#                              store topic
#     prompts/orchestrator.sh  orchestrator, with --auto and --resume
#     prompts/builder.sh       orchestrator's, for a builder topic (the row flag builder, RISA-4686)
#     prompts/plan.sh          plan, with --auto and B-n ids
#     prompts/slice.sh         slice, with --continue
# The scripts are sourced, not run: they share this shell's arguments and variables, and one that
# exits ends the script.
# The persona's line (RISA-914) ends each prompt the user talks to (RISA-1688): backlog (its admiral,
# RISA_CAPTAIN), inbox, a researcher, and a hotfix the user started; none under the `none` flavor.
# Before it, the live waits that will tell the prompt's session (RISA-1708): `backlog` for the
# backlog (not its --guide) and the coordinator (both may read the project's mailbox), prd-<topic>
# for the orchestrator, plan-<topic> for the planner; no other kind lists any.
# The prompt tests check each kind's sections (test-support/prompt-render.ts's renderSections), not its bytes.
set -euo pipefail
# shellcheck source=shared/lib.sh
source "$(dirname "$0")/shared/lib.sh"

kind=${1:?kind: orchestrator, plan, slice, hotfix, backlog, researcher, task, inbox, recover, tidy, tender, coordinator or skeptic}
# The standing roles' prompts and a skeptic's brief are composed in Node (commands/prompt-front.ts).
case $kind in
  backlog | inbox | recover | tidy | tender | coordinator | researcher | task | hotfix | skeptic)
    # Node opens /dev/null in a closed stdout's place, and the prompt would be lost with exit 0.
    : 3>&1
    exec node "$loops_lib_dir/commands/prompt-front.ts" "$@"
    ;;
esac
watch_session=""
case $kind in
  orchestrator) watch_session=prd-${2:-} ;;
  plan) watch_session=plan-${2:-} ;;
esac
# What the parts print is held until print_end has checked for a fault (prompts/shared.sh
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
print_end() {
  local rc=$?
  no_fault || exit 1
  if ((rc == 0)) && [[ -n $watch_session ]] && declare -F watches_line >/dev/null; then
    watches_line "$watch_session" || true
  fi
  exec >&3
  # Read again: the lines above print shared rules too.
  no_fault || exit 1
  cat <&4
  exit "$rc"
}
trap print_end EXIT
prompts=$(dirname "$0")/prompts
# shellcheck source=prompts/shared.sh
source "$prompts/shared.sh"
section "$kind"
topic=${2:?topic}
items=${*:3}
# A headless slice is its own session: a second agent on its worktree would fight it (RISA-912).
# slice-session.ts's own prompt (RISA_SLICE_HEADLESS) isn't asked: that start refuses a held slice
# itself, before this prompt, after it and under the start claim (RISA-4573).
if [[ $kind == slice && -z ${RISA_SLICE_HEADLESS:-} && ${3:-} =~ ^[0-9]+$ ]] && node "$(dirname "$0")/sessions/slice-session.ts" live "$topic" "$3" 2>/dev/null; then
  echo "slice $3 runs headless as slice-$topic-$3: spawn no agent; its hand-off comes through risa watch" >&2
  exit 1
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
