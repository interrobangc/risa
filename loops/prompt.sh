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
#     commands/slice-front.ts live; that slice is its own session, RISA-912)
#   prompt.sh hotfix <name> ["<the fix>"]   a hotfix session in .loops/hotfix-<name> (prd hotfix prints it)
#   prompt.sh backlog [--brief <file> | --no-brief | --guide]   a backlog and inbox planning session in the main checkout (prd plan);
#     it reads whether the dispatcher runs: then deciding what runs next is moving and holding rows.
#     --brief puts the file's text at the top, under "Brief from the session before";
#     --no-brief says at the top that the context watch rotated the last session with none
#   prompt.sh researcher <name> [--brief <file>]   a research session (researcher-<name>) the user
#     talks to: read-only but for research notes (risa research), each topic an index note
#     linking subpage notes; the brief as the backlog's (session-roles, RISA-2082)
#   prompt.sh lead <area> [--brief <file>]   the lead of an area (lead-<area>): it reads its charter and
#     its record first; the brief is a rotation's (RISA-1427)
#   prompt.sh task <name> --brief <file>   a task session (task-<name>): the brief's known
#     steps, no edits, off-path questions to the coordinator; it never rotates
#   prompt.sh inbox                    the inbox agent, in its own directory outside the repository
#     (prd inbox): self-contained, so it reads no doc; it adds, rewords, moves and removes unfiled inbox lines, nothing else
#   prompt.sh recover                  the recovery agent, in the main checkout (prd recover opens it)
#   prompt.sh tidy                     the cleanup brief for a cheap session (haiku), in the main checkout
#   prompt.sh tender                   the tender, in the main checkout (open-session.mjs opens it): the
#     lanes kept moving on `tend`'s list, every act reported; it never talks to the user
#   prompt.sh coordinator              the coordinator, in the main checkout: the mailbox, reports,
#     self-healing, releases and row moves, every act reported; it never talks to the user
#   prompt.sh skeptic ask|land|plan|stall|hard --evidence <file>   the brief for a fresh skeptic (commands/skeptic-front.ts; hard: Fable)
#   prompt.sh skeptic plan --topic <t> --evidence <file> [--earlier <file>]   the one plan pass (Fable for a design row, else Opus)
#   prompt.sh skeptic code --topic <t> --tip <sha> --round 1|2 --evidence <file>   a topic wave's code review
#
# This file finds the repo and its config (shared/lib.sh) and stays because sessions are opened by its
# path. The rest is Node's: commands/prompt-front.ts sends a kind to the area that starts it, which
# gathers its facts (build/topic-prompt.ts, build/slice-prompt.ts, sessions/standing-prompt.ts,
# commands/skeptic-front.ts), and agent roles composes the text (roles/PAGE.md) from the words in
# roles/words/<kind>.md. A prompt is printed whole or not at all: the openers pass "$(prompt.sh …)" as
# an argument, where bash drops the exit code.
set -euo pipefail
# shellcheck source=shared/lib.sh
source "$(dirname "$0")/shared/lib.sh"

# Node opens /dev/null in a closed stdout's place, and the prompt would be lost with exit 0.
: 3>&1
exec node "$loops_lib_dir/commands/prompt-front.ts" "$@"
