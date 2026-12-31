#!/usr/bin/env bash
# A warning when the project's pinned risa differs from the release running
# (fleet/pin.ts), then every worktree in .loops: name, slot, branch, commits ahead of the branch
# it merges into, dirty state, its containers and its dev server link, and the
# held PRDs (a hold's date and reason beside it). Then the
# machine's load averages, any stale slot lease, the shared test Postgres,
# leftovers for `gc` (merged slice worktrees and stacks stopped for over
# a day), and who holds the machine-wide leases (browser checks and prd
# check: queueing's holderLines), and after the worktree table the dispatcher (running,
# paused and why, or stopped; its last log entry), the recorded sessions (managed
# or by hand), the open asks, the workers (status-extra.ts: every lease, prd
# command and slice agent with its age, usual time and state), the usage limits (usage.mjs) and the live notices. (status, and status-watch)
# The sessions that ended in the last day are one count; with --ended, a row each.
# With --short, only the counts, the holds, the dispatcher's line and what's stuck (below);
# with --json, the live sessions and workers as one JSON object.
# Its own slow steps (each worktree's git status and stackReady hook, the testDb hook,
# and df) are bounded as status-extra.ts's parts are:
# one still running at RISA_STATUS_BOUND seconds (15 by default) is killed and prints
# `status: <part> skipped after <n>s` in its place (RISA-1129). They and the parts in Node share
# one bound too, RISA_STATUS_WHOLE seconds (75 by default): past it nothing more is waited for
# (RISA-4361). Every part in Node (the holds, usage, notices, CI, load gate and lease holders too) comes from status-extra.ts (RISA-4483): one child, started beside the table.
set -euo pipefail
SECONDS=0 # this run's clock, never one the environment carries
# shellcheck source=stack-lib.sh
source "$(dirname "$0")/stack-lib.sh"

status_bound=${RISA_STATUS_BOUND:-15}
[[ $status_bound =~ ^[1-9][0-9]*$ ]] || status_bound=15
status_whole=${RISA_STATUS_WHOLE:-75}
[[ $status_whole =~ ^[1-9][0-9]*$ ]] || status_whole=75
# When the bounded steps stop waiting: in the table, early enough to leave the sessions and
# workers parts, which wait for it, their own bounds (as status-extra.ts's boundedTexts does).
status_until=$((status_whole - 2 * status_bound))
((status_until * 2 >= status_whole)) || status_until=$(((status_whole + 1) / 2))
# whole_left → the seconds left of the whole bound, for status-extra.ts; at least 1.
whole_left() { echo $((status_whole > SECONDS ? status_whole - SECONDS : 1)); }
# bounded VAR CMD… → runs CMD (a function too) as a job of its own process group,
# stdin closed, its stdout into VAR (trailing newlines dropped, as $(…) does; its stderr
# dropped, so a worktree gone mid-read prints no fatal:, RISA-2540) and its
# exit code into bounded_rc; still running at status_bound seconds, the job is killed
# with its group (a hung git, df or hook under it goes too) and bounded_rc is 124.
# bounded_s is the seconds it had: fewer near status_until, and past that CMD never starts.
# Not in $(…): job control is off in a subshell. macOS has no timeout command.
bounded() {
  local _var=$1 _out _pid _dog _rc=0 _m=$-
  shift
  bounded_s=$((status_until - SECONDS))
  ((bounded_s <= status_bound)) || bounded_s=$status_bound
  if ((bounded_s <= 0)); then
    printf -v "$_var" '%s' ""
    bounded_s=0 bounded_rc=124
    return 0
  fi
  _out=$(mktemp "${TMPDIR:-/tmp}/risa-status.XXXXXX")
  set -m
  "$@" >"$_out" 2>/dev/null </dev/null &
  _pid=$!
  { sleep "$bounded_s"; : >"$_out.cut"; kill -KILL -- "-$_pid"; } >/dev/null 2>&1 &
  _dog=$!
  [[ $_m == *m* ]] || set +m
  wait "$_pid" 2>/dev/null || _rc=$?
  kill -KILL -- "-$_dog" 2>/dev/null || true
  wait "$_dog" 2>/dev/null || true
  printf -v "$_var" '%s' "$(<"$_out")"
  bounded_rc=$_rc
  [[ ! -e $_out.cut ]] || bounded_rc=124
  rm -f "$_out" "$_out.cut"
}
# skipped PART SECS → the line a step cut off at its bound (bounded_s) prints in its place.
skipped() {
  if (($2)); then echo "status: $1 skipped after ${2}s"; else echo "status: $1 skipped: status's ${status_whole}s ran out"; fi
}

