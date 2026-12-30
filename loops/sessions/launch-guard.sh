#!/bin/sh
# What every Claude launch is told at two moments (RISA-5736; providers' `withGuards` puts it in the
# launch's settings). It starts no node: the text never depends on the session.
#
#   sh launch-guard.sh compacted    SessionStart after a compaction: the skills opened before are gone
#   sh launch-guard.sh worktree     PreToolUse of EnterWorktree: denied, with what to do instead
#
# Any other word prints nothing, so an older release's settings never fail a call.
case "${1:-}" in
compacted)
  printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"This conversation was compacted: the skills you opened before may be cut short or gone. Open again the one for the step in hand before you go on with it (where skills are not listed, `risa doc <name>` prints it)."}}'
  ;;
worktree)
  printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Risa made the folder this session works in, and EnterWorktree would move it out. Stay in the folder your prompt names: start each command with `cd <worktree> && ` and give file tools absolute paths."}}'
  ;;
esac
exit 0
