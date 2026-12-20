# shellcheck shell=bash
# prompts/coordinator.sh: prompt.sh coordinator, the coordinator: the standing session
# that takes the backlog session's non-user work (the mailbox, the reports the tender
# leaves, the tender's hand-overs, self-healing, releases (the user's, and alone only an urgent
# fix's patch: ship --by coordinator --for <id>, ship-starter.ts), row moves on the user's stated
# priorities), kind and record name
# `coordinator`, Remote Control name `coordinator (<project>)`, in the main checkout on
# Opus. Sourced by prompt.sh after shared.sh; it exits.
# Its rules live in coordinator.md, not in a role doc (roles.coordinator.additions, when set, is read
# first). It never talks to the user (no flavor, no AskUserQuestion): it decides and
# reports each act, and asks only for what the never list names, through the skeptic and
# `ask`. It never rotates and writes no brief: past its context limit it notes each open
# thread (`coordinator note`, hub rows) and runs `bye`; the keep-alive opens a fresh one,
# which reads the notes.
# The tender (prompts/tender.sh) is its peer below it (RISA-1429): while it is live it
# files reports (messages.ts leftToTender keeps a report from this mailbox for
# REPORT_MIN, 30 minutes), and a stall question it can't move it hands over
# (asks --to-coordinator: held for COORDINATOR_MIN, 15 minutes, then the user's). Every
# message it sends here opens `The tender: `, since a mailbox line shows only the
# sender's project and machine.
(($# == 1)) || die "prompt: coordinator takes no topic or options"
coordinator_additions=$(config_get roles.coordinator.additions 2>/dev/null || true)
[[ -z $coordinator_additions ]] || {
  section additions
  fill additions_file "$coordinator_additions"
}
# coordinator.md names the preferences (prefs-read).
prefs_read_section
prefs_start_section
print_prompt coordinator
exit 0
