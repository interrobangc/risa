#!/usr/bin/env bash
# check-run.sh MODE WHY -- COMMAND…: run COMMAND in the current directory and
# append one tab-separated line to the check log, pass or fail, then exit with
# COMMAND's status. prd.sh check runs it inside the check lease, so the seconds
# leave out the wait for a lease. COMMAND (check-hook.sh) waits while the machine
# is busy (the load gate: testing/check-gate.sh's check_gate, load_gate_wait, at most
# RISA_LOAD_WAIT, 600 s, less once the load isn't falling (RISA_LOAD_TREND), then
# it goes ahead and says so) after its static step and before its tests
# (RISA-3445), so a static failure ends the check without a wait: this script
# hands it the gate's lane in RISA_CHECK_GATE (full for a full check, else light)
# and the test-file list in RISA_CHECK_GATE_LIST, and the gate's beats in the
# state's `load-wait` (the seconds waited) count as output, never against the
# budget or the silence limit, nor in the seconds logged; the log records them as
# the load waited, and a line after the command says so. A check whose lease take
# queued (RISA_LEASE_QUEUED=1, lease.sh run) waits only over the load's ceiling (lane
# ceiling; RISA-6117): it took a slot another check freed, adding no load, and a gate
# waited inside the lease holds the slot idle (RISA-2611). A check whose gate reads under the limit as it starts doesn't
# wait at all (RISA_CHECK_GATE_START, check_gate; RISA-2714).
#
# The budget and the silence limit (check-budget.ts): the budget from the
# usual time of passing checks like this one, scaled for load, between 10
# minutes and the hard limit (RISA_CHECK_LIMIT, else 1200 s for a slice or
# quick check and 2400 for a full one); the silence limit, RISA_CHECK_SILENCE
# (480 s) scaled the same way, on the command's output. Past its budget a check that
# still prints goes on, to the hard limit at most, and says so once (RISA-6307: tests still
# reporting on a busy machine were stopped at 614 s of a check that had taken 1016 s there,
# and their results lost): the budget stops one that has printed nothing for the silence
# limit, its processor time no longer counting as output. Past either, COMMAND and
# everything under it get TERM, then KILL after RISA_CHECK_KILL_GRACE (10 s);
# the check prints the step and its last 30 lines, keeps its whole output in the
# worktree's .loops/.check-last.log (any mode, as every check does), and exits 124. A gap of over
# RISA_CHECK_SLEEP_GAP (30 s) between two readings of the clock is the
# machine asleep: it counts against neither limit, nor in the seconds logged.
# Time a step spends queued for a lease (lease.sh's take, e.g. commands/browser.sh's
# browser lease) isn't silence: the take rewrites $RISA_CHECK_STATE/lease-wait
# at each poll, and a change there counts as output (RISA-1209). Nor does it
# count against the budget or in the seconds logged (RISA-3066): each beat,
# "<pid> <kind> <seconds waited>", says how long that take has waited, and the
# check leaves out the sum over its takes, at most twice the hard limit; it prints
# the wait on its own line after the command. The take's own wait limit
# (--wait, else RISA_<KIND>_WAIT, 1200 s; a browser take inside a check, 3600 s:
# RISA-1710) bounds it: past it the take gives up
# naming the holders, and a take that stops beating stops pausing the budget.
# Nor is a command at work silent, though it prints nothing (RISA-4471): Prettier over the
# whole repo at load 17-24 said nothing for 542 s and was stopped as a hang. While the
# output is quiet, the processor time of COMMAND's live processes is read every eighth of
# the silence limit (1 to 60 s): a tenth of a core or more since the last reading counts as
# output. A hung one uses next to none and is stopped as before; one spinning, at its budget.
# RISA_CLOCK_FILE (tests): epoch seconds to read instead of the clock;
# RISA_CHECK_BUDGET_LOAD (tests): the load the limits scale for;
# RISA_CHECK_POLL (tests): the seconds between two readings of the command's
# output and the clock, and between two looks at the tees after it (25 of them),
# 0.2.
# RISA_CHECK_STEPS: the steps COMMAND will run, comma-separated (commands/arms-checkout.ts
# sets it from check-hook.sh --steps); the budget learns only from runs of those
# steps. Unset or empty: from runs of any steps.
# RISA_CHECK_FILES: the count of test files COMMAND will run (commands/arms-checkout.ts
# sets it from check-hook.sh --files; RISA-1462): the budget grows to twice that
# many at the past runs' seconds a test file, and the log's test files run take
# it when the command reports none. Unset, empty or not a count: no --files.
# RISA_CHECK_FILES_LIST: a file of those test files' paths, one per line
# (commands/arms-checkout.ts sets it and has check-hook.sh --files write it; RISA-2688;
# unset when its temp folder can't be made): printed after the budget's line,
# indented, the first RISA_CHECK_FILES_SHOWN (40) and "… and <n> more", so a
# passing check says which tests it ran. Unset, missing or no count: none.
# Its sibling `<list>.hook` (check-hook.sh --files writes it when the project's
# hook picks its own tests; RISA-2799): "(the hook picks its own tests)" in the
# list's place, and the log's test files run only the command's own report.
# If check-budget.ts fails, the hard limit and the default silence apply.
# A hook that picks its own tests reports their count as it starts them (the counts
# file, "<run> <all>"): a count above RISA_CHECK_FILES's raises the budget and the
# silence limit to check-budget.ts's for it, never lowers them, and says so on a
# line of its own; the breach message names the new count. An unreadable counts
# file or a failed check-budget.ts changes nothing (RISA-3671).
#
# Fields: start (UTC), worktree, branch, mode, reason, seconds, 5-minute load
# at start, load at end, exit code, test files run, test files in all (those
# two stay empty until a quick check reports them: the command writes
# "<run> <all>" to the file named by RISA_CHECK_COUNTS, which check-run.sh
# sets; failing that, the files run are RISA_CHECK_FILES's count;
# RISA_CHECK_FILES_RUN and RISA_CHECK_FILES_ALL override both), the
# seconds waited for the load, the step that failed (or was running at the
# limit), the failed test files and the flaky ones (comma-separated), and the
# limit that stopped it (budget or silence; none for a check that ended), the
# time gate's verdict and the step times (`<step>:<seconds>`, comma-separated,
# in the order they ran; a step run twice is summed), and the failed test files
# that only timed out (comma-separated; RISA-3217), and `trend` when the
# load gate started the check because the load wasn't falling (else empty;
# RISA-3676), the loads at the load gate's wait's end and its rising polls (three
# fields, RISA-3935), and the static step's scripts' times (`<script>:<seconds>`,
# comma-separated, in order; on a pass, a failure or a stop: RISA-4504), whose
# slowest three a pass prints. The timed-out files are the command's own list (the
# tooling step's), else read from the Vitest output of the step that failed
# (checks/timed-out.ts), which then names the failed files too. The command reports
# the step, the failed and flaky files and the step times in the directory named by
# RISA_CHECK_STATE: `step`, `failed`, `flaky`, `timed-out`, `times` (`<seconds> <step>`
# lines), `slowest` (`<seconds> <file>` lines, its test steps' slowest files), and
# `static-times` (`<seconds> <script>` lines, checks/static-all.ts).
#
# The time gate (time-gate.ts, the gates' data in the tier data): a quick or
# slice check that passed (the local measure's modes) is judged on its seconds,
# its load at the start (the end's is only named) and the machine's core count: ok, warn or unjudged (a busy start), with
# its lines printed after the check's output, naming the steps and the slowest
# files. A breach (past the aim or the cutoff) only warns: the check's exit comes
# from its steps alone (RISA-2910). A full check, a failed or stopped one, or a
# gate that can't read its data logs no verdict.
#
# A failed check whose tests timed out says when the machine's browser timers are slow
# (checks/browser-timers.ts; RISA-6296).
#
# Every check that ended (not 124, which keeps its own as above), in any mode,
# pass or fail, copies its whole output to the worktree's .loops/.check-last.log,
# so the file is always the last run's; a pass then prints "Its whole output:
# <log>", and a copy that fails says so on stderr, never changing the exit.
# The quiet slice check (slice-waits): in mode slice the command's output goes to
# its output file only, not the console. One that fails prints the digest
# (checks/check-digest.ts: the failing step and files from the state, the
# config's commands.testFile and commands.format), its last line the log's path.
# A pass prints only the budget's line, the time gate's lines, the static step's
# slowest scripts and the log's path.
# Quick and full checks print the command's output as it runs.
# Then its signals (commands/check-signals.ts: a limit, a slow run, a flake) report
# themselves (signal.ts), its own line found by its start and checkout even when
# another check's line follows it; they never change the exit.
# A failed `slice hand-off` check then runs build/check-failures.ts after-check: at a
# Sonnet slice's second real failure its last line says to hand off with `rerun on opus`,
# or, when a failure that only timed out passes alone, to hand off as usual (RISA-3217);
# at the second it writes the slice's rerun-due file, which refuses a third check before
# its lease (commands/arms-checkout.ts leaseRun, RISA-3285, RISA-3718).
# A failed slice check whose step is `static` and whose output's only section is
# Prettier's list (checks/check-digest.ts --format-only) logs step `format`: no real
# failure for the rerun count (RISA-3204).
# RISA_CHECK_HEAD: the commit the check named as it started (commands/arms-checkout.ts
# sets it; unset here, so no check COMMAND runs inherits it). A tree that moved while
# COMMAND ran (HEAD another commit, or `git status` listing anything) checked no commit:
# its line logs `moved` in the limit field, with no step, failed, flaky or timed-out files
# and no verdict, and it gets no digest and no after-check, so it never counts as a
# failure; risa check then refuses it (RISA-4452, RISA-4490).
# Env: RISA_CHECK_LOG (default: .loops/.check-times.log in the main checkout).
set -uo pipefail
here=$(dirname "${BASH_SOURCE[0]}")
# shellcheck source=shared/lib.sh
source "$here/shared/lib.sh"
# shellcheck source=testing/check-gate.sh
source "$here/testing/check-gate.sh"

