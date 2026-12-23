#!/usr/bin/env bash
# Landing on an unsynced tip (land.sh): what dev brought, the temporary merge the
# typecheck runs on, and clearing a merge a kill left behind.
#
#   unsynced.sh typecheck DIR TIP DEV [lint]
#       merge DEV into DIR without committing, run the config's typegen and
#       typecheck (and with `lint`, its lint: commands.lint), and put DIR back at
#       TIP on every exit it can catch. Edits made in DIR while it runs are put
#       back after, or saved as a patch in DIR's git dir and named on stderr
#       (RISA-1513). land.sh runs it inside a check lease, with `lint` when
#       dev-brought's verdict asks for it.
# Exits: 0 passed, 3 the merge conflicts, 4 the typecheck or lint failed (an unset
# commands.lint fails it), 5 the worktree holds a check or browser lease, 6 the
# worktree isn't clean at TIP.
#
# Source it for unsynced_verdict, unsynced_dev_brake, unsynced_commits and
# unsynced_clear. The marker
# (in the worktree's git dir, so it never shows as a change) is written before the
# merge starts: `tip dev pid`, then the process's start time, so a reused pid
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

# unsynced_verdict DEV TIP → `go<TAB>dev sha<TAB>base<TAB>lint<TAB>markdown`, or
# `no<TAB>reason`; the fourth field is `lint` when the verdict asks for the merge to
# be linted, else empty, and the fifth `N first` when the merge takes N Markdown
# files both sides changed (dev-brought's sharedMarkdown), else empty. Read fields
# past the third with cut: `read` collapses an empty field between tabs. It goes ahead only on `answered && drift && !refusal`; empty or unreadable output from
# landing/dev-brought.ts is a refusal. The tool's path is resolved because its main guard
# compares it with import.meta.url, which has symlinks resolved.
unsynced_verdict() {
  local tool out
  tool="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/dev-brought.ts"
  out=$(node "$tool" --repo "$main" --dev "$1" --tip "$2" 2>/dev/null) || out=""
  node -e '
    let v = null;
    try { v = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch {}
    if (!v || !v.answered) console.log("no\t" + (v?.refusal ?? "git could not say what dev brought"));
    else if (v.refusal) console.log("no\t" + v.refusal);
    else if (!v.drift) console.log("no\tdev brought nothing to land over");
    else {
      const md = v.sharedMarkdown ?? [];
      const mdField = md.length ? md.length + " " + md[0] : "";
      console.log("go\t" + v.dev + "\t" + v.base + "\t" + (v.lint ? "lint" : "") + "\t" + mdField);
    }
  ' <<< "$out"
}

# unsynced_safe BRANCH DEV → true when dev's drift needs no merge: land could take
# BRANCH unsynced (its files miss dev's and dev brought nothing risky). `sync`, `pr`
# and `ready` share this, so a skipped sync never blocks the next step. A merge
# that conflicts isn't safe though dev-brought's verdict goes (Markdown both sides
# changed isn't shared): sync then merges and stops on it at once, and pr refuses,
# not land (RISA-1620). merge_conflicts_outside judges that conflict, as land does.
unsynced_safe() {
  local go
  [[ ${RISA_UNSYNCED:-} != off ]] || return 1
  IFS=$'\t' read -r go _ <<< "$(unsynced_verdict "$2" "$1")"
  [[ $go == go ]] || return 1
  ! merge_conflicts_outside "$2" "$1"
}

# merge_conflicts_outside TRUNK BRANCH → true when merging TRUNK into BRANCH stops
# on a conflict (git merge-tree: no worktree touched) outside the CI lists BRANCH
# only took (trunk_list_taken): sync takes TRUNK's copy of those again (RISA-1448),
# so they are none, though merge_taken names them (space-separated; else empty) for
# a caller whose own merge would stop on them (land.sh syncs first). A merge-tree
# that can't run says nothing (false): a later merge still judges it. unsynced_safe
# and land.sh's merge_conflicts share it (RISA-1628). With a third argument
# `changelog` (land.sh's), a CHANGELOG.md conflict that sync's rebuild settles
# (landing/sync-changelog.ts resolves) is none too, and joins merge_taken: land syncs over
# it rather than refusing (RISA-1765), and so is a loops/docs-budget.ts conflict only
# inside BUDGETS, which sync keeps each doc's higher budget for (RISA-2250), and a
# ci/test-times.json conflict, which sync merges row by row (RISA-3708), and a
# loops/checks/context-pairs.json one, whose counts sync adds up (RISA-4819).
merge_taken=""
merge_conflicts_outside() {
  local rc=0 out f l
  merge_taken=""
  out=$(git -C "$main" merge-tree --write-tree --no-messages --name-only "$1" "$2" 2>/dev/null) || rc=$?
  ((rc == 1)) || return 1
  while IFS= read -r f; do
    if [[ ${3:-} == changelog && ($f == CHANGELOG.md || $f == loops/docs-budget.ts || $f == ci/test-times.json || $f == loops/checks/context-pairs.json) ]] &&
      node "$(dirname "${BASH_SOURCE[0]}")/sync-changelog.ts" resolves "$main" "$1" "$2" "$f" 2>/dev/null; then
      merge_taken+="${merge_taken:+ }$f"
      continue
    fi
    for l in ${ci_lists[@]+"${ci_lists[@]}"}; do
      if [[ $f == "$l" ]] && trunk_list_taken "$2" "$f" "$1"; then
        merge_taken+="${merge_taken:+ }$f"
        continue 2
      fi
    done
    merge_taken=""
    return 0
  done < <(tail -n +2 <<< "$out" | grep . || true)
  return 1
}

# unsynced_dev_brake SHA → sets dev_brake to why dev is known to be braked, or
# empty, and dev_brake_unread to why its state couldn't all be read, or empty.
# Known braked: the latest whole-tier verdict of SHA, or of origin/<trunk>'s tip
# after a fetch (a brake on a newer origin the local dev hasn't pulled), is a
# brake, or a dev-brake notice is live (a brake on an earlier commit stays in
# force through it). Read only: `ci <sha>` requests no run. No verdict or an
# unknown one is no known brake; an unreachable GitHub, a failed fetch or an
# unreadable board is an unread state, which callers judge (a skeptic's --force
# refuses on it; an unsynced landing warns and goes on). Paths are resolved
# because ci.mjs's main guard compares its path with import.meta.url.
# dev_brake_fixed is set when the brake is only live notices, each of whose item
# has its commit on SHA (unsynced_brake_fixed): the fix landed and no run on the
# trunk has cleared the notice yet, so a sync, which CI then tests, lands it
# (RISA-2757). A CI verdict's brake never sets it.
# With a second argument `notices`, it reads only the dev-brake notices: no fetch
# and no GitHub call (land.sh's conflict refusal, which names a live brake first).
dev_brake="" dev_brake_unread="" dev_brake_warned="" dev_brake_fixed=""
unsynced_dev_brake() {
  local sha=$1 here out rc=0 origin="" unread=() first
  dev_brake="" dev_brake_unread="" dev_brake_fixed=""
  here=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
  if [[ ${2:-} == notices ]]; then
    :
  elif git -C "$main" fetch --quiet origin "$trunk" 2>/dev/null; then
    origin=$(git -C "$main" rev-parse --verify --quiet "refs/remotes/origin/$trunk") || origin=""
  fi
  [[ -n $origin || ${2:-} == notices ]] || unread+=("couldn't fetch origin/$trunk")
  # SHA first: its brake reads as dev's, as before.
  if [[ ${2:-} != notices ]] && unsynced_tip_brake "$sha"; then
    dev_brake="CI reads a brake on $trunk's tip ${sha:0:8}"
    return 0
  fi
  [[ ${2:-} == notices ]] || ((tip_brake_rc != 2)) || unread+=("GitHub couldn't be read for ${sha:0:8}'s verdict")
  if [[ -n $origin && $origin != "$sha" ]]; then
    if unsynced_tip_brake "$origin"; then
      dev_brake="CI reads a brake on origin/$trunk's tip ${origin:0:8}, newer than the $trunk it measures against"
      return 0
    fi
    ((tip_brake_rc != 2)) || unread+=("GitHub couldn't be read for origin/$trunk's tip ${origin:0:8}")
  fi
  out=$(node -e '
    const [brake, notices, dir] = process.argv.slice(1);
    Promise.all([import(brake), import(notices)])
      .then(([{ noticeKey, parseBrakeNotice }, { listNotices }]) => {
        for (const n of listNotices(dir)) {
          const p = noticeKey(String(n.text)) && parseBrakeNotice(String(n.text));
          if (p) console.log(p.id + "\t" + String(n.text).replace(/\s+/g, " "));
        }
      })
      .catch(() => process.exit(3));
  ' "$here/../../ci/brake-notice.mjs" "$here/../attention/door.ts" "${RISA_NOTICES_DIR:-$loops/.notices}" 2>/dev/null) || rc=$?
  if ((rc != 0)); then
    unread+=("couldn't read the dev-brake notices")
  elif [[ -n $out ]]; then
    first=$(head -1 <<< "$out")
    dev_brake="a dev-brake notice is live: ${first#*$'\t'}"
    ! unsynced_brake_fixed "$sha" "$(cut -f1 <<< "$out")" || dev_brake_fixed=1
    return 0
  fi
  if ((${#unread[@]})); then
    dev_brake_unread=$(printf '%s; ' "${unread[@]}")
    dev_brake_unread=${dev_brake_unread%; }
  fi
  return 0
}

# unsynced_brake_fixed SHA IDS → true when every item in IDS (one a line) has its
# commit (the backlog's `commit`) on SHA. A field naming several SHAs (space- or
# comma-separated, set by hand for a fix in more than one commit) is on SHA when
# any one of them is (RISA-2790). An unreadable backlog, an item with no commit or
# none of its SHAs on SHA is false: the brake stands.
unsynced_brake_fixed() {
  local items id commit config one fixed shas
  config="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/../config/config.ts"
  items=$(cd "$main" && backlog_run list --all --json 2>/dev/null) || return 1
  while IFS= read -r id; do
    [[ -n $id ]] || continue
    commit=$(cd "$main" && node -e '
      const id = process.argv[1];
      import(process.argv[2]).then(({ backlogIds }) => {
        const rows = JSON.parse(require("fs").readFileSync(0, "utf8").trim().split("\n").at(-1));
        const ids = backlogIds();
        const hit = rows.find((r) => ids.normalize(String(r.id)) === id);
        if (hit?.commit) console.log(hit.commit);
      }).catch(() => process.exit(3));
    ' "$id" "$config" <<< "$items" 2>/dev/null) || return 1
    [[ -n $commit ]] || return 1
    fixed=0
    read -ra shas <<< "${commit//,/ }"
    for one in "${shas[@]}"; do
      git -C "$main" merge-base --is-ancestor "$one^{commit}" "$1^{commit}" 2>/dev/null && fixed=1 && break
    done
    ((fixed)) || return 1
  done <<< "$2"
  return 0
}

# unsynced_tip_brake SHA → true when SHA's latest whole-tier verdict is a brake.
# Sets tip_brake_rc: 0 a brake, 1 none known (no verdict, or not a brake), 2
# unreadable (GitHub couldn't be reached, or ci.mjs didn't run).
tip_brake_rc=1
unsynced_tip_brake() {
  local here out rc=0
  here=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
  out=$(cd "$main" && node "$here/../../ci/ci.mjs" "$1" 2>/dev/null) || rc=$?
  if ((rc == 1)) && grep -q "^verdict: brake · [^ ]* · ${1:0:8} · " <<< "$out"; then
    tip_brake_rc=0
  elif ((rc > 6)) || { ((rc == 5)) && grep -q "^verdict: unknown (GitHub can't be reached)" <<< "$out"; }; then
    tip_brake_rc=2
  else
    tip_brake_rc=1
  fi
  ((tip_brake_rc == 0))
}

# unsynced_commits BASE DEV → how many of dev's first-parent commits since BASE
# changed something other than the files trunk_drift skips (drift_skipped).
unsynced_commits() {
  local c n=0
  for c in $(git -C "$main" rev-list --first-parent "$1..$2"); do
    if [[ -n $(git -C "$main" diff --name-only --no-renames "$c^1" "$c" |
      not_files ${drift_skipped[@]+"${drift_skipped[@]}"}) ]]; then
      n=$((n + 1))
    fi
  done
  echo "$n"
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
    trap - EXIT TERM INT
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
