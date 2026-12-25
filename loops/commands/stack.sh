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
# The rules are build's (build/stack-rules.ts), asked through one front (commands/stack-front.ts, which says
# what each word answers): this file sequences, and runs the hooks that change anything. ask WORD ARG… runs a
# word and takes its `key=value` answer from fd 3; the lines for the user pass as they come. Any ending but 0
# is the front's own, said by it, and ends this with it; an answer cut short is no answer.
front=$loops_lib_dir/commands/stack-front.ts
ask() {
  local rc=0 line
  answered=()
  { answer=$(node "$front" "$@" 3>&1 >&4 4>&- </dev/null); } 4>&1 || rc=$?
  ((rc == 0)) || exit "$rc"
  while IFS= read -r line; do answered+=("$line"); done <<<"$answer"
}
# told KEY → the answer's value for KEY (its last), nothing when it has none.
told() {
  local line value=""
  for line in ${answered[@]+"${answered[@]}"}; do [[ $line != "$1="* ]] || value=${line#*=}; done
  printf '%s' "$value"
}
# whole WORD → dies unless the answer came whole.
whole() { [[ $(told checked) == 1 ]] || die "stack: stack-front.ts $1 ended without its whole answer; nothing was done"; }
# give_back → the slot lease of a stack that didn't come up (commands/slot-front.ts).
give_back() {
  ts_node "$loops_lib_dir/commands/slot-front.ts" release "$loops" "$name" </dev/null ||
    die "slot-front.ts release $name: failed (exit $?)"
}
hooks=""
for h in stackDown stackReset stackStatus stackReady; do
  ! has_hook "$h" || hooks+="${hooks:+ }$h"
done

# Which worktree, and what the word does to its stack: every refusal, before any hook that changes anything.
ask first --loops "$loops" --here "$(here_name)" --hooks "$hooks" ${if_up:+--if-up 1} -- "$cmd" ${args[@]+"${args[@]}"}
whole first
name=$(told name) dir=$(told dir) branch=$(told branch)
prd=$(tool_command prd)

case $(told do) in
  done) ;;
  up)
    require_disk "a stack for $name"
    # A stack that is there is started again; else a free slot is leased.
    ask up --loops "$loops" --name "$name" --dir "$dir" --prd-cmd "$prd" --hooks "$hooks"
    whole up
    slot=$(told slot) args=()
    [[ -z $slot ]] || args=(--slot "$slot")
    # The hook undoes a half-made stack itself; the slot lease is ours to give back.
    if ! facts=$(stack_hook stackUp "$dir" ${args[@]+"${args[@]}"} --base "$(parent_of "$branch")"); then
      [[ -z $slot ]] || give_back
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
    facts=$(stack_hook stackDown "$dir" --base "$(parent_of "$branch")") || die "stack down failed for $name"
    # The lease given back, then what went down.
    ask downed --loops "$loops" --name "$name" --prd-cmd "$prd" --proj "$(fact project "$facts")" ${if_up:+--if-up 1}
    ;;
  reset)
    stack_hook stackReset "$dir" --base "$(parent_of "$branch")" >/dev/null || die "stack reset failed for $name"
    echo "Stack reset for $name ($(told proj))"
    ;;
  hook) stack_hook "$(told hook)" "$dir" ;;
  *) stack_usage >&2; exit 1 ;;
esac