mode=${1:?mode}; why=${2:-}; shift 2
[[ ${1:-} == -- ]] && shift
log=${RISA_CHECK_LOG:-$loops/.check-times.log}
named=${RISA_CHECK_HEAD:-}
unset RISA_CHECK_HEAD
if [[ $mode == full ]]; then hard=2400; else hard=1200; fi
[[ ${RISA_CHECK_LIMIT:-} =~ ^[0-9]+$ ]] && ((RISA_CHECK_LIMIT > 0)) && hard=$RISA_CHECK_LIMIT
sleep_gap=${RISA_CHECK_SLEEP_GAP:-30}
[[ $sleep_gap =~ ^[0-9]+$ ]] || sleep_gap=30
poll=${RISA_CHECK_POLL:-0.2}
[[ $poll =~ ^[0-9]*\.?[0-9]+$ ]] || poll=0.2

# now → epoch seconds: the clock, or RISA_CLOCK_FILE's (tests).
now() {
  local t=""
  [[ -z ${RISA_CLOCK_FILE:-} ]] || t=$(cat "$RISA_CLOCK_FILE" 2>/dev/null)
  [[ $t =~ ^[0-9]+$ ]] || t=$(date +%s)
  echo "$t"
}

# One number whatever load_avg prints: drop the commas uptime puts after each
# value and any blank line (a failed sysctl under pipefail), keep the 5-minute field.
load5() { load_avg | tr -d ',' | awk 'NF >= 2 && $2 ~ /^[0-9.]+$/ { print $2; found = 1; exit } END { if (!found) print 0 }'; }

