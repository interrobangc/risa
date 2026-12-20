# shellcheck shell=bash
# prompts/tender.sh: prompt.sh tender, the tender (queue-tender): the session whose only
# job is keeping the lanes moving and the clerk's work, kind and Remote Control name
# `tender`, in the main checkout on sonnet (sessions/open-session.ts). Sourced by prompt.sh after
# shared.sh; it exits.
# Its rules live in tender.md, not in a role doc: it follows `tend`'s list (sessions/tend.ts: the
# steps nudge, answer, to-user, to-coordinator, restart, each marked with `tend --mark`,
# and the clerk's file and ingest, unmarked), files a report for every act but the
# clerk's and a hand-over, and edits no file (the backlog commands commit by themselves).
# `tend`'s `coordinator: live|none` line picks where a question of its own goes: to the
# coordinator by message (opening `The tender: `, with the shared message rule)
# while one is live, else through `ask`, by the asking skill. It files a report by the
# filing skill, never into an urgent topic: a stopped or lost one goes in at normal urgency
# and the coordinator hears its id.
# It never talks to the user (no flavor, no AskUserQuestion) and never rotates: past
# its context limit it runs `bye` and the keep-alive opens a fresh one, which loses
# nothing (its marks are in .loops/.tender.json).
(($# == 1)) || die "prompt: tender takes no topic or options"
# tender.md names the preferences (prefs-read).
prefs_read_section
print_prompt tender
exit 0
