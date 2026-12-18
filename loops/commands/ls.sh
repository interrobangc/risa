#!/usr/bin/env bash
# A warning when the project's pinned risa differs from the release running
# (landing/pin.ts), then every worktree in .loops: name, slot, branch, commits ahead of the branch
# it merges into, dirty state, its containers and its dev server link, and the
# held PRDs (a hold's date and reason beside it). Then the
# machine's load averages, any stale slot lease, the shared test Postgres,
# leftovers for `gc` (merged slice worktrees and stacks stopped for over
# a day), and who holds the machine-wide leases (browser checks and prd
# check: lease.sh holders), and after the worktree table the dispatcher (running,
# paused and why, or stopped; its last log entry), the recorded sessions (managed
# or by hand), the open asks, the workers (status-extra.ts: every lease, prd
# command and slice agent with its age, usual time and state), the usage limits (usage.mjs) and the live notices. (status, and status-watch)
# With --short, only the counts, the holds, the dispatcher's line and what's stuck (below);
# with --json, the live sessions and workers as one JSON object.
# Its own slow steps (each worktree's git status and stackReady hook, the testDb hook,
# lease.sh holders, the load gate and df) are bounded as status-extra.ts's parts are:
# one still running at RISA_STATUS_BOUND seconds (15 by default) is killed and prints
# `status: <part> skipped after <n>s` in its place (RISA-1129).
set -euo pipefail
# shellcheck source=stack-lib.sh
source "$(dirname "$0")/stack-lib.sh"