# tree PID → PID and everything under it. Taken before the TERM: a child whose
# parent has died can't be found from the parent any more.
tree() { local c; echo "$1"; for c in $(pgrep -P "$1" 2>/dev/null); do tree "$c"; done; }
stop_tree() {
  local pids p left i grace=${RISA_CHECK_KILL_GRACE:-10}
  pids=$(tree "$1")
  # shellcheck disable=SC2086
  kill -TERM $pids 2>/dev/null
  for ((i = 0; i < grace * 5; i++)); do
    left=""
    for p in $pids; do kill -0 "$p" 2>/dev/null && left+=" $p"; done
    [[ -n $left ]] || return 0
    sleep 0.2
  done
  # shellcheck disable=SC2086
  kill -KILL $pids 2>/dev/null
  return 0
}

# cpu_times PID → `<pid> <processor seconds>` for PID and everything under it, from one ps
# (its time: [[dd-]hh:]mm:ss[.cc]).
cpu_times() {
  LC_ALL=C ps -A -o pid= -o ppid= -o time= 2>/dev/null | awk -v root="$1" '
    { up[$1] = $2; n = split($3, p, /[-:]/); s = p[n] + 60 * p[n - 1]
      if (n > 2) s += 3600 * p[n - 2]
      if (n > 3) s += 86400 * p[n - 3]
      cpu[$1] = s }
    END { for (pid in cpu) { a = pid; for (i = 0; i < 64 && a != root && a in up; i++) a = up[a]
        if (a == root) print pid, cpu[pid] } }'
}
# worked BEFORE AFTER SECONDS: whether cpu_times' two readings, SECONDS apart, differ by a
# tenth of a core or more; a process new since BEFORE counts whole.
worked() {
  awk -v secs="$3" 'FILENAME == ARGV[1] { was[$1] = $2; next }
    $2 > was[$1] { sum += $2 - was[$1] }
    END { exit !(sum > 0 && sum >= secs / 10) }' "$1" "$2"
}

