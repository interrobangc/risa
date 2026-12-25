#!/usr/bin/env bash
# Clean up leftover worktrees and stacks, after a yes. (prd gc)
#
#   gc.sh            list them, ask, then clean up
#   gc.sh --list     list them only
#   gc.sh --yes      clean up without asking
#
# Two kinds (prd status flags the same ones):
#   - a slice worktree whose branch is merged into its PRD branch: removed with
#     rm.sh (worktree, stack, test database, branch). One with uncommitted
#     changes is refused and kept, and so is one its wave still needs (not
#     landed, or a requested run of its topic with no verdict).
#   - a stack stopped for over RISA_GC_STOPPED_HOURS (24): taken down with
#     `stack.sh down` (containers, data, slot); the worktree stays.
set -euo pipefail
# shellcheck source=stack-lib.sh
source "$(dirname "$0")/stack-lib.sh"
bin=$(dirname "$0")

mode=ask
for a in "$@"; do
  case $a in
    --list | -n | --dry-run) mode=list ;;
    --yes | -y) mode=yes ;;
    *) die "gc: unknown option $a (--list, --yes)" ;;
  esac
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
whole() { [[ $(told checked) == 1 ]] || die "gc: stack-front.ts $1 ended without its whole answer; nothing was done"; }

# What goes and what stays, a line each as it is read (build's gcCandidate).
limit=$(gc_stopped_after)
ask gc --loops "$loops" --trunk "$trunk" --limit "$limit" -- "$loops"/*/
whole gc
remove=() down=()
for line in ${answered[@]+"${answered[@]}"}; do
  case $line in
    remove=*) remove+=("${line#remove=}") ;;
    down=*) down+=("${line#down=}") ;;
  esac
done

total=$((${#remove[@]} + ${#down[@]}))
if ((total == 0)); then echo "Nothing to clean up."; exit 0; fi
[[ $mode == list ]] && exit 0
if [[ $mode == ask ]]; then
  read -r -p "Clean up these $total? [y/N] " answer || answer=""
  [[ $answer =~ ^[Yy] ]] || { echo "Nothing changed."; exit 0; }
fi

failed=0
for name in ${remove[@]+"${remove[@]}"}; do
  "$bin/rm.sh" "$name" || { echo "kept $name (see above)" >&2; failed=$((failed + 1)); }
done
for name in ${down[@]+"${down[@]}"}; do
  "$bin/stack.sh" down "$name" || { echo "couldn't take down $name's stack (see above)" >&2; failed=$((failed + 1)); }
done
((failed == 0)) || { echo "$failed of $total not cleaned up" >&2; exit 1; }
echo "Cleaned up $total."
