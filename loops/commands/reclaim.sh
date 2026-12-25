#!/usr/bin/env bash
# Free disk: list what can go, with sizes, then free it after a yes.
# (prd reclaim)
#
#   reclaim.sh            list, ask, then free
#   reclaim.sh --list     list only
#   reclaim.sh --yes      free without asking
#
# What it frees:
#   - merged slice worktrees (gc's: the branch is merged into its PRD branch),
#     removed with rm.sh (worktree, stack, test database, branch);
#   - the stack's leftovers (the stackLeftovers hook, --all: here dangling Docker
#     volumes, anonymous ones and those of a stack no worktree has any more, and
#     dangling images), removed through the hook's `leftovers remove`;
#   - check builds (the config's stack.checkBuild) and Vite caches (node_modules/.vite,
#     also two folders down: a workspace package's) in .loops worktrees.
#
# What it never touches: the main checkout; the data of any stack a worktree's
# stack status names (the hook keeps the main checkout's and the shared test
# database's too); a worktree with uncommitted changes (kept, not removed); the
# caches of a worktree whose server is running. Sizes come from du and the
# hook's KB.
set -euo pipefail
# shellcheck source=stack-lib.sh
source "$(dirname "$0")/stack-lib.sh"
bin=$(dirname "$0")

mode=ask
for a in "$@"; do
  case $a in
    --list | -n | --dry-run) mode=list ;;
    --yes | -y) mode=yes ;;
    -h | --help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "reclaim: unknown option $a (--list, --yes)" ;;
  esac
done

# human KB → 340 KB, 12.5 MB, 1.2 GB.
human() {
  awk -v k="$1" 'BEGIN {
    if (k >= 1048576) printf "%.1f GB\n", k / 1048576
    else if (k >= 1024) printf "%.1f MB\n", k / 1024
    else printf "%d KB\n", k
  }'
}

# A worktree's check build (stack.checkBuild), or none.
check_build=$(config_get stack.checkBuild 2>/dev/null) || check_build=""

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
whole() { [[ $(told checked) == 1 ]] || die "reclaim: stack-front.ts $1 ended without its whole answer; nothing was done"; }

# What can go and what is kept (build's reclaimClass and leftoverItems): merged worktrees whole, the rest's
# caches, then the stack's leftovers. A stack hook that fails stops it, nothing changed.
ask reclaim --main "$main" --loops "$loops" --trunk "$trunk" --prd-cmd "$prd_cmd" --check-build "$check_build" -- "$loops"/*/
whole reclaim
# Each item: kind, target, KB, why. Kept things go in $kept.
kinds=() targets=() sizes=() whys=() kept=""
for line in ${answered[@]+"${answered[@]}"}; do
  case $line in
    kind=*) kinds+=("${line#kind=}") ;;
    target=*) targets+=("${line#target=}") ;;
    kb=*) sizes+=("${line#kb=}") ;;
    why=*) whys+=("${line#why=}") ;;
    kept=*) kept+="  ${line#kept=}"$'\n' ;;
  esac
done

disk_line
echo
total=0
if ((${#kinds[@]} == 0)); then
  echo "Nothing to reclaim."
else
  echo "Can be freed:"
  for i in "${!kinds[@]}"; do
    t=${targets[$i]}; t=${t#"$loops/"}
    printf '  %-9s %-10s %s (%s)\n' "${kinds[$i]}" "$(human "${sizes[$i]}")" "$t" "${whys[$i]}"
    total=$((total + sizes[i]))
  done
  echo "  total     $(human "$total") in ${#kinds[@]} item(s)"
fi
[[ -z $kept ]] || printf '\nKept:\n%s' "$kept"
((${#kinds[@]})) || exit 0
[[ $mode == list ]] && exit 0
if [[ $mode == ask ]]; then
  echo
  read -r -p "Free these ${#kinds[@]}? [y/N] " answer || answer=""
  [[ $answer =~ ^[Yy] ]] || { echo "Nothing changed."; exit 0; }
fi

freed=0 failed=0
for i in "${!kinds[@]}"; do
  t=${targets[$i]} ok=1
  case ${kinds[$i]} in
    worktree) "$bin/rm.sh" "$t" || ok="" ;;
    volume | image) stack_hook stackLeftovers remove "${kinds[$i]}" "$t" >/dev/null || ok="" ;;
    build) rm -rf "$t" && rm -f "${t%/"$check_build"}/.serve-built" || ok="" ;;
    vite) rm -rf "$t" || ok="" ;;
  esac
  if [[ -n $ok ]]; then
    freed=$((freed + sizes[i]))
  else
    echo "couldn't free ${kinds[$i]} ${t#"$loops/"} (see above)" >&2; failed=$((failed + 1))
  fi
done
echo
echo "Freed $(human "$freed")$( ((failed)) && echo "; $failed item(s) not freed")."
disk_line
((failed == 0))