# Quick and slice checks are short: they wait only above the light limit (load-gate.ts's
# LIGHT_BUSY_PER_CORE times the cores; RISA-3331).
# A check whose test files' ci/test-times.json seconds are small doesn't wait
# at all (check-gate.ts, RISA_LOAD_CHECK_LIST; RISA-2714), nor, with no table, one
# expected to be short (RISA_LOAD_CHECK_EXPECT under lease.sh's RISA_LOAD_CHECK_SHORT; RISA-3322).
# The gate itself waits in COMMAND, after its static step (RISA-3445; check_gate).
unset RISA_CHECK_GATE RISA_CHECK_GATE_LIST
if [[ ${RISA_LEASE_QUEUED:-} == 1 ]]; then
  echo "The check queued for its lease and took a slot another check freed: no load gate wait under the load's ceiling (RISA-2611)."
  export RISA_CHECK_GATE=ceiling
elif [[ $mode == full ]]; then export RISA_CHECK_GATE=full; else export RISA_CHECK_GATE=light; fi
if [[ -n ${RISA_CHECK_GATE:-} && -n ${RISA_CHECK_FILES_LIST:-} && -f $RISA_CHECK_FILES_LIST ]]; then
  export RISA_CHECK_GATE_LIST=$RISA_CHECK_FILES_LIST
fi
unset RISA_LEASE_QUEUED RISA_CHECK_GATE_START
# The gate as the check starts: under the limit here, the gate after the static step
# doesn't wait, whatever the load climbed to meanwhile (testing/check-gate.sh's check_gate, RISA-2714).
[[ -z ${RISA_CHECK_GATE:-} ]] || export RISA_CHECK_GATE_START="$(check_gate_start)"
load_waited=0 load_gated="" end5="" end1="" end_rising="" load_on=""
start=$(date -u +%Y-%m-%dT%H:%M:%SZ); l0=$(load5)
branch=$(git branch --show-current 2>/dev/null)
budget=$hard silence=${RISA_CHECK_SILENCE:-480}
to_run=${RISA_CHECK_FILES:-}
[[ $to_run =~ ^[0-9]+$ ]] || to_run=""
budget_base=(--mode "$mode" --branch "$branch" --log "$log" --load "${RISA_CHECK_BUDGET_LOAD:-$l0}" --steps "${RISA_CHECK_STEPS:-}")
budget_args=("${budget_base[@]}")
[[ -z $to_run ]] || budget_args+=(--files "$to_run")
basis=""
{ read -r b s; read -r said; read -r basis; } < <(node "$here/check-budget.ts" "${budget_args[@]}" 2>/dev/null) || true
if [[ ${b:-} =~ ^[0-9]+$ && ${s:-} =~ ^[0-9]+$ ]] && ((b > 0 && s > 0)); then
  budget=$b silence=$s
  echo "$said"
else
  [[ $silence =~ ^[0-9]+$ ]] && ((silence > 0)) || silence=480
  basis="budget $budget s from the hard limit${to_run:+; $to_run files to run}"
  echo "Check budget ${budget}s (the hard limit; its usual time couldn't be read); silence limit ${silence}s."
fi
hook_picks=0
[[ -z ${RISA_CHECK_FILES_LIST:-} || ! -f $RISA_CHECK_FILES_LIST.hook ]] || hook_picks=1
if ((hook_picks)); then
  echo "  (the hook picks its own tests)"
elif [[ -n $to_run && -n ${RISA_CHECK_FILES_LIST:-} && -f $RISA_CHECK_FILES_LIST ]]; then
  shown=${RISA_CHECK_FILES_SHOWN:-40}
  [[ $shown =~ ^[0-9]+$ ]] || shown=40
  awk -v cap="$shown" 'NF { n++; if (n <= cap) print "  " $0 } END { if (n > cap) printf "  … and %d more\n", n - cap }' "$RISA_CHECK_FILES_LIST"