# --json (RISA-2904): one JSON object, the live sessions (kind, topic, slice, context)
# and the workers (status-extra.ts --json). Nothing else.
if [[ ${1:-} == --json ]]; then
  RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions} RISA_ASKS_DIR=${RISA_ASKS_DIR:-$loops/.asks} \
    RISA_STATUS_WHOLE=$(whole_left) exec node "$(dirname "$0")/status-extra.ts" --json
fi

# The worktrees' branches and HEADs, and the slice parents' merges, read once (stack-lib.sh
# wt_load, RISA-4457), and the stack hook's main checkout; counted from them, the PRD worktrees.
wt_load
stack_hook_top_load
status_prd_count() {
  local d n=0
  for d in "$loops"/*/; do
    [[ -d $d && $(wt_branch "$d") == "$prd_prefix"* ]] && n=$((n + 1))
  done
  [[ -z $parked_lines ]] || n=$((n - $(grep -c . <<<"$parked_lines")))
  echo "$n"
}
# parked_load → the topics whose worktree holds no lane in $parked_lines, a line each as status prints it
# (parked-lanes.ts, RISA-5240, RISA-5999). No Node starts while neither a record nor the dispatcher's state marks
# one. A read that fails leaves its exit code in $parked_failed, its own words on stderr.
parked_lines="" parked_failed=""
parked_load() {
  local dir=${RISA_SESSIONS_DIR:-$loops/.sessions} rc=0 marks=()
  [[ ! -e $loops/.dispatch.json ]] || marks+=("$loops/.dispatch.json")
  ! compgen -G "$dir/*.json" >/dev/null || marks+=("$dir"/*.json)
  ((${#marks[@]})) || return 0
  # An empty parkedLanes list marks none.
  grep -qsE '"idleEnd"|"parkedLanes": ?\[($|[^]])' "${marks[@]}" || rc=$?
  # 2: a file grep couldn't read may have a mark, so Node looks.
  ((rc != 1)) || return 0
  parked_lines=$(RISA_SESSIONS_DIR=$dir node "$(dirname "$0")/parked-lanes.ts" "$main" "$loops") ||
    { parked_failed=$?; parked_lines=""; }
}
parked_load
# show_parked → those lines, or that they can't be read.
show_parked() {
  if [[ -n $parked_failed ]]; then
    echo "parked: the topics whose lane is free can't be read (exit $parked_failed): the PRD worktrees above count them too"
  elif [[ -n $parked_lines ]]; then
    printf '%s\n' "$parked_lines"
  fi
}

# --short (RISA-1322): the counts (PRD worktrees of the cap, slices in flight,
# sessions live), the holds, the dispatcher's one line and anything stuck or dead
# in full (status-extra.ts --short: a stuck session, a check over its usual time,
# a RISA: flag, a part skipped at its bound). Nothing else: no worktree table.
if [[ ${1:-} == --short ]]; then
  slices=0
  for dir in "$loops"/*/; do
    [[ -d $dir && $(wt_branch "$dir") == "$slice_prefix"* ]] && slices=$((slices + 1))
  done
  counts="PRD worktrees: $(status_prd_count) of $max_prds · slices in flight: $slices"
  short=$(RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions} RISA_ASKS_DIR=${RISA_ASKS_DIR:-$loops/.asks} \
    RISA_STATUS_WHOLE=$(whole_left) node "$(dirname "$0")/status-extra.ts" --short "$counts" 2>/dev/null) || short=""
  printf '%s\n' "${short:-$counts · sessions live: ?}"
  show_parked
  exit 0
