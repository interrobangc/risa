/**
 * A stub lsof for a tidy test: no process listens or is found at work anywhere, and each pid asked
 * for by `-p` (sessions.ts cwdsOf) works in /. The tests read the machine's own process table, and a
 * claude there whose folder lsof left out would keep every worktree and release (RISA-4588).
 */
export const IDLE_LSOF = `#!/usr/bin/env bash
while (($#)); do
  if [[ $1 == -p ]]; then
    for p in \${2//,/ }; do printf 'p%s\\nfcwd\\nn/\\n' "$p"; done
    exit 0
  fi
  shift
done
exit 1
`;
