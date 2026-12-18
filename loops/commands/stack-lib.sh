#!/usr/bin/env bash
# Stacks, slots and slices for .loops worktrees, shared by commands/new.sh, stack.sh,
# rm.sh, ls.sh and gc.sh. Source it; don't run it. (It sources lib.sh.)
#
# The stack's facts (its project, ports, env files and containers) and the test
# databases are the project's: the core reads them only through the config's
# stack and testDb hooks (stack_hook in lib.sh), as key=value facts. The slot
# leases, slice state and gc ages are the core's.
# shellcheck source=../shared/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/../shared/lib.sh"

# slot_busy N → true when slot N is leased, or the stack hook says a worktree or
# a listening port has it. With no stackStatus hook only a lease counts: the
# hook's empty answer isn't "in use" (RISA-985).
slot_busy() {
  [[ -e $leases/$1 ]] && return 0
  has_hook stackStatus || return 1
  [[ $(fact in_use "$(stack_hook stackStatus --slot "$1" --probe)") != no ]]
}

# lease_free_slot NAME [SLOT] → lease SLOT (or the lowest free one) for NAME and
# set $slot; dies when none is free.
lease_free_slot() {
  local want=${2:-} i
  slot=""
  if [[ -n $want ]]; then
    [[ $want =~ ^[0-9]+$ ]] && ((want >= 1 && want <= 19)) || die "slot must be 1-19"
    slot_busy "$want" && die "slot $want is taken (${prd_cmd} status)"
    lease_slot "$want" "$1" || die "slot $want was just taken"
    slot=$want
  else
    for i in $(seq 1 19); do
      slot_busy "$i" && continue
      lease_slot "$i" "$1" && { slot=$i; break; }
    done
    [[ -n $slot ]] || die "all 19 slots are taken"
  fi
}