fi

# The project's pinned risa against the release running (fleet/pin.ts): one warning line
# when they differ, nothing otherwise (no pin, or a run from a checkout). Node writes the line,
# started only where there is one: an installed release, its folder not the pin's (RISA-4483).
tool_dir=$(cd "$loops_lib_dir/.." && pwd -P)
if installed && pin=$(config_get risaVersion 2>/dev/null) && [[ ${pin#v} != "$(basename "$tool_dir" | sed 's/^v//')" ]]; then
  pin=$(node "$(dirname "$0")/../fleet/pin.ts" --root "$loops_lib_dir/.." 2>/dev/null || true)
  [[ -z $pin ]] || printf '%s\n\n' "$pin"
fi

# What this reads of the worktrees, kept for the workers part (workers.ts readProgress), and the
# parts status-extra.ts writes: one folder, gone with the script.
kept=$(mktemp -d "${TMPDIR:-/tmp}/risa-status.XXXXXX")
# The Node running the parts, while it does: an early exit ends it too.
parts_pid=""
trap '[[ -z $parts_pid ]] || kill "$parts_pid" 2>/dev/null || true; rm -rf "$kept"' EXIT
: >"$kept/worktrees"
# Each HEAD's commit time, "<commit> <epoch seconds>" a line, from one git for them all.
commit_times=""
for head in ${wt_heads[@]+"${wt_heads[@]}"}; do [[ -z $head ]] || printf '%s\n' "$head"; done >"$kept/heads"
[[ ! -s $kept/heads ]] || commit_times=$'\n'$(git -C "$main" log --no-walk=unsorted --format='%H %ct' --stdin <"$kept/heads" 2>/dev/null || true)
# worktree_status FILE DIR → DIR's status into FILE, in the form workers.ts reads (gitProgress).
worktree_status() { git -C "$2" status --porcelain=v2 --branch -z --untracked-files=all >"$1"; }
# first_change FILE → the first change in a worktree_status FILE; nothing when there is none.
first_change() {
  local entry
  while IFS= read -r -d '' entry; do
    [[ $entry == "# "* ]] || { printf '%s\n' "$entry"; return 0; }
  done <"$1"
}
# keep_worktree DIR FILE → a line for DIR in $kept/worktrees, its status in FILE ("": cut off).
# None without its HEAD's time: the workers part then reads DIR itself.
keep_worktree() {
  local head at
  head=$(wt_head "$1") || return 0
  at=${commit_times#*$'\n'"$head "}
  [[ -z $head || $at == "$commit_times" ]] ||
    printf '%s\t%s\t%s\t%s\n' "$1" "$(wt_branch "$1")" "${at%%$'\n'*}" "$2" >>"$kept/worktrees"
}

# Every part in Node, from one child (status-extra.ts --into), started here so that all but the
# sessions and workers run beside the table (RISA-4558); those wait for the `go` line it ends with.
# No CI under Vitest: a test's fixture must not reach the real gh.
ci_branches=""
if [[ -z ${VITEST:-} ]]; then
  for dir in "$loops"/*/; do
    [[ ! -d $dir ]] || ci_branches+=$(wt_branch "${dir%/}" || true)$'\n'
  done
fi
ended=count
[[ ${1:-} != --ended ]] || ended=list
mkfifo "$kept/go"
RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions} RISA_ASKS_DIR=${RISA_ASKS_DIR:-$loops/.asks} \
  RISA_USAGE_DIR=${RISA_USAGE_DIR:-$loops/.usage} RISA_NOTICES_DIR=${RISA_NOTICES_DIR:-$loops/.notices} \
  RISA_STATUS_ENDED=$ended RISA_STATUS_WORKTREES=$kept/worktrees RISA_STATUS_BRANCHES=$ci_branches \
  RISA_STATUS_MAIN=$main \
  RISA_STATUS_WHOLE=$(whole_left) node "$(dirname "$0")/status-extra.ts" --into "$kept" <"$kept/go" >/dev/null 2>&1 &
parts_pid=$!
exec 8>"$kept/go"

fmt='%-22s %-4s %-28s %-22s %-6s %-10s %s\n'
# shellcheck disable=SC2059
printf "$fmt" NAME SLOT BRANCH "AHEAD OF" STATE CONTAINERS "DEV SERVER"
found="" leftovers="" slice_dirs=()
limit=$(gc_stopped_after)
# A project with no stack hook (Risa's own) starts no bounded job for it per worktree (RISA-4558).
stack_ready=""; ! has_hook stackReady || stack_ready=1
for dir in "$loops"/*/; do
  [[ -d $dir ]] || continue
  dir=${dir%/}; name=$(basename "$dir")
  # A worktree removed while this reads (gc, a landing) gets no row, and git's fatal: stays off the terminal (RISA-2540).
  branch=$(wt_branch "$dir") || continue
  [[ -d $dir ]] || continue
  parent=$(parent_of "$branch")
  ahead=$(git -C "$dir" rev-list --count "$parent..HEAD" 2>/dev/null || echo '?')
  cut=""
  bounded _ worktree_status "$kept/$name.status" "$dir"
  if ((bounded_rc == 124)); then
    keep_worktree "$dir" ""
    dirty=? cut+="$(skipped "git status ($name)" "$bounded_s")"$'\n'
  else
    porcelain=$(first_change "$kept/$name.status")
    dirty=$([[ -n $porcelain ]] && echo dirty || echo clean)
    # Kept for the Slices section's slice_state, and for the workers part.
    ((bounded_rc)) || { wt_dirty_put "$dir" "$porcelain"; keep_worktree "$dir" "$kept/$name.status"; }
  fi
  # One stack hook call per worktree: its project, slot, containers, port and stopped-since.
  facts="" bounded_rc=127
  [[ -z $stack_ready ]] || bounded facts stack_hook stackReady "$dir" 2>/dev/null
  rc=$bounded_rc
  proj=$(fact project "$facts")
  if ((rc == 124)); then
    slot=? stack=unknown web="?" proj="" cut+="$(skipped "stackReady hook ($name)" "$bounded_s")"$'\n'
  # ready= comes with every answer; without one (but no such hook, 127) the hook failed.
  elif ((rc != 127)) && [[ -z $(fact ready "$facts") ]]; then
    slot=? stack=unknown web="? (the stackReady hook failed)"
  elif [[ -n $proj ]]; then
    slot=$(fact slot "$facts"); slot=${slot:-?}
    containers=$(fact containers "$facts"); up=${containers%%/*}; up=${up:-0}
    port=$(fact web_port "$facts")
    stack="$up up"
    if ((up == 0)); then
      secs=$(fact stopped_secs "$facts")
      [[ -n $secs ]] && ((secs >= limit)) &&
        leftovers+="stopped stack: $name ($proj stopped $(fmt_age "$secs") ago): ${prd_cmd} gc"$'\n'
    fi
    web="http://localhost:$port $([[ -n $(server_pids "$port") ]] && echo "(running)" || echo "(stopped: ${prd_cmd} serve $name)")"
  else
    slot=- stack=none web=-
  fi
  [[ -d $dir ]] || continue
  found=1
  if [[ $branch == "$slice_prefix"*/* ]]; then
    slice_dirs+=("$dir")
    # Only what gc would take: a slice stays until its wave has landed.
    if slice_merged "$dir" && git -C "$dir" merge-base --is-ancestor HEAD "$trunk" 2>/dev/null; then
      leftovers+="merged: $name ($branch is merged into $parent): ${prd_cmd} gc"$'\n'
    fi
  fi
  # shellcheck disable=SC2059
  printf "$fmt" "$name" "$slot" "$branch" "+$ahead $parent" "$dirty" "$stack" "$web"
  [[ -z $cut ]] || printf '%s' "$cut"
done
[[ -n $found ]] || echo "(no worktrees: ${prd_cmd} start <topic>)"
echo "PRD worktrees: $(status_prd_count) of $max_prds${max_prds_from:+ ($max_prds_from)}"
show_parked

# The table is read: the sessions and workers may start. In a subshell: a Node already gone is a SIGPIPE.
# Each part prints nothing, heading included, when it has nothing to show.
(echo go >&8) 2>/dev/null || true
exec 8>&-
status_until=$status_whole

# What is left to read here, read while the parts run (RISA-4593) and printed below in its place.
# Each slice's place in its wave, a line each: its folder and state; nothing known of its CI run yet.
slice_states=""
for dir in ${slice_dirs[@]+"${slice_dirs[@]}"}; do
  [[ -d $dir ]] || continue
  state=$(slice_state "$dir") && [[ -n $state ]] || continue
  slice_states+="$dir"$'\t'"$state"$'\n'
done
db="" db_rc=0 db_s=0
if has_hook testDb; then bounded db stack_hook testDb status 2>/dev/null; db_rc=$bounded_rc db_s=$bounded_s; fi
bounded disk disk_line
disk_rc=$bounded_rc disk_s=$bounded_s

wait "$parts_pid" 2>/dev/null || true
parts_pid=""
# part NAME → the text status-extra.ts wrote for it; nothing when there is none.
part() { [[ ! -f $kept/$1 ]] || cat "$kept/$1"; }
for name in holds extra usage notices ci; do
  text=$(part "$name")
  [[ -z $text ]] || printf '\n%s\n' "$text"
done
ci=$(part ci)

# The slices' states read above; one handed off while its topic's CI lines name a run going waits for it.
if ((${#slice_dirs[@]})); then
  echo
  echo "Slices"
  while IFS=$'\t' read -r dir state; do
    # Gone since the table (gc, a landing): its kept facts would still answer (RISA-2540).
    [[ -n $dir && -d $dir ]] || continue
    b=$(wt_branch "$dir") || continue
    t=${b#"$slice_prefix"}; t=${t%%/*}
    [[ $state != "handed off" ]] || ! grep -qE "^  $(re_escape "$prd_prefix$t"): (running|.*\(a run is going\))" <<<"$ci" || state=$(slice_state "$dir" 1) || continue
    echo "  $(basename "$dir"): $state"
  done <<<"$slice_states"
fi

# Sections are separated by a blank line; stale leases only show when there are any.
stale=""
for d in "$leases"/*/; do
  [[ -f $d/name ]] || continue
  holder=$(cat "$d/name")
  [[ -d $loops/$holder ]] || stale+="stale lease: slot $(basename "$d") held by $holder (no worktree; rm -r $d)"$'\n'
done
[[ -z $stale ]] || printf '\n%s' "$stale"
[[ -z $leftovers ]] || printf '\n%s' "$leftovers"

echo
if has_hook testDb; then
  [[ -z $db ]] || printf '%s\n' "$db"
  if ((db_rc == 124)); then skipped "testDb hook" "$db_s"
  elif ((db_rc)); then echo "test database: unknown (the testDb hook failed)"; fi
else
  echo "test database: none (no testDb hook)"
fi

echo
holders=$(part leases)
[[ -z $holders ]] || printf '%s\n' "$holders"

echo
# The load, against the cores and the 1-minute load browser checks treat as busy.
load=$(load_avg) cores=$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo '?')
busy=${RISA_BROWSER_BUSY:-40} l1=${load%% *}
echo "load: $load (1, 5, 15 min) on $cores cores$( ((${l1%%.*} > busy)) && echo " · BUSY: over $busy, browser checks will wait before retrying")"
# The load gate checks and slice starts wait on (queueing/load-gate.ts).
gate=$(part gate)
[[ -z $gate ]] || printf '%s\n' "$gate"
if ((disk_rc == 124)); then skipped "disk" "$disk_s"; else printf '%s\n' "$disk"; fi
