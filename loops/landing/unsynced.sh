#!/usr/bin/env bash
# Landing on an unsynced tip (land.sh; the judge is landing/tip-judge.ts): the temporary merge the
# typecheck runs on, and clearing a merge a kill left behind.
#
#   unsynced.sh typecheck DIR TIP DEV [lint]
#       merge DEV into DIR without committing, run the config's typegen and
#       typecheck (and with `lint`, its lint: commands.lint), and put DIR back at
#       TIP on every exit it can catch. Edits made in DIR while it runs are put
#       back after, or saved as a patch in DIR's git dir and named on stderr
#       (RISA-1513). A landing runs it inside a check lease, with `lint` when
#       dev-brought's verdict asks for it.
# Exits: 0 passed, 3 the merge conflicts, 4 the typecheck or lint failed (an unset
# commands.lint fails it), 5 the worktree holds a check or browser lease, 6 the
# worktree isn't clean at TIP.
#
# Source it for unsynced_safe and unsynced_clear. The marker (in the worktree's git
# dir, so it never shows as a change) is written before the merge starts: `tip dev pid`, then the process's start time, so a reused pid
# doesn't read as a live landing. `land`, `check` and `sync` call unsynced_clear.

# shellcheck source=shared/lib.sh
declare -F env_get >/dev/null || source "$(dirname "${BASH_SOURCE[0]}")/../shared/lib.sh"

unsynced_marker() { echo "$(git -C "$1" rev-parse --absolute-git-dir)/$project_name-unsynced-merge"; }

# unsynced_started PID → when that process started, or nothing.
unsynced_started() { ps -p "$1" -o lstart= 2>/dev/null | xargs; }

# unsynced_clear DIR → abort the temporary merge a killed landing left in DIR. It
# refuses while that landing is still running, and leaves alone any merge that
# isn't the marked one.
unsynced_clear() {
  local marker gd tip="" dev="" pid="" started=""
  marker=$(unsynced_marker "$1") || return 0
  [[ -f $marker ]] || return 0
  { read -r tip dev pid; read -r started; } < "$marker" || true
  if [[ -n $pid && -n $started && $(unsynced_started "$pid") == "$started" ]]; then
    die "a landing is typechecking a temporary merge in $1 (pid $pid): wait for it to finish"
  fi
  gd=$(git -C "$1" rev-parse --absolute-git-dir)
  if [[ -f $gd/MERGE_HEAD ]]; then
    if [[ $(git -C "$1" rev-parse HEAD) == "$tip" && $(cat "$gd/MERGE_HEAD") == "$dev" ]]; then
      git -C "$1" merge --abort || die "couldn't abort the leftover temporary merge in $1"
      echo "aborted a temporary merge a stopped landing left in $1"
    else
      echo "warning: $1 has a merge that isn't the landing's temporary one; left alone" >&2
    fi
  fi
  rm -f "$marker"
}

# unsynced_safe BRANCH DEV → true when dev's drift needs no merge: land could take
# BRANCH unsynced (its files miss dev's and dev brought nothing risky). `sync`, `pr`
# and `ready` share this, so a skipped sync never blocks the next step. A merge
# that conflicts isn't safe though dev-brought's verdict goes (Markdown both sides
# changed isn't shared): sync then merges and stops on it at once, and pr refuses,
# not land (RISA-1620). The judge is a landing's own (landing/tip-acts.ts safe); a
# start that fails is no.
unsynced_safe() {
  node "$loops_lib_dir/landing/tip-acts.ts" safe --main "$main" --branch "$1" --base "$2" 2>/dev/null
}

unsynced_typecheck() {
  # Not local: the EXIT trap runs after this function has returned.
  dir=$1 tip=$2 dev=$3 child="" merged="" gd=""
  local lint=${4:-}
  local log wt kind
  wt=$(basename "$dir")
  gd=$(git -C "$dir" rev-parse --absolute-git-dir)
  marker=$(unsynced_marker "$dir")
  log=$gd/$project_name-unsynced.log
  for kind in check browser; do
    if ! "$(dirname "${BASH_SOURCE[0]}")/../lease.sh" wait "$kind" --worktree "$wt" --timeout 0 >/dev/null 2>&1; then
      echo "$wt holds a $kind lease" >&2
      return 5
    fi
  done
  [[ $(git -C "$dir" rev-parse HEAD) == "$tip" && -z $(git -C "$dir" status --porcelain) ]] || return 6

  restore() {
    local edits="" saved files reset=""
    trap - EXIT
    # Once it puts the worktree back, a second signal (Ctrl-C reaches every process, and a stopped
    # phase is told twice) never cuts it short.
    trap '' TERM INT
    [[ -z $child ]] || lease_kill_tree "$child"
    # Clean at TIP before the merge, so what differs from the merged tree now was
    # written during the run: the steps' output is ignored, so it's someone's edit
    # (RISA-1513). Keep it as a patch and put it back after the reset.
    [[ -z $merged ]] || edits=$(git -C "$dir" diff --binary "$merged" 2>/dev/null) || edits=""
    git -C "$dir" merge --abort 2>/dev/null || true
    if [[ $(git -C "$dir" rev-parse HEAD) == "$tip" ]]; then
      git -C "$dir" reset -q --hard "$tip"
      reset=1
    fi
    if [[ -n $edits ]] && ! { [[ -n $reset ]] && git -C "$dir" apply --binary - <<< "$edits" 2>/dev/null; }; then
      saved=$gd/$project_name-unsynced-edits-$(date +%Y%m%d%H%M%S)-$$.patch
      printf '%s\n' "$edits" > "$saved"
      files=$(git -C "$dir" apply --numstat - <<< "$edits" 2>/dev/null | cut -f3 | paste -sd ' ' -)
      echo "edits made in $dir during the landing's typecheck couldn't be put back (${files:-see the patch}): saved in $saved (git -C $dir apply $saved)" >&2
    fi
    rm -f "$marker"
  }
  step() {
    local rc=0
    # Under the worktree's typegen lock: a serve beside it runs typegen too (RISA-1328).
    (cd "$dir" && with_typegen_lock "$dir" run_project "$1") >> "$log" 2>&1 &
    child=$!
    wait "$child" || rc=$?
    child=""
    return "$rc"
  }
  printf '%s %s %s\n%s\n' "$tip" "$dev" "$$" "$(unsynced_started "$$")" > "$marker"
  trap restore EXIT
  trap 'restore; exit 143' TERM
  trap 'restore; exit 130' INT
  : > "$log"
  git -C "$dir" merge --no-commit --no-ff -q "$dev" >> "$log" 2>&1 || return 3
  merged=$(git -C "$dir" write-tree) || merged=""
  if ! step typegen || ! step typecheck || { [[ $lint == lint ]] && ! step lint; }; then
    tail -30 "$log" >&2
    return 4
  fi
  return 0
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  set -uo pipefail
  # shellcheck source=../shared/lib.sh
  source "$(dirname "$0")/../shared/lib.sh"
  [[ ${1:-} == typecheck && ($# == 4 || ($# == 5 && $5 == lint)) ]] || die "usage: unsynced.sh typecheck DIR TIP DEV [lint]"
  shift
  unsynced_typecheck "$@"
  exit $?
fi