fi
counts=$(mktemp "${TMPDIR:-/tmp}/risa-check-counts.XXXXXX"); export RISA_CHECK_COUNTS=$counts
state=$(mktemp -d "${TMPDIR:-/tmp}/risa-check-state.XXXXXX"); export RISA_CHECK_STATE=$state
# The output goes on to stdout and stderr as before (a slice check: nowhere),
# and into $state/out for the silence limit, the last lines and the digest.
# Colours stay on for a terminal, though the command now writes to a pipe.
out=$state/out; : > "$out"
[[ -t 1 && $mode != slice ]] && export FORCE_COLOR=${FORCE_COLOR:-1}
mkfifo "$state/o" "$state/e"
if [[ $mode == slice ]]; then
  tee -a "$out" < "$state/o" > /dev/null & tee_o=$!
  tee -a "$out" < "$state/e" > /dev/null & tee_e=$!
else
  tee -a "$out" < "$state/o" & tee_o=$!
  tee -a "$out" < "$state/e" >&2 & tee_e=$!
fi
t0=$(now)
"$@" > "$state/o" 2> "$state/e" &
child=$!
# The tees end when the last writer closes; one the command left behind holding
# its output mustn't hold the check, so they get 25 polls (5 s), then go.
tees_done() {
  local i
  for ((i = 0; i < 25; i++)); do
    kill -0 "$tee_o" 2>/dev/null || kill -0 "$tee_e" 2>/dev/null || break
    sleep "$poll"
  done
  kill "$tee_o" "$tee_e" 2>/dev/null
  wait "$tee_o" "$tee_e" 2>/dev/null
  return 0
}
cleanup() { rm -rf "$state" "$counts"; }
trap 'stop_tree "$child"; tees_done; cleanup; exit 143' TERM
trap 'stop_tree "$child"; tees_done; cleanup; exit 130' INT
# heard: the last output, or sign of work; printed: the last output (or wait's beat) alone.
breach="" used=0 slept=0 last=$t0 heard=$t0 printed=$t0 past="" size=0 beat="" lw="" st="" now_step="" step_at=0
# The lease waits: the takes closed (seconds), each take still beating ("pid
# kind seconds", the highest seen), the kinds waited for, and the seconds the
# budget leaves out. Takes queued at once beat in turns (RISA-3122).
# The load gate's wait (check_gate's beats): its seconds so far, and the last beat.
w_done=0 w_live="" w_kinds="" paused=0 lease_paused=0 lw_load=""
load_beat() {
  [[ $1 =~ ^[0-9]+$ ]] || return 0
  load_waited=$1
  ((load_waited <= 2 * hard)) || load_waited=$((2 * hard))
}
lease_beat() {
  local p k s lp lk ls rest="" sum=0
  read -r p k s <<< "$1"
  [[ $s =~ ^[0-9]+$ && -n $k ]] || return 0
  while read -r lp lk ls; do
    [[ -n $ls ]] || continue
    # Fewer seconds than before: a new take by the same pid and kind.
    if [[ "$lp $lk" == "$p $k" ]]; then ((s >= ls)) || w_done=$((w_done + ls)); continue; fi
    rest+="$lp $lk $ls"$'\n' sum=$((sum + ls))
  done <<< "$w_live"
  w_live="$rest$p $k $s"$'\n'
  [[ " $w_kinds " == *" $k "* ]] || w_kinds+="${w_kinds:+ }$k"
  lease_paused=$((w_done + sum + s))
  ((lease_paused <= 2 * hard)) || lease_paused=$((2 * hard))
}
# The hook's own count of the files it runs (RISA-3671): a count above the preview's
# raises the budget and the silence limit, never lowers them.
counted=""
raise_budget() {
  local c rb rs rbasis
  c=""; read -r c _ < "$counts" 2> /dev/null || [[ -n $c ]] || return 0
  [[ $c =~ ^[0-9]+$ && $c != "$counted" ]] || return 0
  counted=$c
  ((c > ${to_run:-0})) || return 0
  { read -r rb rs; read -r _; read -r rbasis; } < <(node "$here/check-budget.ts" "${budget_base[@]}" --files "$c" 2>/dev/null) || return 0
  [[ ${rb:-} =~ ^[0-9]+$ && ${rs:-} =~ ^[0-9]+$ ]] || return 0
  ((rs <= silence)) || silence=$rs
  if ((rb > budget)); then
    budget=$rb basis=$rbasis
    echo "Check budget raised to ${budget}s: the hook reports $c test files to run"
  fi
}
# at_work: the quiet command's processor time, read every `look` seconds; returns 0, and
# counts as output, when it was at work since the reading kept in `cpu`. With none kept
# since the last output it only takes one. `looked`: the last reading's time.
cpu_at="" cpu_heard="" looked=0
at_work() {
  if [[ -z $cpu_at || $cpu_heard != "$heard" ]]; then
    cpu_times "$child" > "$state/cpu"
    cpu_at=$t cpu_heard=$heard looked=$t
    return 1
  fi
  looked=$t
  cpu_times "$child" > "$state/cpu-now"
  worked "$state/cpu" "$state/cpu-now" $((t - cpu_at)) || return 1
  mv "$state/cpu-now" "$state/cpu"
  heard=$t cpu_at=$t cpu_heard=$t
}
while kill -0 "$child" 2>/dev/null; do
  t=$(now)
  raise_budget
  # A long gap between two readings: the machine slept (or the clock jumped).
  if ((t - last > sleep_gap)); then slept=$((slept + t - last)); heard=$t printed=$t; fi
  last=$t
  sz=$(wc -c < "$out" 2>/dev/null || echo 0); sz=${sz//[^0-9]/}
  if ((${sz:-0} != size)); then size=${sz:-0}; heard=$t printed=$t; fi
  # Where the running step's output starts: the first step owns all before it.
  st=""; [[ ! -f $state/step ]] || read -r st < "$state/step" 2>/dev/null
  if [[ -n $st && $st != "$now_step" ]]; then [[ -z $now_step ]] || step_at=$size; now_step=$st; fi
  lw=""; [[ ! -f $state/lease-wait ]] || read -r lw < "$state/lease-wait" 2>/dev/null
  if [[ -n $lw && $lw != "$beat" ]]; then beat=$lw; heard=$t printed=$t; lease_beat "$lw"; fi
  lw=""; [[ ! -f $state/load-wait ]] || read -r lw < "$state/load-wait" 2>/dev/null
  if [[ -n $lw && $lw != "$lw_load" ]]; then lw_load=$lw; heard=$t printed=$t; load_beat "$lw"; fi
  paused=$((lease_paused + load_waited))
  used=$((t - t0 - slept - paused))
  if ((used >= hard || (used >= budget && t - printed > silence))); then breach=budget; break; fi
  if ((used >= budget)) && [[ -z $past ]]; then
    past=1
    echo "Past its budget of ${budget}s, but it printed something in the last ${silence}s: the check goes on while it does, to the hard limit of ${hard}s at most."
  fi
  look=$((silence / 8)); ((look <= 60)) || look=60; ((look >= 1)) || look=1
  if ((t - heard >= look && (t - looked >= look || t - heard > silence))); then
    # Over the limit with no reading since the last output: one is taken, judged at the next look.
    unread=0; [[ -n $cpu_at && $cpu_heard == "$heard" ]] || unread=1
    if ! at_work && ((!unread && t - heard > silence)); then breach=silence; break; fi  # whole seconds: over, not at
  fi
  sleep "$poll"
done
stopped_at=$last
[[ -z $breach ]] || stop_tree "$child"
wait "$child" 2>/dev/null
code=$?
tees_done
trap - TERM INT
# The tree moved while it ran: no commit was checked (RISA-4490).
moved=""
if [[ -n $named ]]; then
  [[ $(git rev-parse HEAD 2> /dev/null) == "$named" ]] || moved=moved
  tree_st=$(git status --porcelain 2> /dev/null) || moved=moved
  [[ -z $tree_st ]] || moved=moved
fi
# A last beat the loop missed (the take ended between two readings).
lw=""; [[ ! -f $state/lease-wait ]] || read -r lw < "$state/lease-wait" 2>/dev/null
[[ -z $lw || $lw == "$beat" ]] || lease_beat "$lw"
lw=""; [[ ! -f $state/load-wait ]] || read -r lw < "$state/load-wait" 2>/dev/null
[[ -z $lw || $lw == "$lw_load" ]] || load_beat "$lw"
paused=$((lease_paused + load_waited))
# Why the command's gate started (check_gate's `load-gated`: trend, RISA-3314).
[[ ! -f $state/load-gated ]] || read -r load_gated < "$state/load-gated" 2>/dev/null
# The loads at its wait's end and the rising polls it counted (check_gate's `load-end`, RISA-3935).
[[ ! -f $state/load-end ]] || read -r end5 end1 end_rising < "$state/load-end" 2>/dev/null
# What it waited on (check_gate's `load-on`), named in its line below.
[[ ! -f $state/load-on ]] || read -r load_on < "$state/load-on" 2>/dev/null
((lease_paused == 0)) || echo "Waited $(fmt_secs "$lease_paused") for a ${w_kinds// /, } lease; the budget and the silence limit left it out."
((load_waited == 0)) || echo "Waited $(fmt_secs "$load_waited") for the load before the tests${load_on:+ (${load_on} as the wait began${l0:+; $l0 as the check started})}; the budget, the silence limit and the seconds logged left it out."
step=$(cat "$state/step" 2>/dev/null || true)
# A slice check's output isn't shown, so the lines COMMAND wants seen are in `notes`.
[[ $mode != slice || ! -f $state/notes ]] || cat "$state/notes"
top=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
last_log=$top/.loops/.check-last.log
if [[ -n $breach ]]; then
  code=124
  {
    if [[ $breach == budget ]]; then
      if ((used >= hard && budget < hard)); then
        echo "The check passed the hard limit of ${hard}s (RISA_CHECK_LIMIT) in the ${step:-first} step and was stopped, past its budget too${basis:+ ($basis)}."
      else
        echo "The check passed its budget of ${budget}s in the ${step:-first} step and was stopped (${basis:+$basis; }the hard limit, RISA_CHECK_LIMIT, is ${hard}s)."
      fi
      # The files done: the last progress line of Vitest's (loops/test-support/test-progress.mjs) in
      # the step's own output, never an earlier step's (RISA-2396).
      done_line=$(tail -c +$((step_at + 1)) "$out" 2>/dev/null | grep -Eo 'Vitest: [0-9]+ of [0-9]+ test files done' | tail -n 1)
      [[ -z $done_line ]] || echo "${done_line#Vitest: } when it was stopped."
    else
      echo "The check printed nothing for ${silence}s in the ${step:-first} step and was stopped (RISA_CHECK_SILENCE): its processes used under a tenth of a core."
    fi
    # Where its time went, by step and the static step's slowest scripts (RISA-4217): a stop
    # "in the unit step" whose static step took 516 of its 600 s said nothing of it.
    node "$here/check-budget.ts" --spent "$state/times" --scripts "$state/static-times" \
      --step "${step:-}" --total "$used" 2> /dev/null || true
    if [[ $breach == budget ]] && ((stopped_at - printed <= silence)); then
      echo "It still printed as it was stopped: too slow for its limit, no hang and no test failure (5-minute load $(load5), $l0 at its start). Its last 30 lines:"
    else
      echo "A stopped check is a hang, not a test failure. Its last 30 lines:"
    fi
    tail -n 30 "$out" | sed 's/^/  | /'
    # Its whole output kept, as a failed slice check's is (RISA-2396).
    mkdir -p "$top/.loops" 2> /dev/null
    if cp "$out" "$last_log" 2> /dev/null; then echo "Its whole output: $last_log"; else echo "Its whole output couldn't be kept at $last_log."; fi
  } >&2
fi
# sum_times FILE → its `<seconds> <name>` lines summed by name, in the order the names first ran.
sum_times() {
  [[ ! -f $1 ]] || awk '$1 ~ /^[0-9]+(\.[0-9]+)?$/ && NF == 2 {
      if (!($2 in s)) o[n++] = $2; s[$2] += $1 }
    END { for (i = 0; i < n; i++) print s[o[i]], o[i] }' "$1"
}
# The log's form of those lines: `<name>:<seconds>`, comma-separated.
times_field() { awk '{ printf "%s%s:%s", (NR > 1 ? "," : ""), $2, $1 }'; }
steps_file=$state/steps; sum_times "$state/times" > "$steps_file"
step_times=$(times_field < "$steps_file")
script_times=$(sum_times "$state/static-times" | times_field)
list() { [[ -f $1 ]] && sort -u "$1" | paste -sd, - ; }
failed="" flaky="" timed_out=""
if [[ -z $breach && -z $moved ]] && ((code)); then
  node "$here/checks/timed-out.ts" --out "$out" --state "$state" || echo "The check couldn't tell which failed test files only timed out." >&2
  timed_out=$(list "$state/timed-out")
