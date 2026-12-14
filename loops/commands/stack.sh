#!/usr/bin/env bash
# Add, remove or read a worktree's dev stack, through the project's stack hooks
# (the config's hooks.stackUp, stackDown, stackStatus, stackReady, stackReset).
# (prd stack up|down|status|ready [name] | reset)
#
#   stack.sh up [name]       lease a slot and bring the stack up (the hook writes
#                            its env files, starts it, migrates and seeds); on a
#                            worktree that has a stopped stack, start it again
#   stack.sh down [name]     take the stack down (the hook removes it, its data
#                            and its env files) and release the slot lease;
#                            --if-up: silent when there's none (the hand-off's
#                            read, risa watch --handoff, runs it; RISA-3108)
#   stack.sh status [name]   the stack's facts, key=value lines (none: no stack)
#   stack.sh ready [name]    the same, exit 0 only when the stack runs
#   stack.sh reset           wipe the stack's data, then migrate, seed and start
#                            it again (the stackReset hook): only the worktree
#                            you're in, never a named one or the main checkout's,
#                            and only when it has a stack, its slot lease is its
#                            own and its host is local; else it runs nothing
#
# With no stack hooks there is no stack: down releases any slot lease and says
# so, and status and ready say so on stderr; each exits 0.
#
# The name defaults to the worktree you're in. The core keeps the slot leases
# and the disk guard; every fact about the stack is the hook's, as key=value
# lines on its stdout (its progress goes to stderr).
#
# --help (or -h) anywhere in the arguments prints this and exits 0, before any
# lease, hook, docker, migrate or seed (RISA-1357).
set -euo pipefail
stack_usage() { sed -n '2,29p' "$0" | sed 's/^# \{0,1\}//'; }
for arg in "$@"; do
  case $arg in -h | --help) stack_usage; exit 0 ;; esac
done
# shellcheck source=stack-lib.sh
source "$(dirname "$0")/stack-lib.sh"

cmd=${1:-}; (($#)) && shift
if_up="" args=()
for arg in "$@"; do
  if [[ $arg == --if-up ]]; then if_up=1; else args+=("$arg"); fi
done
# reset takes no name: only the calling worktree's own stack (RISA-1385).
if [[ $cmd == reset ]]; then
  ((${#args[@]} == 0)) || die "stack reset: it takes no name; run it inside the worktree whose stack it resets"
  [[ -n $(here_name) ]] || die "stack reset: run it inside a .loops worktree; the main checkout's stack is never reset"
fi
name=${args[0]:-$(here_name)}
[[ -n $name ]] || die "stack $cmd: give a worktree name, or run it inside a .loops worktree"
dir=$loops/$name
[[ -d $dir ]] || die "no worktree at $dir"
branch=$(git -C "$dir" branch --show-current)
prd=$(tool_command prd)

case $cmd in
  up)
    require_disk "a stack for $name"
    args=()
    proj=$(fact project "$(stack_hook stackStatus "$dir" 2>/dev/null || true)")
    if [[ -n $proj ]]; then
      echo "$name already has a stack ($proj); starting it"
    else
      lease_free_slot "$name"
      args=(--slot "$slot")
    fi
    # The hook undoes a half-made stack itself; the slot lease is ours to give back.
    if ! facts=$(stack_hook stackUp "$dir" ${args[@]+"${args[@]}"} --base "$(parent_of "$branch")"); then
      [[ -n $proj ]] || release_slot "$name"
      die "stack up failed for $name"
    fi
    echo
    echo "Stack up for $name (slot $(fact slot "$facts"), project $(fact project "$facts"))"
    echo "  dev server   $prd serve $name   → $(fact url "$facts")"
    summary=$(fact summary "$facts")
    [[ -z $summary ]] || echo "  $summary"
    echo "  done with it $prd stack down $name"
    ;;
  down)
    # No stackDown hook: there's no stack to take down; a lease is still ours (RISA-991).
    if ! has_hook stackDown; then
      release_slot "$name"
      [[ -n $if_up ]] || echo "$name has no stack"
      exit 0
    fi
    # --if-up: no lease and no stack the status hook knows is a quiet no-op.
    if [[ -n $if_up ]] && ! leased_by "$name" && [[ -z $(fact project "$(stack_hook stackStatus "$dir" 2>/dev/null || true)") ]]; then
      exit 0
    fi
    facts=$(stack_hook stackDown "$dir" --base "$(parent_of "$branch")") || die "stack down failed for $name"
    release_slot "$name"
    proj=$(fact project "$facts")
    [[ -n $proj ]] || { [[ -n $if_up ]] || echo "$name has no stack"; exit 0; }
    echo "Stack down for $name: $proj removed, slot released ($prd stack up $name brings it back)"
    ;;
  reset)
    # Every check before any hook that changes anything: a refusal runs nothing.
    facts=$(stack_hook stackStatus "$dir" 2>/dev/null || true)
    proj=$(fact project "$facts")
    [[ -n $proj ]] || die "stack reset: $name has no stack"
    leased_by "$name" || die "stack reset: $name holds no slot lease, so the stack isn't its own"
    # The slot the stack's facts name must be the one this worktree leases, not
    # another lane's (a worktree with a lease of its own could name another's slot).
    st_slot=$(fact slot "$facts")
    if [[ -n $st_slot && $(cat "$leases/$st_slot/name" 2>/dev/null) != "$name" ]]; then
      die "stack reset: $name's stack names slot $st_slot, whose lease isn't $name's"
    fi
    host=$(fact host "$facts")
    case ${host:-localhost} in
      localhost | 127.0.0.1 | ::1) ;;
      *) die "stack reset: $name's stack is on $host, not this machine" ;;
    esac
    # No reset hook: down and up would delete its data silently, so neither runs.
    has_hook stackReset || die "stack reset: no stackReset hook in the config"
    stack_hook stackReset "$dir" --base "$(parent_of "$branch")" >/dev/null || die "stack reset failed for $name"
    echo "Stack reset for $name ($proj)"
    ;;
  status | ready)
    hook=stackStatus
    [[ $cmd == status ]] || hook=stackReady
    has_hook "$hook" || { echo "$name: no stack hooks in the config" >&2; exit 0; }
    stack_hook "$hook" "$dir"
    ;;
  *) stack_usage >&2; exit 1 ;;
esac
