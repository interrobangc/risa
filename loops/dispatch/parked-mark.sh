#!/usr/bin/env bash
# Whether the dispatcher's last tick found a parked lane, for a shell command that starts no Node to ask (loops/commands/ls.sh,
# RISA-5999): the state's place and its shape stay here (RISA-6185). Source this file.

# parked_marked LOOPS → 0: the state in LOOPS (a main checkout's .loops) marks one, or can't be read, so the caller is to
# ask parked-lanes.ts; 1: it marks none, or there is no state.
parked_marked() {
  local state=$1/.dispatch.json rc=0
  [[ -e $state ]] || return 1
  # An empty list marks none.
  grep -qsE '"parkedLanes": ?\[($|[^]])' "$state" || rc=$?
  ((rc != 1))
}