fi
if [[ -n $breach ]]; then failed=""; elif ((code)); then failed=$(list "$state/failed"); else step=""; fi
# Prettier's list alone: step format, no real failure for the rerun count (RISA-3204).
if [[ $mode == slice && -z $breach && -z $moved && $step == static ]] && ((code)) &&
  node "$here/checks/check-digest.ts" --format-only --out "$out" 2> /dev/null; then
  step=format
fi
flaky=$(list "$state/flaky")
read -r crun call < "$counts" 2>/dev/null || true; rm -f "$counts"
estimate=$to_run
((!hook_picks)) || estimate=""
files_run=${RISA_CHECK_FILES_RUN:-${crun:-$estimate}}; files_all=${RISA_CHECK_FILES_ALL:-${call:-}}
secs=$(($(now) - t0 - slept - paused)); ((secs >= 0)) || secs=0; l1=$(load5)
verdict=""
if [[ -z $breach && -z $moved ]] && ((code == 0)); then
  gate_args=(--mode "$mode" --seconds "$secs" --load-start "$l0" --load-end "$l1" --steps "$steps_file")
  [[ ! -f $state/slowest ]] || gate_args+=(--slowest "$state/slowest")
  if gate=$(node "$here/time-gate.ts" "${gate_args[@]}" 2> "$state/gate-err"); then
    verdict=$(head -n 1 <<< "$gate")
    sed -n '2,$p' <<< "$gate"
  else
    echo "The time gate couldn't judge the check: $(tr '\n' ' ' < "$state/gate-err")" >&2
  fi
  [[ -z $script_times ]] || node "$here/check-budget.ts" --slowest "$state/static-times" 2> /dev/null || true