# wt_load → reads the worktrees once for a run (RISA-4457: status started ~300 gits on
# a machine of 16 worktrees): `git worktree list --porcelain` from the main checkout gives
# each one's branch and HEAD (wt_branch, wt_head), and each slice branch's parent its
# merges' second parents (merges_of), one `git log` per parent. A folder in .loops the
# list lacks gets its branch read here, once; any other folder, or a run that never
# loaded, reads git as before. wt_dirty_put DIR PORCELAIN keeps a
# worktree's `git status --porcelain` for wt_porcelain. Status's; gc and the rest read git.
wt_paths=() wt_branches=() wt_heads=() wt_ok=() wt_dirt_dirs=() wt_dirt=() mg_parents=() mg_seconds=()
wt_load() {
  local list line path="" branch="" head="" b p i d seen real log
  wt_paths=() wt_branches=() wt_heads=() wt_ok=() mg_parents=() mg_seconds=()
  list=$(git -C "$main" worktree list --porcelain 2>/dev/null) || return 0
  # The list ends each entry with a blank line; the last one's comes as the end.
  while IFS= read -r line; do
    case $line in
      "worktree "*) path=${line#worktree } branch="" head="" ;;
      "HEAD "*) head=${line#HEAD } ;;
      "branch refs/heads/"*) branch=${line#branch refs/heads/} ;;
      "")
        [[ -z $path ]] || { wt_paths+=("$path"); wt_branches+=("$branch"); wt_heads+=("$head"); wt_ok+=(1); }
        path=""
        ;;
    esac
  done <<<"$list"$'\n'
  # A .loops reached through a symlink: git lists the real path.
  real=$(cd "$loops" 2>/dev/null && pwd -P) || real=$loops
  [[ $real == "$loops" ]] || for i in ${wt_paths[@]+"${!wt_paths[@]}"}; do
    [[ ${wt_paths[i]} != "$real"/* ]] || wt_paths[i]=$loops/${wt_paths[i]#"$real"/}
  done
  for d in "$loops"/*/; do
    d=${d%/}
    [[ -d $d ]] && ! _wt_at "$d" || continue
    wt_paths+=("$d") wt_heads+=("")
    if b=$(git -C "$d" branch --show-current 2>/dev/null); then wt_branches+=("$b") wt_ok+=(1); else wt_branches+=("") wt_ok+=(0); fi
  done
  for b in ${wt_branches[@]+"${wt_branches[@]}"}; do
    [[ $b == "$slice_prefix"*/* ]] || continue
    p=$(parent_of "$b") seen=""
    for i in ${mg_parents[@]+"${!mg_parents[@]}"}; do [[ ${mg_parents[i]} != "$p" ]] || seen=1; done
    [[ -z $seen ]] || continue
    mg_parents+=("$p")
    # `--` makes an unknown parent fail, as rev-parse --verify did; "-" marks that.
    if log=$(git -C "$main" log --merges --format='%P' -n 2000 "$p" -- 2>/dev/null); then
      mg_seconds+=("$(awk '{for (i = 2; i <= NF; i++) print $i}' <<<"$log")")
    else
      mg_seconds+=(-)
    fi
  done
}
# _wt_at DIR → sets _wt_i to DIR's index in the loaded list; false when it isn't there.
_wt_at() {
  local i d=${1%/}
  for i in ${wt_paths[@]+"${!wt_paths[@]}"}; do
    [[ ${wt_paths[i]} == "$d" ]] && { _wt_i=$i; return 0; }
  done
  return 1
}
# wt_branch DIR → its branch (nothing when detached); false when git can't say.
wt_branch() {
  if ! _wt_at "$1"; then
    git -C "$1" branch --show-current 2>/dev/null
  elif ((wt_ok[_wt_i])); then
    printf '%s\n' "${wt_branches[_wt_i]}"
  else
    return 1
  fi
}
# wt_head DIR → its HEAD commit.
wt_head() {
  if _wt_at "$1" && [[ -n ${wt_heads[_wt_i]} ]]; then printf '%s\n' "${wt_heads[_wt_i]}"; else git -C "$1" rev-parse HEAD 2>/dev/null; fi
}
# merges_of PARENT DIR → the second parents of the last 2000 merges into PARENT, one a
# line; false when PARENT is no branch.
merges_of() {
  local i
  for i in ${mg_parents[@]+"${!mg_parents[@]}"}; do
    [[ ${mg_parents[i]} == "$1" ]] || continue
    [[ ${mg_seconds[i]} != - ]] || return 1
    [[ -z ${mg_seconds[i]} ]] || printf '%s\n' "${mg_seconds[i]}"
    return 0
  done
  git -C "$2" rev-parse --verify --quiet "$1" >/dev/null 2>&1 || return 1
  git -C "$2" log --merges --format='%P' -n 2000 "$1" 2>/dev/null | awk '{for (i = 2; i <= NF; i++) print $i}'
}
wt_dirty_put() { wt_dirt_dirs+=("${1%/}"); wt_dirt+=("$2"); }
# wt_porcelain DIR → its `git status --porcelain`, kept or read now.
wt_porcelain() {
  local i
  for i in ${wt_dirt_dirs[@]+"${!wt_dirt_dirs[@]}"}; do
    [[ ${wt_dirt_dirs[i]} == "${1%/}" ]] && { printf '%s' "${wt_dirt[i]}"; return 0; }
  done
  git -C "$1" status --porcelain 2>/dev/null
}
# wt_checked_file DIR → checked_file's path, from the worktree's .git file where the shell
# can vouch for it (_git_walk), else from git.
wt_checked_file() {
  if _git_walk "$1" && [[ $_git_at == "${1%/}" ]]; then
    echo "$_git_gd/$project_name-checked"
  else
    checked_file "$1"
  fi
}
# in_lines A B → true when a line of text A is also a line of text B. An awk set:
# `grep -Fx -f` with 2000 patterns took 20 s a slice on macOS (RISA-4457).
in_lines() {
  [[ -n $1 && -n $2 ]] || return 1
  awk 'NR == FNR { s[$0]; next } ($0 in s) { f = 1; exit } END { exit !f }' <(printf '%s\n' "$1") - <<<"$2"
}

# slice_merged DIR → true when the worktree is on slice/<topic>/<n> and its tip
# was merged into prd/<topic> (it's a merge's second parent there), so the
# slice is done. A new slice whose tip is still its base doesn't count. A merge's
# second parent in PARENT's history is in it, so no merge-base call is needed.
slice_merged() {
  local branch tip parent seconds
  branch=$(wt_branch "$1") || return 1
  [[ $branch == "$slice_prefix"*/* ]] || return 1
  parent=$(parent_of "$branch")
  tip=$(wt_head "$1") || return 1
  [[ -n $tip ]] || return 1
  seconds=$(merges_of "$parent" "$1") || return 1
  [[ $'\n'"$seconds"$'\n' == *$'\n'"$tip"$'\n'* ]]
}

# slice_held DIR → for a merged slice its wave still needs, prints why and returns
# true: its tip hasn't reached the trunk, a requested run of its topic has no
# verdict, or GitHub can't say. A slice stays until its wave's verdict is green.
slice_held() {
  local branch topic out rc=0
  branch=$(wt_branch "$1") || return 1
  topic=${branch#"$slice_prefix"}; topic=${topic%%/*}
  if ! git -C "$1" merge-base --is-ancestor HEAD "$trunk" 2>/dev/null; then
    echo "its wave hasn't landed"
    return 0
  fi
  out=$(node "$loops_lib_dir/../ci/outstanding.mjs" "$topic" "$1" 2>/dev/null) || rc=$?
  case $rc in
    0) return 1 ;;
    10) echo "its topic's run has no verdict: ${out//$'\n'/, }" ;;
    *) echo "GitHub can't be read, so its wave's run is unknown" ;;
  esac
}

# slice_state DIR GOING → a slice's place in its wave. GOING is 1 while its
# topic has a requested run out. Handed off: clean, and merged or checked at its
# tip. Fixing: not that, on a branch merged before. Otherwise working.
slice_state() {
  local dir=$1 going=${2:-0} branch parent tip checked seconds
  branch=$(wt_branch "$dir") || return 1
  parent=$(parent_of "$branch")
  tip=$(wt_head "$dir") || return 1
  # Braced, so checked_file's git read is quiet too when the worktree is gone (RISA-2540).
  checked=$({ cut -d' ' -f1 "$(wt_checked_file "$dir")"; } 2>/dev/null || true)
  if [[ -z $(wt_porcelain "$dir") ]] && { [[ $checked == "$tip" ]] || slice_merged "$dir"; }; then
    if ((going)); then echo "waiting for the run"; else echo "handed off"; fi
    return
  fi
  seconds=$(merges_of "$parent" "$dir" 2>/dev/null) || seconds=""
  if [[ -n $seconds ]] && in_lines "$seconds" "$(git -C "$dir" rev-list --first-parent -n 2000 HEAD 2>/dev/null)"; then
    echo "fixing"
  else
    echo "working"
  fi
}

# gc_stopped_after → how long a stack may sit stopped before status flags it
# and gc offers to take it down (seconds; RISA_GC_STOPPED_HOURS, 24).
gc_stopped_after() { echo $((${RISA_GC_STOPPED_HOURS:-24} * 3600)); }

# fmt_age SECS → 3d, 5h or 12m.
fmt_age() {
  local s=$1
  if ((s >= 86400)); then echo "$((s / 86400))d"; elif ((s >= 3600)); then echo "$((s / 3600))h"; else echo "$((s / 60))m"; fi
}
