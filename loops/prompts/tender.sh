# shellcheck shell=bash
# prompts/tender.sh: prompt.sh tender, the tender (queue-tender): the session whose only
# job is keeping the lanes moving and the clerk's work, kind and Remote Control name
# `tender`, in the main checkout on sonnet (sessions/open-session.ts). Sourced by prompt.sh after
# shared.sh; it exits.
# Its rules live here, not in a role doc: it follows `tend`'s list (sessions/tend.ts: the
# steps nudge, answer, to-user, to-coordinator, restart, each marked with `tend --mark`,
# and the clerk's file and ingest, unmarked), files a report for every act but the
# clerk's and a hand-over, and edits no file (the backlog commands commit by themselves).
# `tend`'s `coordinator: live|none` line picks where a question of its own goes: to the
# coordinator by message (opening `The tender: `, with the shared message rule)
# while one is live, else past the skeptic and through `ask`. It files a report by the
# coordinator's rule (prompts/coordinator.md's _Reports_ line), never into an urgent topic: a stopped or lost one goes in at normal urgency
# and the coordinator hears its id.
# It never talks to the user (no flavor, no AskUserQuestion) and never rotates: past
# its context limit it runs `bye` and the keep-alive opens a fresh one, which loses
# nothing (its marks are in .loops/.tender.json).
(($# == 1)) || die "prompt: tender takes no topic or options"
# The report-filing rule, the coordinator's and the backlog's, worded for one report: in
# Risa's own repo (tool.self) a Risa fault is filed here like any other; elsewhere it goes
# up with --risa, unfiled. Its matching and signal rules are shared.md's (signal-keep,
# report-how, report-other), word for word across the three (self-healing-2): a report's
# [signal <key>] tag is kept, and a tagged match reopens a finished item only once its fix
# is in the named release.
# After it, the fix topic: in Risa's own repo the line already names the _Fix topics_
# section, so it adds none; elsewhere it carries the shared fix-topic rule (shared.md
# fix-topics, after its lead-in), never the whole backlog doc.
if [[ $(config_get tool.self 2>/dev/null || true) == true ]]; then
  switch risa-own
else
  fix_topics_section
fi
# tender.md names the preferences (prefs-read) and asks past the skeptic.
if [[ -n $prefs_store ]]; then switch prefs-store; elif [[ -n $prefs_doc ]]; then switch prefs-doc; fi
fill topic tender
print_prompt tender
exit 0