fi
# Every check that ended keeps its whole output, pass or fail, in any mode, so the
# log never holds an earlier run's (RISA-3176); a pass names it, so a hand-off can
# cite the files and steps it ran (RISA-3236). A failed copy never changes the exit.
if [[ -z $breach ]]; then
  mkdir -p "$top/.loops" 2> /dev/null
  if cp "$out" "$last_log" 2> /dev/null; then
    ((code)) || echo "Its whole output: $last_log"
  else
    echo "The full log couldn't be kept at $last_log." >&2
  fi
fi
# Tests timed out: whether this machine's browser timers are slow now (RISA-6296). Not in the check's seconds.
if [[ -z $breach && -z $moved ]] && ((code)); then
  node "$here/checks/browser-timers.ts" --out "$out" --top "$top" || true
fi
# A slice check that failed: the digest of its output.
if [[ $mode == slice && -z $breach && -z $moved ]] && ((code != 0 && code != 124)); then
  node "$here/checks/check-digest.ts" --out "$out" --step "$step" --exit "$code" \
    --failed "$(cat "$state/failed" 2>/dev/null)" \
    --test-file "$(config_get commands.testFile 2>/dev/null || true)" \
    --format "$(project_command format 2>/dev/null || true)" --log "$last_log" ||
    echo "The digest couldn't be made; the full log: $last_log"