status_bound=${RISA_STATUS_BOUND:-15}
[[ $status_bound =~ ^[1-9][0-9]*$ ]] || status_bound=15
# bounded VAR CMD… → runs CMD (a function too) as a job of its own process group,
# stdin closed, its stdout into VAR (trailing newlines dropped, as $(…) does; its stderr
# dropped, so a worktree gone mid-read prints no fatal:, RISA-2540) and its
# exit code into bounded_rc; still running at status_bound seconds, the job is killed
# with its group (a hung git, df or hook under it goes too) and bounded_rc is 124.
# Not in $(…): job control is off in a subshell. macOS has no timeout command.
bounded() {
  local _var=$1 _out _pid _dog _rc=0 _m=$-
  shift
  _out=$(mktemp "${TMPDIR:-/tmp}/risa-status.XXXXXX")
  set -m
  "$@" >"$_out" 2>/dev/null </dev/null &
  _pid=$!
  { sleep "$status_bound"; : >"$_out.cut"; kill -KILL -- "-$_pid"; } >/dev/null 2>&1 &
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
# skipped PART → the line a step cut off at its bound prints in its place.
skipped() { echo "status: $1 skipped after ${status_bound}s"; }

# held_prds [--short] → the held PRDs (list's rows), one line each with its hold's date
# and reason when it has one (registry.ts's heldText). With --short (RISA-1956), holds
# whose reason is the same once its leading "<who>, YYYY-MM-DD: " or "follows <topic>: "
# (either with a bracket before the colon) is dropped print as one line, `<reason>, <n>: <topic>, <topic>…`; any other keeps its
# line, cut to about 100 characters.
held_prds() {
  cd "$main" && backlog_run prd list --json 2>/dev/null |
    RISA_REGISTRY="$loops_lib_dir/../backlog/registry.ts" RISA_HOLDS_SHORT=${1:-} node --input-type=module -e '
    const { heldText } = await import(process.env.RISA_REGISTRY);
    let text = ""; for await (const c of process.stdin) text += c;
    const held = JSON.parse(text).filter((r) => r.flags.includes("hold") && r.state !== "done");
    const line = (r) => `${r.topic}: on hold${r.held ? ` since ${heldText(r)}` : ""}`;
    if (!process.env.RISA_HOLDS_SHORT) {
      for (const r of held) console.log(`  ${line(r)}`);
      process.exit(0);
    }
    const meta = /^(?:[^,:]+, \d{4}-\d{2}-\d{2}|follows \S+)(?: \([^)]*\))?:\s+(?=\S)/;
    const reasonOf = (r) => (r.held?.why ?? "").replace(meta, "");
    const groups = new Map();
    for (const r of held) {
      const key = reasonOf(r) || `\0${r.topic}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const cut = (s) => (s.length > 100 ? `${s.slice(0, 99).trimEnd()}…` : s);
    for (const [reason, rows] of groups)
      console.log(`  ${rows.length > 1 ? `${reason}, ${rows.length}: ${rows.map((r) => r.topic).join(", ")}` : cut(line(rows[0]))}`);
  ' 2>/dev/null
}

# --json (RISA-2904): one JSON object, the live sessions (kind, topic, slice, context)
# and the workers (status-extra.ts --json). Nothing else.
if [[ ${1:-} == --json ]]; then
  RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions} RISA_ASKS_DIR=${RISA_ASKS_DIR:-$loops/.asks} \
    exec node "$(dirname "$0")/status-extra.ts" --json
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
  echo "$n"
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
    node "$(dirname "$0")/status-extra.ts" --short "$counts" 2>/dev/null) || short=""
  [[ -n $short ]] || short="$counts · sessions live: ?"
  printf '%s\n' "${short%%$'\n'*}"
  holds=$(held_prds --short) || holds=""
  [[ -z $holds ]] || printf 'Holds\n%s\n' "$holds"
  [[ $short != *$'\n'* ]] || printf '%s\n' "${short#*$'\n'}"
  exit 0
fi

# The project's pinned risa against the release running (landing/pin.ts): one warning line
# when they differ, nothing otherwise (no pin, or a run from a checkout).
pin=$(node "$(dirname "$0")/../landing/pin.ts" --root "$loops_lib_dir/.." 2>/dev/null || true)
[[ -z $pin ]] || printf '%s\n\n' "$pin"

fmt='%-22s %-4s %-28s %-22s %-6s %-10s %s\n'
# shellcheck disable=SC2059
printf "$fmt" NAME SLOT BRANCH "AHEAD OF" STATE CONTAINERS "DEV SERVER"
found="" leftovers="" branches=() slice_dirs=()
limit=$(gc_stopped_after)
for dir in "$loops"/*/; do
  [[ -d $dir ]] || continue
  dir=${dir%/}; name=$(basename "$dir")
  # A worktree removed while this reads (gc, a landing) gets no row, and git's fatal: stays off the terminal (RISA-2540).
  branch=$(wt_branch "$dir") || continue
  [[ -d $dir ]] || continue
  parent=$(parent_of "$branch")
  ahead=$(git -C "$dir" rev-list --count "$parent..HEAD" 2>/dev/null || echo '?')
  cut=""
  bounded porcelain git -C "$dir" status --porcelain
  if ((bounded_rc == 124)); then
    dirty=? cut+="$(skipped "git status ($name)")"$'\n'
  else
    dirty=$([[ -n $porcelain ]] && echo dirty || echo clean)
    # Kept for the Slices section's slice_state.
    ((bounded_rc)) || wt_dirty_put "$dir" "$porcelain"
  fi
  # One stack hook call per worktree: its project, slot, containers, port and stopped-since.
  bounded facts stack_hook stackReady "$dir" 2>/dev/null
  rc=$bounded_rc
  proj=$(fact project "$facts")
  if ((rc == 124)); then
    slot=? stack=unknown web="?" proj="" cut+="$(skipped "stackReady hook ($name)")"$'\n'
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
  [[ -z $branch ]] || branches+=("$branch")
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

# The held PRDs: nothing, heading included, when none is held.
holds=$(held_prds) || holds=""
[[ -z $holds ]] || printf '\nHolds\n%s\n' "$holds"

# The dispatcher, recorded sessions and open asks (status-extra.ts): sessions and asks print nothing,
# heading included, when there are none.
extra=$(RISA_SESSIONS_DIR=${RISA_SESSIONS_DIR:-$loops/.sessions} RISA_ASKS_DIR=${RISA_ASKS_DIR:-$loops/.asks} node "$(dirname "$0")/status-extra.ts" 2>/dev/null || true)
[[ -z $extra ]] || printf '\n%s\n' "${extra%$'\n'}"
# The usage limits (usage.mjs status): one line, unknown when no session has read them lately.
usage=$(RISA_USAGE_DIR=${RISA_USAGE_DIR:-$loops/.usage} node "$(dirname "$0")/../cost/usage.mjs" status 2>/dev/null || true)
[[ -z $usage ]] || printf '\n%s\n' "$usage"
# The live notices' count (asks/notice.ts status): nothing when there are none.
notices=$(RISA_NOTICES_DIR=${RISA_NOTICES_DIR:-$loops/.notices} node "$(dirname "$0")/../asks/notice.ts" status 2>/dev/null || true)
[[ -z $notices ]] || printf '\n%s\n' "${notices%$'\n'}"

# Each live branch's latest whole-tier CI verdict (ci.mjs status; cached, and short when GitHub is away).
# Never under Vitest: a test's fixture must not reach the real gh.
ci=""
if ((${#branches[@]})) && [[ -z ${VITEST:-} ]]; then
  ci=$(node "$(dirname "$0")/../../ci/ci.mjs" status "${branches[@]}" 2>/dev/null || true)
  [[ -z $ci ]] || printf '\n%s\n' "${ci%$'\n'}"
fi

# Each slice's place in its wave; "waiting" reads the CI lines above, so it costs no extra call.
if ((${#slice_dirs[@]})); then
  echo
  echo "Slices"
  for dir in "${slice_dirs[@]}"; do
    # Gone since the table (gc, a landing): its kept facts would still answer (RISA-2540).
    [[ -d $dir ]] || continue
    b=$(wt_branch "$dir") || continue
    t=${b#"$slice_prefix"}; t=${t%%/*}
    going=0
    grep -qE "^  $(re_escape "$prd_prefix$t"): (running|.*\(a run is going\))" <<<"$ci" && going=1
    state=$(slice_state "$dir" "$going") && [[ -n $state ]] || continue
    echo "  $(basename "$dir"): $state"
  done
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
  bounded db stack_hook testDb status 2>/dev/null
  [[ -z $db ]] || printf '%s\n' "$db"
  if ((bounded_rc == 124)); then skipped "testDb hook"
  elif ((bounded_rc)); then echo "test database: unknown (the testDb hook failed)"; fi
else
  echo "test database: none (no testDb hook)"
fi

echo
bounded holders "$(dirname "$0")/../lease.sh" holders
[[ -z $holders ]] || printf '%s\n' "$holders"
((bounded_rc != 124)) || skipped "lease holders"

echo
# The load, against the cores and the 1-minute load browser checks treat as busy.
load=$(load_avg) cores=$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo '?')
busy=${RISA_BROWSER_BUSY:-40} l1=${load%% *}
echo "load: $load (1, 5, 15 min) on $cores cores$( ((${l1%%.*} > busy)) && echo " · BUSY: over $busy, browser checks will wait before retrying")"
# The load gate checks and slice starts wait on (dispatch/load-gate.ts).
bounded gate node "$(dirname "$0")/../dispatch/load-gate.ts" --say 2>/dev/null
[[ -z $gate ]] || printf '%s\n' "$gate"
((bounded_rc != 124)) || skipped "load gate"
bounded disk disk_line
if ((bounded_rc == 124)); then skipped "disk"; else printf '%s\n' "$disk"; fi
