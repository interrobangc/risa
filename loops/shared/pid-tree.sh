# shellcheck shell=bash
# The processes under one: lib.sh sources this, and so does the shell of ref-writer.ts, which loads no more of it.

# pid_tree PID → PID and every process under it, one per line (a pgrep -P walk).
# List a tree before killing it: a child whose parent dies goes to init, out of
# reach (lease-run.sh's stop, session.sh's bounded; RISA-1573, RISA-2007).
# A pgrep that fails (not one that finds none) is said on stderr: the list then lacks what is below.
pid_tree() {
  local c kids rc=0
  echo "$1"
  kids=$(pgrep -P "$1" 2>/dev/null) || rc=$?
  ((rc <= 1)) || echo "pid_tree: what runs below $1 can't be listed (pgrep: $rc)" >&2
  for c in $kids; do pid_tree "$c"; done
}