fi
rm -rf "$state"
# A moved tree's run records no failure: no step, no files, no verdict (RISA-4490).
[[ -z $moved ]] || step="" failed="" flaky="" timed_out="" verdict=""
clean() { printf '%s' "$1" | tr '\t\n' '  '; }
printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
  "$start" "$(basename "$top")" "$(clean "$branch")" "$mode" "$(clean "$why")" \
  "$secs" "$l0" "$l1" "$code" "$files_run" "$files_all" "$load_waited" \
  "$(clean "$step")" "$(clean "$failed")" "$(clean "$flaky")" "${breach:-$moved}" "$verdict" "$(clean "$step_times")" "$(clean "$timed_out")" "$load_gated" \
  "$(clean "$end5")" "$(clean "$end1")" "$(clean "$end_rising")" "$(clean "$script_times")" >> "$log"
# The check's signals (a limit, a slow run, a flake) report themselves, judging this run's
# line by its identity (start, checkout), not the log's last; the exit is unchanged.
node "$here/commands/check-signals.ts" --log "$log" --start "$start" --checkout "$(basename "$top")" \
  > /dev/null || true
# A failed hand-off check of a Sonnet slice: at its second real failure, the last line
# tells the slice to hand off for its Opus rerun, or as usual when a failure only timed
# out and passes alone, at most 8 minutes more (build/check-failures.ts; RISA-2117, RISA-3217).
if [[ $why == "slice hand-off" && -z $moved ]] && ((code != 0)); then
  node "$here/build/check-failures.ts" after-check "$top" --log "$log" || true
fi
exit "$code"
