#!/usr/bin/env bash
# Machine-wide leases: at most N holders of a kind at once, across every worktree.
#
#   lease.sh take <kind> [--wait S] [--label L] [--pid P]   take one for process P (default: the caller),
#                                                           print its directory, and exit
#   lease.sh release <kind> [N] [--pid P]                   release lease N, or every one P holds
#   lease.sh run <kind> [--wait S] [--label L] -- cmd…      hold one while cmd runs; exits with its code
#   lease.sh hold <kind> [--wait S] [--label L] [--watch P] hold one until stdin closes, P exits, or a
#                                                           TERM/INT; prints "lease <N> <dir>" once held
#   lease.sh holders [kind…]                                who holds what (default: browser, check, and
#                                                           any other kind in use)
#   lease.sh wait <kind> [--worktree W] [--timeout S]       block until no live holder or waiter of the
#                                                           kind is worktree W's (default: this one);
#                                                           exit 75 after S seconds (default 160); for
#                                                           check and browser, print the result the run
#                                                           recorded, or exit 1 when it recorded none
#
# Kinds and their limits: browser (RISA_BROWSER_SLOTS, default 2), check
# (RISA_CHECK_SLOTS, default 2, more while the load allows: Load-free slots,
# below), anything else (RISA_<KIND>_SLOTS, default 1). The wait is --wait S, else RISA_<KIND>_WAIT, else 1200 s
# (check: 1800 s); giving up exits 75. Waiters poll every RISA_<KIND>_POLL
# (else RISA_LEASE_POLL, else 5) seconds, fractions allowed (tests poll fast).
#
# A lease is the directory <dir>/<N> (_mkdir_excl is the atomic take), holding a
# `name` file of key=value lines: kind, worktree, check (what the holder is
# doing), pid, cmd (a string the holder's command line contains), pstart (the
# holder's start time as ps prints it, so a reused pid isn't mistaken for it:
# every lease.sh holder's command line contains lease.sh; RISA-1486), started
# (epoch seconds) and, for check and browser,
# from (the result log's size in bytes when the lease was taken, so a wait
# begun mid-run still reads every result the run recorded). A lease whose holder is
# gone is taken over by the first waiter to poll after it went, whatever its
# place in the queue, under a short mutex (<dir>/.takeover); the freed slot then
# goes by the queue.
# A taker leaves the same name file in <dir>/.waiting/<pid>/ from before its
# first try until it takes a lease or gives up, so `wait` sees a check still
# queued. Its order (a nanosecond key) puts the waiters in a queue (RISA-1449):
# a taker yields while a live waiter is ahead of it, so a freed slot goes to the
# one that queued first, not to whichever polls first (Priority, below).
# Holders release on every exit (the library's callers trap EXIT; run and hold
# trap EXIT, TERM and INT, and a SIGKILLed holder is taken over).
#
# Priority (RISA-1285): a take with RISA_LEASE_PRIORITY=1 in its environment is a
# landing's or a wave gate's check (land.sh's typecheck, prd.sh check on a prd/
# or hotfix/ branch). Its waiting mark records priority=1, and while a live one
# waits, every other taker of the kind yields: it takes no freed slot, so the
# landing's check takes it. Once no landing waits, the others take slots in
# their queue order. `run` drops the variable for its command.
#
# Shortest expected first (RISA-1516): a take with RISA_LEASE_EXPECT=<seconds>
# is one expected to hold its lease that long (prd.sh check sets it from the
# check log's usual time, check-budget.mjs --expect). Its waiting mark and its
# lease record expect=; the queue orders each class by the time a waiter queued
# plus its expected time (none recorded: RISA_<KIND>_EXPECT, else 600 s), so a
# short check goes ahead of a long one queued less than their difference before
# it, and a long one is passed only by checks that queued within that much after
# it, never starved. An expected time counts in the rank at most RISA_LEASE_PASS
# seconds (default 300; RISA-2611), so no waiter is passed by one queued more
# than that after it: a `lease run --expect 900` once waited 13m27s while every
# ~2-minute slice check queued in the next 13 minutes went first. With no
# expect anywhere (every kind but check) that is the plain queue order. A waiter prints what it waits behind (the holders, each
# with its time left by its usual time, and the waiters ahead) and the expected
# wait, counting usual times slowed by a load over the cores and a check's load
# gate wait after its turn (RISA-1844). `run` drops the variable for its
# command, as the priority one.
#
# One taker per worktree (RISA-1784): a take that names its worktree
# (--worktree, or lease_worktree from a sourcing caller as browser.sh) records
# it as group= in its lease and waiting mark. One that names none has no group
# and takes as before: a label is no taker's identity (prd.sh's checks share
# "pnpm check", `take --pid P` defaults to "pid P"), so grouping by it would
# merge distinct takers and lift the check limit. A taker whose group already holds a live lease of the kind
# joins it (<lease>/joined/<pid>, a name file as a holder's) instead of taking
# a second slot, and one whose group already waits (an earlier waiting mark of
# the same group and class) waits with it, adding no mark of its own, then
# joins the lease it takes (or, should it go without one, queues as now, by its
# own key). So a holder's child or a check's retries never take a second slot
# nor queue again. A holder that releases with a live taker joined hands the
# lease to it (the name file rewritten to its pid), and a dead holder's lease
# goes to a live joiner rather than to the queue.
#
# Load-free slots (RISA-1614): a check take (no other kind) with the shared
# slots taken may take one more, numbered after them, up to RISA_CHECK_SLOTS_MAX
# in all (default 4, never below RISA_CHECK_SLOTS), while the 1-minute load
# leaves at least half the machine's cores free (lease_free_cores), so a check
# needn't wait on an idle machine. It goes by the queue as a shared one does
# (priority first, then queue order), and the taker says so in one line.
# Under a test's RISA_LEASE_ROOT there are none unless RISA_LEASE_LOAD stubs the
# load (RISA_LEASE_CORES stubs the core count).
#
# Short checks' own slot (RISA-1561): a take whose expected time is under
# RISA_LEASE_SHORT (default 180 s) may also take one of RISA_<KIND>_SHORT_SLOTS
# more slots (check: default 1; else 0), numbered after the shared and
# load-free ones, so a quick check needn't wait behind long holders; a long take
# never does. Short waiters take it in their own queue order (lease_ahead_short),
# and a short check says when it takes it.
#
# A check with no tests (RISA-2939): a check take with RISA_LEASE_NO_TESTS=1 in
# its environment (arms-checkout.ts sets it when check-hook.sh --files counts no
# test files: a Markdown-only diff, or one the selection runs no tests for)
# takes no lease and waits for none, saying so in one line: its typecheck, lint
# and format are no full check's load, and a docs slice once queued 1m55s behind
# full checks for a check of no tests. It leaves a holder's name file in
# <dir>/.unleased/<pid>/ while it runs (its from too), cleared at its release,
# so `lease wait` waits for it and prints its result, not an older one
# (RISA-2949); it counts against no limit and queues no taker. `run` drops the
# variable for its command, as the priority one.
#
# Where: the main checkout's .loops/.lease/<kind>/, browser included.
# RISA_LEASE_ROOT moves every kind (tests use a temp dir);
# RISA_BROWSER_LEASES moves the browser kind alone. RISA_LEASES=off
# takes nothing (every take succeeds at once).
#
# The move: browser leases used to live in .loops/.browser/<N>, and a worktree
# that hasn't synced since still takes them there. While any live holder is
# left in that old directory (RISA_BROWSER_OLD_LEASES moves it; with
# RISA_LEASE_ROOT or RISA_BROWSER_LEASES set there is none unless it's
# set), each one counts against the limit here, and `holders` lists them. An
# old browser.sh can't see the new directory, so the limit holds only once
# every worktree has run `sync`. Drop this once nothing uses the old path.
#
# Source it for the functions (browser.sh does): lease_take, lease_write,
# lease_release, lease_holders. Node callers in the core use lease.mjs
# (takeLease). A project's code runs `lease.sh hold` through the config's lease
# command (hooks.lease: `<command> <kind> [--wait S] [--label L] [--watch P]`,
# "lease <N> <dir>" once held, 75 on giving up): keep that CLI stable.

# A run's own start, before lib.sh's source: its take's or wait's limit counts
# from here (lease_start_ms), so --wait 1 gives up a second after the command
# began (RISA-2239). Nothing when sourced: a sourcing script's take counts from
# its own call.
lease_t0=""
[[ ${BASH_SOURCE[0]} != "$0" ]] || lease_t0=${EPOCHREALTIME:-}

# Only lib.sh's top, to its lib_base_only line: the repo and the few helpers used
# here, not the project config's reads (RISA-2254). A script that sourced it whole
# first keeps it.
# shellcheck source=lib.sh
if ! declare -F _mkdir_excl >/dev/null; then
  lib_base_only=1
  source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
  unset lib_base_only
fi

# The lease this process holds (lease_take sets them; lease_release clears them).
# Callers may set lease_worktree, lease_pid and lease_cmd before taking, and
# lease_say to a function for chatter (browser.sh: vsay).
lease_path="" lease_n="" lease_kind="" lease_started="" lease_from=""
# The take's group (RISA-1784), and our join file when we joined another's lease.
lease_group="" lease_joined=""
# Tests only: "<marker>" pauses a take between its mkdir and recording the lease
# (lease_test_pause), "write:<marker>" before it writes the name file
# (lease_test_write_pause), "mark:<marker>" between its queue key and its first
# waiting mark (as the write one), "release:<marker>" in a release's hand-over
# between moving the name aside and handing the lease on (as the write one),
# "drop:<marker>" in a release between its look for joiners and the delete,
# "hand:<marker>" in a hand-over before it publishes the joiner's name file,
# "over:<marker>" in a take-over of a stale lease before its group mutex.
lease_test_hook=${RISA_LEASE_TEST_PAUSE:-}

lease_valid_kind() { [[ $1 =~ ^[a-z][a-z0-9-]*$ ]]; }

# lease_var KIND SUFFIX → RISA_<KIND>_<SUFFIX>.
# Bash's own case change where it has one (4+), so a start forks no tr for each.
lease_var() {
  local k=$1
  if ((BASH_VERSINFO[0] >= 4)); then k=${k^^}; else k=$(tr '[:lower:]' '[:upper:]' <<< "$k"); fi
  echo "RISA_${k//-/_}_$2"
}

# lease_clock → set lease_now (epoch seconds) and lease_now_ms (epoch
# milliseconds) from bash's EPOCHREALTIME, so a wait's deadline counts wall
# time with no fork (RISA-2239); without it (bash before 5), date's seconds.
lease_now="" lease_now_ms=""
lease_clock() {
  if [[ ${EPOCHREALTIME:-} =~ ^([0-9]+)[.,]([0-9]{3}) ]]; then
    lease_now=${BASH_REMATCH[1]} lease_now_ms=$((BASH_REMATCH[1] * 1000 + 10#${BASH_REMATCH[2]}))
  else
    lease_now=$(date +%s) lease_now_ms=$((lease_now * 1000))
  fi
}

# lease_env KIND SUFFIX DEFAULT → that variable's value, or DEFAULT.
lease_env() {
  local v
  v=$(lease_var "$1" "$2")
  echo "${!v:-$3}"
}

lease_root() { echo "${RISA_LEASE_ROOT:-$loops/.lease}"; }

# lease_dir KIND → the directory its leases live in.
lease_dir() {
  if [[ $1 == browser && -n ${RISA_BROWSER_LEASES:-} ]]; then
    echo "$RISA_BROWSER_LEASES"
  else
    echo "$(lease_root)/$1"
  fi
}

# lease_old_dir KIND → the browser kind's old directory (.loops/.browser), whose
# live holders still count (see the top); nothing for other kinds, or when the
# leases were moved (tests) and RISA_BROWSER_OLD_LEASES isn't set.
lease_old_dir() {
  [[ $1 == browser ]] || return 0
  if [[ -n ${RISA_BROWSER_OLD_LEASES:-} ]]; then
    echo "$RISA_BROWSER_OLD_LEASES"
  elif [[ -z ${RISA_LEASE_ROOT:-}${RISA_BROWSER_LEASES:-} ]]; then
    echo "$loops/.browser"
  fi
}

# lease_old_live KIND → how many live holders the old directory has.
lease_old_live() {
  local dir d n count=0
  dir=$(lease_old_dir "$1")
  [[ -n $dir && -d $dir ]] || { echo 0; return 0; }
  for d in "$dir"/*/; do
    n=${d%/} n=${n##*/}
    [[ -d $d && $n =~ ^[0-9]+$ ]] || continue
    lease_alive "${d%/}" "$1" && count=$((count + 1))
  done
  echo "$count"
}

# lease_held KIND → how many of the kind's shared lease directories exist (live
# or not); the load-free and short checks' slots aren't counted.
lease_held() {
  local d n count=0 slots
  slots=$(lease_slots "$1")
  for d in "$(lease_dir "$1")"/*/; do
    n=${d%/} n=${n##*/}
    [[ -d $d && $n =~ ^[0-9]+$ ]] && ((n <= slots)) && count=$((count + 1))
  done
  echo "$count"
}

lease_slots() {
  local d=1
  case $1 in browser) d=2 ;; check) d=2 ;; esac
  lease_env "$1" SLOTS "$d"
}
# lease_extra_slots KIND → the load-free slots after the shared ones
# (RISA-1614): for check, RISA_CHECK_SLOTS_MAX (default 4, never below the
# shared ones) less the shared ones; 0 for every other kind, and under a test's
# RISA_LEASE_ROOT unless RISA_LEASE_LOAD stubs the load.
lease_extra_slots() {
  local slots max
  if [[ $1 != check || (-n ${RISA_LEASE_ROOT:-} && -z ${RISA_LEASE_LOAD:-}) ]]; then echo 0; return 0; fi
  slots=$(lease_slots "$1") max=${RISA_CHECK_SLOTS_MAX:-4}
  [[ $max =~ ^[0-9]+$ ]] || max=4
  max=$((10#$max))
  ((max > slots)) || max=$slots
  echo $((max - slots))
}
# lease_cores → the machine's cores (RISA_LEASE_CORES stubs them); at least 1.
lease_cores() {
  local c=${RISA_LEASE_CORES:-}
  [[ -n $c ]] || c=$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 1)
  [[ $c =~ ^[0-9]+$ ]] && ((10#$c > 0)) || c=1
  echo "$((10#$c))"
}
# lease_free_cores → the cores minus the 1-minute load (RISA_LEASE_LOAD stubs
# it), rounded up; at least 1.
lease_free_cores() {
  local cores l1 busy
  cores=$(lease_cores)
  l1=${RISA_LEASE_LOAD:-}
  [[ -n $l1 ]] || read -r l1 _ <<< "$(load_avg)"
  busy=${l1%%.*}
  [[ $busy =~ ^[0-9]+$ ]] || busy=0
  [[ $l1 == *.* && ${l1#*.} =~ [1-9] ]] && busy=$((busy + 1))
  echo $((cores - busy > 0 ? cores - busy : 1))
}
# lease_load_free → true while the 1-minute load leaves at least half the cores free.
lease_load_free() { (($(lease_free_cores) * 2 >= $(lease_cores))); }
# lease_load_x100 → the 1- and 5-minute loads in hundredths, "<l1> <l5>"
# (RISA_LEASE_LOAD stubs both); nothing under a test's RISA_LEASE_ROOT unless
# it is set, or when the load can't be read.
lease_load_x100() {
  local l1 l5 v out=""
  if [[ -n ${RISA_LEASE_LOAD:-} ]]; then
    l1=$RISA_LEASE_LOAD l5=$RISA_LEASE_LOAD
  elif [[ -n ${RISA_LEASE_ROOT:-} ]]; then
    return 0
  else
    read -r l1 l5 _ <<< "$(load_avg)"
  fi
  for v in "${l1:-}" "${l5:-}"; do
    [[ $v =~ ^([0-9]+)([.,]([0-9]*))?$ ]] || return 0
    v=${BASH_REMATCH[3]}00
    out+=" $((10#${BASH_REMATCH[1]} * 100 + 10#${v:0:2}))"
  done
  echo "${out# }"
}
# lease_load_gate_secs L5X100 → the load gate's wait (lib.sh's load_gate_wait)
# a check meets inside its lease once its turn comes, at a 5-minute load of
# L5X100 hundredths (RISA-1844): RISA_LOAD_WAIT (600 s) while that is over
# RISA_LOAD_BUSY, else the lower of the light lane's 30 (quick and slice
# checks, the most) and twice the cores; 0 when not over, or with the gate off.
lease_load_gate_secs() {
  local thr=${RISA_LOAD_BUSY:-} max=${RISA_LOAD_WAIT:-600} c
  [[ -n $1 && ${RISA_LOAD_GATE:-} != off ]] || { echo 0; return 0; }
  [[ $max =~ ^[0-9]+$ ]] || max=600
  if [[ $thr =~ ^[0-9]+$ ]] && ((10#$thr > 0)); then
    thr=$((10#$thr * 100))
  else
    c=$(lease_cores)
    thr=$((c * 2 < 30 ? c * 200 : 3000))
  fi
  if (($1 > thr)); then echo "$((10#$max))"; else echo 0; fi
}
# lease_short_slots KIND → the slots after the shared and load-free ones that
# only a short take may hold (RISA-1561): RISA_<KIND>_SHORT_SLOTS, else 1 for
# check, 0 else.
lease_short_slots() {
  local d=0 v
  [[ $1 == check ]] && d=1
  v=$(lease_env "$1" SHORT_SLOTS "$d")
  [[ $v =~ ^[0-9]+$ ]] || v=$d
  echo "$((10#$v))"
}
# lease_short_after KIND → the last slot before the short ones: the shared
# slots plus the load-free ones.
lease_short_after() { echo $(($(lease_slots "$1") + $(lease_extra_slots "$1"))); }
# lease_all_slots KIND → the shared slots, the load-free ones and the short ones.
lease_all_slots() { echo $(($(lease_short_after "$1") + $(lease_short_slots "$1"))); }
# lease_short_max → the expected time a short take stays under: RISA_LEASE_SHORT, else 180 s.
lease_short_max() {
  local v=${RISA_LEASE_SHORT:-180}
  [[ $v =~ ^[0-9]+$ ]] || v=180
  echo "$((10#$v))"
}
# lease_is_short [EXPECT] → true when EXPECT (else this take's, lease_expect) is
# a whole number of seconds under lease_short_max; no expected time is long.
lease_is_short() {
  local e=${1-$(lease_expect)}
  [[ $e =~ ^[0-9]+$ ]] && ((10#$e < $(lease_short_max)))
}
lease_wait_max() {
  local d=1200
  [[ $1 == check ]] && d=1800
  lease_env "$1" WAIT "$d"
}
lease_poll() { lease_env "$1" POLL "${RISA_LEASE_POLL:-5}"; }
# lease_ms SECS → SECS (whole or a decimal, as 0.2) in milliseconds; else 5 s's.
lease_ms() {
  local i f=""
  [[ $1 =~ ^[0-9]*(\.[0-9]*)?$ && $1 =~ [0-9] ]] || { echo 5000; return 0; }
  i=${1%%.*}
  [[ $1 != *.* ]] || f=${1#*.}
  f=${f}000
  echo $((10#${i:-0} * 1000 + 10#${f:0:3}))
}

# lease_start_ms → set t0 to the wall time a wait counts from: the run's own
# start (lease_t0) for the first take or wait of a run, else now.
lease_start_ms() {
  lease_clock
  t0=$lease_now_ms
  if [[ $lease_t0 =~ ^([0-9]+)[.,]([0-9]{3}) ]]; then t0=$((BASH_REMATCH[1] * 1000 + 10#${BASH_REMATCH[2]})); fi
  lease_t0=""
}

# lease_poll_sleep POLL LIMIT_MS START_MS → set waited to the wall time in ms
# since START_MS (lease_clock, read once a poll; RISA-2239: summing the sleeps
# left out each poll's own work, so a wait ran over), and return 1 once it has
# reached LIMIT_MS; else sleep POLL, or only what is left when that's less, so
# the wait gives up within one poll of its limit.
lease_poll_sleep() {
  local p left
  lease_clock
  waited=$((lease_now_ms - $3))
  left=$(($2 - waited))
  ((left > 0)) || return 1
  p=$(lease_ms "$1")
  if ((left < p)); then
    printf -v p '%d.%03d' $((left / 1000)) $((left % 1000))
    sleep "$p"
  else
    sleep "$1"
  fi
}

# lease_here → the worktree's name (main for the main checkout), read once a
# folder (lease_here_at): a take writes it twice.
lease_here_at="" lease_here_v=""
lease_here() {
  local top
  if [[ $lease_here_at != "$PWD" ]]; then
    lease_here_at=$PWD
    if top=$(git rev-parse --show-toplevel 2>/dev/null); then
      if [[ $top == "$main" ]]; then lease_here_v=main; else lease_here_v=${top##*/}; fi
    else
      lease_here_v=${PWD##*/}
    fi
  fi
  echo "$lease_here_v"
}

# A waiter's folder can go between the test and the read (RISA-1389); a missing file reads as nothing.
# As env_get (the last KEY= line, quotes dropped), read by bash itself: no grep
# pipeline, and no test before the open for the folder to go after.
lease_field() {
  local line out="" found=""
  { while IFS= read -r line || [[ -n $line ]]; do [[ $line != "$2="* ]] || out=${line#*=} found=1; done < "$1/name"; } 2>/dev/null
  [[ -z $found ]] || echo "${out//\"/}"
  return 0
}

# lease_mtime PATH → its modification time (epoch seconds), or 0.
lease_mtime() { file_mtime "$1" || echo 0; }

# lease_pstart PID → the process's start time as ps prints it (lstart, in the C
# locale, its words joined by single spaces), or nothing when it isn't running.
# It survives an exec, and a reused pid has another (RISA-1486).
lease_pstart() {
  local a b c d e
  read -r a b c d e _ < <(LC_ALL=C ps -p "$1" -o lstart= 2>/dev/null) || true
  [[ -z ${e:-} ]] || echo "$a $b $c $d $e"
  return 0
}
# lease_pinfo PID → set lease_pinfo_start (lease_pstart's) and lease_pinfo_prog
# (the command line's first word, its folder dropped) from one ps.
lease_pinfo_start="" lease_pinfo_prog=""
lease_pinfo() {
  local a="" b="" c="" d="" e="" f=""
  read -r a b c d e f _ < <(LC_ALL=C ps -p "$1" -o lstart= -o command= 2>/dev/null) || true
  lease_pinfo_start="" lease_pinfo_prog=${f##*/}
  [[ -z $e ]] || lease_pinfo_start="$a $b $c $d $e"
}
# lease_my_pstart → set lease_my_start to lease_pstart of this taker's pid
# (lease_pid, else $$), read once a pid.
lease_my_pid="" lease_my_start=""
lease_my_pstart() {
  local me=${lease_pid:-$$}
  [[ $lease_my_pid == "$me" ]] || lease_my_pid=$me lease_my_start=$(lease_pstart "$me")
}

# lease_alive DIR [KIND] → true while the lease's holder is running: its pid
# runs, and with the start time it recorded (pstart) and the command line
# string (cmd), a reused pid isn't it. A lease with no name file yet is being
# taken (alive) unless it's over a minute old.
lease_alive() {
  local pid cmd start out a b c d e rest
  if [[ ! -f $1/name ]]; then
    [[ -d $1 ]] || return 1
    lease_clock
    ((lease_now - $(lease_mtime "$1") < 60))
    return
  fi
  pid=$(lease_field "$1" pid)
  [[ -n $pid ]] && kill -0 "$pid" 2>/dev/null || return 1
  cmd=$(lease_field "$1" cmd) start=$(lease_field "$1" pstart)
  [[ -n $cmd$start ]] || return 0
  out=$(LC_ALL=C ps -p "$pid" -o lstart= -o command= 2>/dev/null) || return 1
  read -r a b c d e rest <<< "$out"
  [[ -z $start || "$a $b $c $d $e" == "$start" ]] || return 1
  [[ -z $cmd || $rest == *"$cmd"* ]]
}

# lease_line DIR → "worktree: what (pid P, 3m12s)" for messages.
lease_line() {
  local started
  [[ -f $1/name ]] || { echo "(being taken)"; return 0; }
  started=$(lease_field "$1" started)
  lease_clock
  printf '%s: %s (pid %s, %s)' "$(lease_field "$1" worktree)" "$(lease_field "$1" check)" \
    "$(lease_field "$1" pid)" "$(fmt_secs $((lease_now - ${started:-$lease_now})))"
}

# lease_list KIND → one line per held lease of KIND: "  lease N: …".
lease_list() {
  local dir n d slots after what
  dir=$(lease_dir "$1") slots=$(lease_slots "$1") after=$(lease_short_after "$1")
  for n in $(seq 1 "$(lease_all_slots "$1")"); do
    d=$dir/$n
    [[ -d $d ]] || continue
    what="lease $n"
    if ((n > after)); then what+=" (short checks' own)"; elif ((n > slots)); then what+=" (load-free extra)"; fi
    if lease_alive "$d" "$1"; then
      echo "  $what: $(lease_line "$d")$(lease_joined_note "$d" "$1")"
    else
      echo "  $what: stale, $(lease_line "$d") isn't running (the next taker takes it over)"
    fi
  done
}

# lease_joined_note DIR KIND → ", with N more taker(s) of its worktree joined"
# for a lease others joined (RISA-1784), else nothing.
lease_joined_note() {
  local j n=0
  for j in "$1"/joined/*/; do
    [[ -f $j/name ]] && lease_alive "${j%/}" "$2" && n=$((n + 1))
  done
  ((n == 0)) || printf ', with %d more taker(s) of its worktree joined' "$n"
}

# lease_list_old KIND → the old directory's live holders (see the top), if any.
lease_list_old() {
  local dir d
  dir=$(lease_old_dir "$1")
  [[ -n $dir && -d $dir ]] || return 0
  for d in "$dir"/*/; do
    [[ -d $d && $(basename "$d") =~ ^[0-9]+$ ]] || continue
    d=${d%/}
    lease_alive "$d" "$1" &&
      echo "  old path ($dir/$(basename "$d")): $(lease_line "$d"), counted until that worktree syncs"
  done
  return 0
}

# lease_holders [KIND…] → each kind's count, then its held leases.
lease_holders() {
  local kinds=("$@") kind d k held extra n slots after
  if ((${#kinds[@]} == 0)); then
    kinds=(browser check)
    for d in "$(lease_root)"/*/; do
      [[ -d $d ]] || continue
      k=$(basename "$d")
      lease_valid_kind "$k" && [[ " ${kinds[*]} " != *" $k "* ]] && kinds+=("$k")
    done
  fi
  for kind in "${kinds[@]}"; do
    held=$(lease_held "$kind")
    slots=$(lease_slots "$kind") after=$(lease_short_after "$kind")
    echo "$kind leases: $held of $slots held"
    held=0 extra=0
    for d in "$(lease_dir "$kind")"/*/; do
      n=$(basename "$d")
      [[ -d $d && $n =~ ^[0-9]+$ ]] || continue
      if ((n > after)); then held=$((held + 1)); elif ((n > slots)); then extra=$((extra + 1)); fi
    done
    ((extra == 0)) || echo "$kind leases taken while the load left cores free (load-free extras): $extra of $(lease_extra_slots "$kind") held"
    ((held == 0)) || echo "$kind leases for short checks: $held of $(lease_short_slots "$kind") held"
    lease_list "$kind"
    lease_list_old "$kind"
  done
}

# lease_write LABEL → (re)write our lease's name file atomically, each writer
# through its own temp file (name.tmp.<pid>). The first write links it in as
# `name`, which fails when another taker's name is already there; a rewrite
# renames it over a name that records our pid, and only then. On CI two takers
# once shared one slot (B-867): a takeover's rm -rf hit a lease made just after
# the stale one went, a second taker made the slot again, and both wrote the
# one name.tmp. So a writer that finds the slot gone or recorded as another's
# drops it (lease_path cleared, the directory left to its holder) and returns 1,
# and the taker carries on as if the slot were taken.
lease_write() {
  [[ -n $lease_path && -z $lease_joined ]] || return 0 # a joiner's label stays its own
  local p=$lease_path me=${lease_pid:-$$} tmp ok="" expect
  tmp=$p/name.tmp.${BASHPID:-$$}
  [[ $lease_test_hook != write:* ]] || lease_test_write_pause "${lease_test_hook#write:}"
  lease_my_pstart
  expect=$(lease_expect)
  [[ -n $lease_started ]] || lease_clock
  if {
    printf 'kind=%s\nworktree=%s\ncheck=%s\npid=%s\ncmd=%s\npstart=%s\nstarted=%s\n' "$lease_kind" \
      "${lease_worktree:-$(lease_here)}" "${1//$'\n'/ }" "$me" "${lease_cmd-$(basename "$0")}" \
      "$lease_my_start" "${lease_started:-$lease_now}"
    [[ -z $lease_from ]] || printf 'from=%s\n' "$lease_from"
    [[ -z $expect ]] || printf 'expect=%s\n' "$expect"
    [[ -z $lease_group ]] || printf 'group=%s\n' "$lease_group"
  } 2>/dev/null > "$tmp"; then
    if [[ ! -f $p/name ]]; then
      ln "$tmp" "$p/name" 2>/dev/null && ok=1
    elif [[ $(lease_field "$p" pid) == "$me" ]]; then
      mv -f "$tmp" "$p/name" 2>/dev/null && ok=1
    fi
  fi
  rm -f "$tmp" 2>/dev/null
  [[ -n $ok && $(lease_field "$p" pid 2>/dev/null) == "$me" ]] && return 0
  ${lease_say:-:} "Lost $lease_kind lease $lease_n to another taker; trying again."
  lease_path="" lease_n=""
  return 1
}

# lease_test_write_pause MARKER → (tests only) touch MARKER, then wait before
# writing the name file until MARKER.go exists (or 30 s pass).
lease_test_write_pause() {
  local i
  : > "$1"
  for ((i = 0; i < 300; i++)); do
    [[ ! -e $1.go ]] || return 0
    sleep 0.1
  done
}

# lease_claim KIND DIR N → make lease DIR/N (_mkdir_excl is the atomic take) and
# record it as ours (lease_path and the rest), with TERM and INT held off
# between the two: a signal in that window used to leave the directory behind,
# since the caller's trap releases only $lease_path (B-742). A signal that came
# meanwhile is raised again once the caller's traps are back, so they run as
# they would have, now with the lease to release.
lease_deferred=""
lease_claim() {
  local saved rc=1 log
  saved=$(trap -p TERM INT)
  lease_deferred=""
  trap 'lease_deferred=TERM' TERM
  trap 'lease_deferred=INT' INT
  if _mkdir_excl "$2/$3"; then
    [[ -z $lease_test_hook || $lease_test_hook == write:* || $lease_test_hook == mark:* || $lease_test_hook == release:* || $lease_test_hook == drop:* || $lease_test_hook == hand:* || $lease_test_hook == over:* ]] || lease_test_pause "$lease_test_hook"
    lease_clock
    lease_kind=$1 lease_path=$2/$3 lease_n=$3 lease_started=$lease_now lease_from=""
    log=$(lease_result_log "$1")
    [[ -z $log ]] || lease_from=$(lease_bytes "$log")
    rc=0
  fi
  trap - TERM INT
  eval "$saved"
  if [[ -n $lease_deferred ]]; then kill -s "$lease_deferred" "${BASHPID:-$$}"; fi
  return "$rc"
}

# lease_test_pause MARKER → (tests only) touch MARKER, then wait in the claim's
# window until a signal comes (or 30 s pass).
lease_test_pause() {
  local i
  : > "$1"
  for ((i = 0; i < 300; i++)); do
    [[ -z $lease_deferred ]] || return 0
    sleep 0.1
  done
}

# lease_take_over KIND N → remove lease N if its holder is gone (under a short
# mutex, so two waiters can't both remove it and one of them delete a fresh lease).
# A mutex left over 30 s by a killed taker is removed and taken in the same call.
lease_take_over() {
  local dir d mutex
  dir=$(lease_dir "$1") d=$dir/$2 mutex=$dir/.takeover
  if ! _mkdir_excl "$mutex"; then
    lease_clock
    ((lease_now - $(lease_mtime "$mutex") > 30)) && rmdir "$mutex" 2>/dev/null
    _mkdir_excl "$mutex" || return 0
  fi
  # The second test: a lease released while lease_alive read it is gone, not
  # stale, and the directory there now may be a new taker's (B-867).
  if [[ -d $d ]] && ! lease_alive "$d" "$1" && [[ -d $d ]]; then
    # Under the stale lease's group mutex, so its joiner can't release
    # mid-hand-over: a take holding its own group's already (from
    # lease_group_lease) takes another group's as a second one (RISA-2266).
    local own_lock=$lease_group_held
    [[ $lease_test_hook != over:* ]] || lease_test_write_pause "${lease_test_hook#over:}"
    lease_release_lock "$d" "$1"
    # Read again under it: a release (cleanup's release --pid of the dead
    # holder) may have handed the lease to a live joiner meanwhile (RISA-2260).
    if [[ ! -d $d ]] || lease_alive "$d" "$1"; then
      :
    elif [[ -f $d/name ]] && lease_hand_over "$d" "$d/name" "$1"; then
      echo "Handing stale $1 lease $2 to a live taker that joined it: $(lease_line "$d")." >&2
    else
      echo "Taking over stale $1 lease $2: $(lease_line "$d") isn't running." >&2
      rm -rf "$d"
    fi
    lease_other_unlock
    [[ -n $own_lock ]] || lease_group_unlock
  fi
  rmdir "$mutex"
}

# lease_take_counted KIND LABEL SLOTS OLD → take a free lease while fewer than
# SLOTS are held here plus OLD under the old path, under the kind's take mutex.
lease_take_counted() {
  local dir mutex n rc=1
  dir=$(lease_dir "$1") mutex=$(lease_dir "$1")/.take
  if ! _mkdir_excl "$mutex"; then
    lease_clock
    ((lease_now - $(lease_mtime "$mutex") > 30)) && rmdir "$mutex" 2>/dev/null
    return 1
  fi
  if (($(lease_held "$1") + $4 < $3)); then
    for ((n = 1; n <= $3; n++)); do
      if lease_claim "$1" "$dir" "$n" && lease_write "$2"; then
        ${lease_say:-:} "Took $1 lease $n of $3 ($4 more under the old path)."
        rc=0
        break
      fi
    done
  fi
  rmdir "$mutex" 2>/dev/null
  return "$rc"
}

# lease_waiting_mark KIND LABEL [TAKING] → record this taker under
# <dir>/.waiting/<pid> from before its first try until it takes a lease or gives
# up (lease_waiting_clear drops it; a killed waiter's is ignored once its pid is
# gone, and replaced when the pid is reused). TAKING (1) marks a first try not
# yet failed: such a taker is in the queue for `wait`, but is no one's waiter
# ahead (lease_ahead) until its first try fails and it marks itself again
# without it. The mark's order is its queue key (lease_order_key), kept across
# both writes. A priority taker (see the top) records priority=1 and says so in
# its label.
lease_waiting="" lease_waiting_key=""
lease_waiting_mark() {
  local d what expect
  d=$(lease_dir "$1")/.waiting/${lease_pid:-$$}
  [[ -n $lease_waiting_key ]] || lease_waiting_key=$(lease_order_key "$1")
  [[ $lease_test_hook != mark:* ]] || lease_test_write_pause "${lease_test_hook#mark:}"
  [[ -d $d ]] || mkdir -p "$d" || return 0
  expect=$(lease_expect)
  lease_clock
  lease_my_pstart
  what="waiting for a lease"
  ! lease_priority || what="a landing's check, waiting for a lease ahead of slice checks"
  {
    printf 'kind=%s\nworktree=%s\ncheck=%s\npid=%s\ncmd=%s\npstart=%s\nstarted=%s\norder=%s\n' "$1" \
      "${lease_worktree:-$(lease_here)}" "${2//$'\n'/ } ($what)" "${lease_pid:-$$}" \
      "${lease_cmd-$(basename "$0")}" "$lease_my_start" "$lease_now" "$lease_waiting_key"
    ! lease_priority || echo "priority=1"
    [[ -z $expect ]] || echo "expect=$expect"
    [[ -z $lease_group ]] || echo "group=$lease_group"
    [[ ${3:-} != 1 ]] || echo "taking=1"
  } > "$d/name.tmp.$$" && mv "$d/name.tmp.$$" "$d/name"
  lease_waiting=$d
}
# lease_order_key KIND → a queue key for a new waiter of KIND: the time in
# nanoseconds (bash's EPOCHREALTIME, else `date +%s%N`), else (macOS's date has
# no %N) the seconds then a counter: one past the highest key a waiter of KIND
# already has in that second. Ties go to the lower pid (lease_ahead).
lease_order_key() {
  local t d k
  t=${EPOCHREALTIME:-}
  if [[ $t =~ ^([0-9]+)[.,]([0-9]{6})$ ]]; then echo "${BASH_REMATCH[1]}${BASH_REMATCH[2]}000"; return 0; fi
  t=$(date +%s%N)
  if [[ $t =~ ^[0-9]{19}$ ]]; then echo "$t"; return 0; fi
  t=$(($(date +%s) * 1000000000))
  for d in "$(lease_dir "$1")"/.waiting/*/; do
    k=$(lease_field "${d%/}" order)
    [[ $k =~ ^[0-9]+$ ]] && ((k >= t)) && t=$((k + 1))
  done
  echo "$t"
}
# lease_priority → true when this take is a landing's check (RISA_LEASE_PRIORITY=1).
lease_priority() { [[ ${RISA_LEASE_PRIORITY:-} == 1 ]]; }
# lease_expect → this take's expected time in whole seconds (RISA_LEASE_EXPECT), or nothing.
lease_expect() {
  [[ ${RISA_LEASE_EXPECT:-} =~ ^[0-9]+$ ]] && ((10#$RISA_LEASE_EXPECT > 0)) && echo "$((10#$RISA_LEASE_EXPECT))"
  return 0
}
# lease_expect_default KIND → the expected time a waiter that records none
# counts as in the queue: RISA_<KIND>_EXPECT, else 600 s.
lease_expect_default() {
  local v
  v=$(lease_env "$1" EXPECT 600)
  [[ $v =~ ^[0-9]+$ ]] || v=600
  echo "$((10#$v))"
}
# lease_pass_max → the most seconds of expected time a rank counts
# (RISA_LEASE_PASS, else 300): the longest a later waiter can queue after
# another and still pass it (RISA-2611).
lease_pass_max() {
  local v=${RISA_LEASE_PASS:-300}
  [[ $v =~ ^[0-9]+$ ]] || v=300
  echo "$((10#$v))"
}
# lease_rank KIND ORDER EXPECT → a waiter's place in its class: its queue key
# plus its expected time (EXPECT, else the kind's default; at most
# lease_pass_max) in nanoseconds.
lease_rank() {
  local e=$3 m
  [[ $e =~ ^[0-9]+$ ]] || e=$(lease_expect_default "$1")
  m=$(lease_pass_max)
  ((10#$e <= m)) || e=$m
  echo $(($2 + 10#$e * 1000000000))
}
# lease_key DIR → a waiting mark's queue key (order; a mark from before keys:
# its started seconds), or nothing.
lease_key() {
  local k s
  k=$(lease_field "$1" order)
  if [[ ! $k =~ ^[0-9]+$ ]]; then
    s=$(lease_field "$1" started)
    [[ $s =~ ^[0-9]+$ ]] || return 0
    k=$((s * 1000000000))
  fi
  echo "$k"
}
# lease_waiter_ahead KIND DIR → true when the waiting mark DIR is a live waiter
# ahead of this taker in the queue (RISA-1449): a priority waiter of an ordinary
# taker, else one of the same class with a lower rank (lease_rank: its key and
# its expected time, RISA-1516), the lower pid on a tie. A dead waiter
# (lease_alive) and one still in its first try (taking=1) are no one's waiter
# ahead; a priority taker yields to no ordinary one.
lease_waiter_ahead() {
  local d=$2 mine=${lease_waiting_key:-} me=${lease_pid:-$$} p prio=0 k r pid
  ! lease_priority || prio=1
  [[ -f $d/name && $d != "$lease_waiting" ]] || return 1
  [[ $(lease_field "$d" taking) != 1 ]] || return 1
  p=0
  [[ $(lease_field "$d" priority) != 1 ]] || p=1
  ((p >= prio)) || return 1
  if ((p == prio)); then
    [[ -n $mine ]] || return 1
    k=$(lease_key "$d")
    [[ -n $k ]] || return 1
    r=$(lease_rank "$1" "$k" "$(lease_field "$d" expect)")
    mine=$(lease_rank "$1" "$mine" "$(lease_expect)")
    pid=$(lease_field "$d" pid)
    ((r < mine)) || { ((r == mine)) && [[ $pid =~ ^[0-9]+$ ]] && ((pid < me)); } || return 1
  fi
  lease_alive "$d" "$1"
}
# lease_ahead KIND → the first live waiter of KIND ahead of this taker in the
# queue (lease_waiter_ahead), as its directory; nothing (and false) when none is.
lease_ahead() {
  local d
  for d in "$(lease_dir "$1")"/.waiting/*/; do
    d=${d%/}
    lease_waiter_ahead "$1" "$d" || continue
    echo "$d"
    return 0
  done
  return 1
}
# lease_ahead_short KIND → the first live short waiter (lease_is_short) of KIND
# ahead of this taker in the queue, as its directory: the one a short check's
# own slot goes to first (RISA-1561); nothing (and false) when none is.
lease_ahead_short() {
  local d
  for d in "$(lease_dir "$1")"/.waiting/*/; do
    d=${d%/}
    [[ -f $d/name ]] && lease_is_short "$(lease_field "$d" expect)" || continue
    lease_waiter_ahead "$1" "$d" || continue
    echo "$d"
    return 0
  done
  return 1
}
# lease_short_ok KIND → true when this take may hold the kind's short slots:
# it is short, the kind has some, and no holder is left under the old path.
lease_short_ok() {
  (($(lease_short_slots "$1") > 0 && $(lease_old_live "$1") == 0)) && lease_is_short
}
# lease_behind KIND → one line saying what this waiter waits behind: each
# holder (its worktree, and its time left by its usual time, expect=), the
# waiters ahead of it, any longer ones it went ahead of, and the expected wait:
# the waiters ahead, in rank order, each take the slot that frees first, and
# this one the next (RISA-1516). With a holder or a waiter ahead that records
# no usual time, the wait is unknown. Under load (RISA-1844): with the 1-minute
# load over the cores, each usual time counts as that many times longer (a
# holder past its usual time still has its slowed time left), and a check adds
# the load gate's wait it meets after its turn (lease_load_gate_secs); the line
# then says both.
lease_behind() {
  local kind=$1 dir now d n e s left held="" ahead="" passed=0 known=1 k mine rank i best wait slots after nums
  local slow=100 gate=0 l1 l5 c note=""
  local -a free=() queue=()
  lease_clock
  dir=$(lease_dir "$kind") now=$lease_now slots=$(lease_slots "$kind") after=$(lease_short_after "$kind")
  read -r l1 l5 <<< "$(lease_load_x100)"
  if [[ -n ${l1:-} ]]; then
    c=$(lease_cores)
    ((l1 <= c * 100)) || slow=$((l1 / c))
    [[ $kind != check ]] || gate=$(lease_load_gate_secs "${l5:-}")
  fi
  nums=$(seq 1 "$after") # a load-free slot counts only while held: the load may keep it shut
  ! lease_short_ok "$kind" || nums+=" $(seq $((after + 1)) "$(lease_all_slots "$kind")")" # a short check waits for its own slot too
  for n in $nums; do
    d=$dir/$n
    if [[ ! -d $d ]]; then ((n > slots && n <= after)) || free+=(0); continue; fi
    e=$(lease_field "$d" expect) s=$(lease_field "$d" started)
    [[ $s =~ ^[0-9]+$ ]] || s=$now
    if [[ $e =~ ^[0-9]+$ ]]; then
      left=$((10#$e * slow / 100 - (now - s)))
      ((left > 0)) || left=0
      free+=("$left")
      if ((left > 0 && now - s > 10#$e)); then
        held+="; lease $n, $(lease_field "$d" worktree) (over its usual $(fmt_secs "$e"), $(fmt_secs "$left") left at this load)"
      elif ((left > 0)); then
        held+="; lease $n, $(lease_field "$d" worktree) ($(fmt_secs "$left") left of its usual $(fmt_secs "$e"))"
      else
        held+="; lease $n, $(lease_field "$d" worktree) (over its usual $(fmt_secs "$e"))"
      fi
    else
      known="" free+=(0)
      held+="; lease $n, $(lease_field "$d" worktree) (usual time unknown)"
    fi
  done
  mine=${lease_waiting_key:-0}
  for d in "$dir"/.waiting/*/; do
    d=${d%/}
    [[ -f $d/name && $d != "$lease_waiting" ]] || continue
    e=$(lease_field "$d" expect)
    if lease_waiter_ahead "$kind" "$d"; then
      [[ $e =~ ^[0-9]+$ ]] || known=""
      rank=$(lease_rank "$kind" "$(lease_key "$d")" "$e")
      queue+=("$rank ${e:-0}")
      ahead+=", $(lease_field "$d" worktree)"
      [[ ! $e =~ ^[0-9]+$ ]] || ahead+=" (usual $(fmt_secs "$e"))"
    elif [[ $(lease_field "$d" priority) != 1 && $(lease_field "$d" taking) != 1 ]] && ! lease_priority; then
      k=$(lease_key "$d")
      if [[ -n $k ]] && ((k < mine)) && lease_alive "$d" "$kind"; then passed=$((passed + 1)); fi
    fi
  done
  if [[ -n $known ]]; then
    while read -r _ e; do
      [[ -n ${e:-} ]] || continue
      best=0
      for i in "${!free[@]}"; do if ((free[i] < free[best])); then best=$i; fi; done
      free[best]=$((free[best] + e * slow / 100))
    done < <(printf '%s\n' ${queue[@]+"${queue[@]}"} | sort -n)
    wait=${free[0]:-0}
    for i in "${free[@]}"; do if ((i < wait)); then wait=$i; fi; done
    wait=$((wait + gate))
    ((slow == 100)) || note=", usual times at $((slow / 100)).$(printf '%02d' $((slow % 100)))x for the 1-minute load $((l1 / 100)).$(printf '%02d' $((l1 % 100))) on $c cores"
    ((gate == 0)) || note+=", then $(fmt_secs "$gate") of the load gate after its turn, RISA_LOAD_WAIT"
  fi
  printf 'Waiting behind %s' "${held:+${held#; }}"
  [[ -n $held ]] || printf 'no holder'
  [[ -z $ahead ]] || printf '; then %d waiter(s) ahead: %s' "${#queue[@]}" "${ahead#, }"
  ((passed == 0)) || printf '; ahead of %d longer waiter(s) queued before it (shortest expected first)' "$passed"
  if [[ -n $known ]]; then
    printf '. Expected wait: about %s%s.\n' "$(fmt_secs "$wait")" "${note:+ (${note#, })}"
  else
    printf '. Expected wait: unknown (a holder or a waiter ahead records no usual time).\n'
  fi
}
# lease_group_lease KIND → a live lease of KIND this take's group (lease_group)
# holds, as its directory; nothing (and false) when none does (RISA-1784). One
# whose holder died with a joiner still running is handed to that joiner first
# (lease_take_over), so it is joined rather than a free slot claimed.
lease_group_lease() {
  local dir n d
  [[ -n $lease_group ]] || return 1
  dir=$(lease_dir "$1")
  for n in $(seq 1 "$(lease_all_slots "$1")"); do
    d=$dir/$n
    [[ -f $d/name && $(lease_field "$d" group) == "$lease_group" ]] && lease_live "$d" "$1" || continue
    lease_alive "$d" "$1" || lease_take_over "$1" "$n"
    lease_alive "$d" "$1" || continue
    echo "$d"
    return 0
  done
  return 1
}
# lease_group_waiter KIND → a live waiting mark of this take's group and class
# (priority or not) queued before it (a lower key, the lower pid on a tie), as
# its directory: the waiter this take waits with (RISA-1784).
lease_group_waiter() {
  local d k pid me=${lease_pid:-$$} prio=""
  [[ -n $lease_group && -n $lease_waiting_key ]] || return 1
  ! lease_priority || prio=1
  for d in "$(lease_dir "$1")"/.waiting/*/; do
    d=${d%/}
    [[ -f $d/name && $d != "$lease_waiting" && $(lease_field "$d" group) == "$lease_group" ]] || continue
    [[ $(lease_field "$d" priority) == "$prio" ]] || continue
    k=$(lease_field "$d" order) pid=$(lease_field "$d" pid)
    [[ $k =~ ^[0-9]+$ ]] || continue
    ((k < lease_waiting_key)) || { ((k == lease_waiting_key)) && [[ $pid =~ ^[0-9]+$ ]] && ((pid < me)); } || continue
    lease_alive "$d" "$1" || continue
    echo "$d"
    return 0
  done
  return 1
}
# lease_join KIND DIR LABEL → join lease DIR, which our group holds: record us
# in DIR/joined/<pid> and set lease_path and the rest, lease_joined to that
# file; false when the lease went meanwhile (RISA-1784). A lease handed to us
# meanwhile (its name file names our pid) is ours outright.
lease_join() {
  local d=$2 me=${lease_pid:-$$} j
  j=$d/joined/$me
  if [[ $(lease_field "$d" pid) != "$me" ]]; then
    mkdir "$d/joined" 2>/dev/null || true # never -p: a released lease's directory isn't made again
    mkdir "$j" 2>/dev/null || [[ -d $j ]] || return 1
    lease_my_pstart
    printf 'kind=%s\nworktree=%s\ncheck=%s\npid=%s\ncmd=%s\npstart=%s\nstarted=%s\n' "$1" \
      "${lease_worktree:-$(lease_here)}" "${3//$'\n'/ }" "$me" "${lease_cmd-$(basename "$0")}" \
      "$lease_my_start" "$(date +%s)" 2>/dev/null > "$j/name.tmp.$$" && mv "$j/name.tmp.$$" "$j/name" 2>/dev/null ||
      { rm -rf "$j"; return 1; }
    # Read after our file is in: a holder releasing from now on sees it and
    # hands the lease over (lease_hand_over); one gone already took its name.
    if [[ $(lease_field "$d" pid) == "$me" ]]; then
      lease_joined=""
    elif [[ -d $j && $(lease_field "$d" group) == "$lease_group" ]] && lease_alive "$d" "$1"; then
      lease_joined=$j
    else
      rm -rf "$j"
      return 1
    fi
  fi
  lease_kind=$1 lease_path=$d lease_n=${d##*/} lease_started=$(date +%s) lease_from=$(lease_field "$d" from)
}
# lease_release_lock DIR [KIND] → take the group mutex of lease DIR's group (its
# group=, whatever this process's own) for a hand-over, so no taker of the
# group looks for its lease while the name is moved aside (RISA-1784), and a
# joiner's release waits out a hand-over (RISA-2260); tries for 5 s, then goes
# on without it. A name moved aside for a hand-over still names the group.
# KIND defaults to lease_kind, which a take sets only once it claims or joins,
# so a take's take-over passes it. No group: nothing. A take holding a group
# mutex already (its own, lease_group_lock) takes another group's as a second
# one (lease_group_other, dropped by lease_other_unlock and lease_group_unlock),
# its own group's not again (RISA-2266). Two takes can't each wait for the
# other's: only one take-over of a kind runs at a time (its .takeover mutex),
# and a group mutex is otherwise held only through one round of claims.
lease_group_other=""
lease_release_lock() {
  local g i m own=$lease_group
  g=$(lease_field "$1" group)
  [[ -n $g || ! -f $1/name.released ]] || g=$(grep -m1 '^group=' "$1/name.released" 2>/dev/null) g=${g#group=}
  [[ -n $g ]] || return 0
  if [[ -n $lease_group_held ]]; then
    m=$(lease_group_mutex "${2:-$lease_kind}" "$g")
    [[ $m != "$lease_group_held" && -z $lease_group_other ]] || return 0
    for ((i = 0; i < 100; i++)); do
      lease_mutex_take "$m" && lease_group_other=$m && break
      sleep 0.05
    done
    return 0
  fi
  lease_group=$g
  for ((i = 0; i < 100; i++)); do
    lease_group_lock "${2:-$lease_kind}" && break
    sleep 0.05
  done
  lease_group=$own
  return 0
}
# lease_hand_over DIR SRC KIND → give lease DIR to its first live joiner: its
# name file becomes SRC's (a released or dead holder's record) with the
# joiner's pid, cmd, pstart and check, and the joiner's file goes; a dead
# joiner's file is dropped. False when no live joiner is left (RISA-1784).
# Its caller holds the group mutex, as a joiner's release does, so a joiner
# that released is never handed the lease (RISA-2260).
lease_hand_over() {
  local d=$1 src=$2 j tmp
  for j in "$d"/joined/*/; do
    j=${j%/}
    [[ -f $j/name ]] || continue
    if ! lease_alive "$j" "$3"; then rm -rf "$j"; continue; fi
    tmp=$d/name.tmp.hand.${BASHPID:-$$}
    if { grep -vE '^(pid|cmd|pstart|check)=' "$src" && grep -E '^(pid|cmd|pstart|check)=' "$j/name"; } > "$tmp" 2>/dev/null &&
      { [[ $lease_test_hook != hand:* ]] || lease_test_write_pause "${lease_test_hook#hand:}"; } &&
      [[ -f $j/name ]] && mv -f "$tmp" "$d/name"; then
      rm -rf "$j"
      [[ $src == "$d/name" ]] || rm -f "$src"
      return 0
    fi
    rm -f "$tmp"
  done
  return 1
}

lease_waiting_clear() {
  [[ -n $lease_waiting ]] && rm -rf "$lease_waiting"
  lease_waiting="" lease_waiting_key=""
  lease_group_unlock
  return 0
}

# lease_live DIR KIND → true while lease DIR's holder runs (lease_alive) or a
# taker that joined it does (RISA-1784): a SIGKILLed holder's lease is still
# its worktree's while a joiner runs, until a taker hands it over.
lease_live() {
  local j
  lease_alive "$1" "$2" && return 0
  for j in "$1"/joined/*/; do
    [[ -f $j/name ]] && lease_alive "${j%/}" "$2" && return 0
  done
  return 1
}

# lease_group_lock KIND → take this take's group mutex (<dir>/.group-<group>),
# held from looking for the group's lease and waiter through a claim and its
# name file, so two takers of a group can't both miss each other and take two
# slots (RISA-1784); false while another of the group holds it. One left over
# 30 s by a killed taker is removed and taken in the same call. No group: true.
lease_group_held=""
lease_group_lock() {
  local m
  [[ -n $lease_group ]] || return 0
  [[ -z $lease_group_held ]] || return 0
  m=$(lease_group_mutex "$1" "$lease_group")
  lease_mutex_take "$m" || return 1
  lease_group_held=$m
}
# lease_group_mutex KIND GROUP → GROUP's mutex directory under KIND's.
lease_group_mutex() { echo "$(lease_dir "$1")/.group-${2//[^A-Za-z0-9._-]/_}"; }
# lease_mutex_take DIR → take mutex DIR (_mkdir_excl); one left over 30 s is
# removed and taken in the same call. False while another holds it.
lease_mutex_take() {
  _mkdir_excl "$1" && return 0
  lease_clock
  ((lease_now - $(lease_mtime "$1") > 30)) && rmdir "$1" 2>/dev/null
  _mkdir_excl "$1"
}
# lease_group_unlock → drop the group mutex, if this take holds it, and any
# second one (lease_other_unlock).
lease_group_unlock() {
  lease_other_unlock
  [[ -z $lease_group_held ]] || rmdir "$lease_group_held" 2>/dev/null || true
  lease_group_held=""
}
# lease_other_unlock → drop the second group mutex (lease_release_lock), if held.
lease_other_unlock() {
  [[ -z $lease_group_other ]] || rmdir "$lease_group_other" 2>/dev/null || true
  lease_group_other=""
}

# lease_mine KIND WORKTREE → the live holders and waiters of KIND that are
# WORKTREE's, one lease_line each (nothing when there are none).
lease_mine() {
  local dir d
  dir=$(lease_dir "$1")
  for d in "$dir"/*/ "$dir"/.waiting/*/ "$dir"/.unleased/*/; do
    d=${d%/}
    [[ -d $d && -f $d/name ]] || continue
    if ! lease_live "$d" "$1"; then
      [[ $d == */.waiting/* || $d == */.unleased/* ]] && rm -rf "$d" # a waiter or lease-less check that was killed
      continue
    fi
    [[ $(lease_field "$d" worktree) == "$2" ]] && echo "  $(lease_line "$d")"
  done
  return 0
}

# lease_mine_from KIND WORKTREE → the smallest result-log offset (from) recorded
# by WORKTREE's live leases of KIND and lease-less checks (not its waiters), or
# nothing when none records one (a lease taken before leases recorded it).
lease_mine_from() {
  local dir d f min=""
  dir=$(lease_dir "$1")
  for d in "$dir"/*/ "$dir"/.unleased/*/; do
    d=${d%/}
    [[ -f $d/name ]] && lease_live "$d" "$1" || continue # a killed holder's lease a joiner still runs counts (RISA-1784)
    [[ $(lease_field "$d" worktree) == "$2" ]] || continue
    f=$(lease_field "$d" from)
    [[ $f =~ ^[0-9]+$ ]] || continue
    [[ -n $min ]] && ((min <= f)) || min=$f
  done
  echo "$min"
}

# lease_result_log KIND → the file a finished run of KIND records its result in:
# the check log (check-run.sh) for check, the run log (browser.sh) for browser,
# nothing for any other kind.
lease_result_log() {
  case $1 in
    check) echo "${RISA_CHECK_LOG:-$loops/.check-times.log}" ;;
    browser) echo "${RISA_RUN_LOG:-$loops/.run-log.jsonl}" ;;
  esac
}

# lease_bytes FILE → its size in bytes, or 0.
lease_bytes() { if [[ -f $1 ]]; then wc -c < "$1" | tr -d ' '; else echo 0; fi; }

# lease_results KIND WORKTREE LOG FROM → the results of WORKTREE's runs of KIND
# that LOG gained past byte FROM (all of it if it's shorter now), each as its
# outcome and then its line; FROM "last" gives the last one recorded at all.
lease_results() {
  local kind=$1 wt=$2 log=$3 from=$4 lines
  [[ -f $log ]] || return 0
  if [[ $from == last ]]; then lines=$(tail -n 2000 "$log")
  elif (($(lease_bytes "$log") < from)); then lines=$(cat "$log")
  else lines=$(tail -c +"$((from + 1))" "$log"); fi
  case $kind in
    check)
      lines=$(awk -F '\t' -v wt="$wt" -v m="$(basename "$main")" '$2 == wt || (wt == "main" && $2 == m)' <<< "$lines")
      [[ $from == last ]] && lines=$(tail -n 1 <<< "$lines")
      [[ -n $lines ]] || return 0
      awk -F '\t' '{
        if ($9 == 0) o = "passed"
        else if ($9 == 124) o = "stopped at its " ($16 == "" ? "limit" : $16) " (a hang)"
        else if ($9 == 125) o = "a time breach (its tests passed)"
        else o = "failed (exit " $9 ")"
        o = o ": the " $4 " check \"" $5 "\", " $6 " s, started " $1
        if ($13 != "") o = o "; step " $13
        if ($14 != "") o = o "; failed: " $14
        if ($15 != "") o = o "; flaky: " $15
        line = $0; gsub(/\t/, " | ", line)
        print "  " o; print "    " line
      }' <<< "$lines"
      ;;
    browser)
      lines=$(grep -F '"kind":"browser"' <<< "$lines" | grep -F "\"worktree\":\"$wt\"")
      [[ $from == last ]] && lines=$(tail -n 1 <<< "$lines")
      [[ -n $lines ]] || return 0
      while IFS= read -r line; do
        printf '  %s: %s\n    %s\n' "$(sed -n 's/.*"check":"\([^"]*\)".*/\1/p' <<< "$line")" \
          "$(sed -n 's/.*"result":"\([^"]*\)".*/\1/p' <<< "$line")" "$line"
      done <<< "$lines"
      ;;
  esac
}

# lease_wait KIND WORKTREE TIMEOUT → return once no live holder or waiter of
# KIND is WORKTREE's (0), or 75 after TIMEOUT seconds while one still is.
# For check and browser, a wait that saw the run and outlived it prints the
# results the run recorded since its lease was taken (the lease's from; since
# the wait began when no lease records one), so a wait begun or restarted
# mid-suite still sees the suite's earlier checks (RISA-1042), and the turn it
# wakes has something to act on; or says none was recorded and returns 1: the
# run died before recording one, so rerun it (RISA-1034). A browser wait whose
# results hold a failure (fail, timeout) returns 1 too. With no run to wait
# for, it prints the last result recorded, if any, and returns 0.
lease_wait() {
  local kind=$1 wt=$2 timeout=$3 poll waited=0 mine announced="" log from=0 leased="" results t0
  poll=$(lease_poll "$kind") # (waited: wall milliseconds since t0, lease_poll_sleep)
  lease_start_ms
  log=$(lease_result_log "$kind")
  [[ -z $log ]] || from=$(lease_bytes "$log")
  while :; do
    mine=$(lease_mine "$kind" "$wt")
    if [[ -z $mine ]]; then
      if [[ -z $announced ]]; then
        echo "$wt holds no $kind lease."
        [[ -z $log ]] || results=$(lease_results "$kind" "$wt" "$log" last)
        [[ -z ${results:-} ]] || printf '%s\n%s\n' "Its last $kind result, in $log:" "$results"
        return 0
      fi
      echo "$wt's $kind is done (waited $(fmt_secs $((waited / 1000))))."
      [[ -n $log ]] || return 0
      results=$(lease_results "$kind" "$wt" "$log" "${leased:-$from}")
      if [[ -z $results ]]; then
        echo "the $kind ended with no result recorded: rerun it" >&2
        return 1
      fi
      printf '%s\n%s\n' "Its result, in $log:" "$results"
      if [[ $kind == browser ]] && grep -Eq '^  [^ ].*: (fail|timeout)$' <<< "$results"; then return 1; fi
      return 0
    fi
    [[ -n $leased || -z $log ]] || leased=$(lease_mine_from "$kind" "$wt")
    # Each heading goes out with its holders in one write, so a reader never
    # sees the heading without them (RISA-1026).
    if [[ -z $announced ]]; then
      printf '%s\n%s\n' "Waiting (up to $(fmt_secs "$timeout")) for $wt's $kind:" "$mine"
      announced=1
    fi
    if ! lease_poll_sleep "$poll" $((timeout * 1000)) "$t0"; then
      printf '%s\n%s\n' "Gave up after $(fmt_secs $((waited / 1000))): $wt's $kind is still running:" "$mine" >&2
      return 75
    fi
  done
}

# lease_take KIND LABEL [WAIT] → hold a lease of KIND, waiting while all are
# taken (up to WAIT seconds, else the kind's default). Returns 75 on giving up.
# The caller releases it (lease_release, from an EXIT trap). Waiters take in
# queue order (RISA-1449): each marks itself before its first try, and a taker
# with a live waiter ahead of it (lease_ahead) takes no slot, freed or not, so
# the front waiter takes the next one whatever its poll's phase. A short take
# (lease_short_ok) may also take the kind's short slots, after the shared ones,
# when no short waiter is ahead of it (lease_ahead_short; RISA-1561).
lease_take() {
  local kind=$1 label=$2 wait_max=${3:-} dir slots poll n free old waited=0 announced="" ahead="" yielded="" prio_ahead=""
  local all short="" sahead="" sfree after loadfree efree t0 joining="" g key
  lease_start_ms # (waited: wall milliseconds since t0, lease_poll_sleep)
  lease_valid_kind "$kind" || { echo "lease: not a kind: $kind" >&2; return 64; }
  if [[ ${RISA_LEASES:-} == off ]]; then
    lease_kind=$kind lease_path="" lease_n=0
    return 0
  fi
  if [[ $kind == check && ${RISA_LEASE_NO_TESTS:-} == 1 ]]; then
    lease_kind=$kind lease_path="" lease_n=0
    echo "The check runs no test files: it takes no check lease (RISA-2939)." >&2
    lease_unleased_mark "$kind" "$label"
    return 0
  fi
  dir=$(lease_dir "$kind") slots=$(lease_slots "$kind") poll=$(lease_poll "$kind")
  [[ -n $wait_max ]] || wait_max=$(lease_wait_max "$kind")
  after=$(lease_short_after "$kind")
  all=$((after + $(lease_short_slots "$kind")))
  [[ -d $dir ]] || mkdir -p "$dir"
  lease_joined=""
  lease_group=${lease_worktree:+worktree:$lease_worktree}
  lease_waiting_key=""
  lease_waiting_mark "$kind" "$label" 1
  while :; do
    # One taker per worktree (RISA-1784, see the top): a lease our group holds
    # is joined; an earlier waiter of our group is waited with, our own mark
    # dropped (its key kept, should that waiter go without a lease). All of it,
    # through any claim below, under the group's mutex (lease_waiting_clear and
    # the end of the claims drop it); while another of the group holds it, a
    # short pause, then the round again.
    if ! lease_group_lock "$kind"; then
      if ! lease_poll_sleep 0.05 $((wait_max * 1000)) "$t0"; then
        echo "Gave up after $(fmt_secs $((waited / 1000))) waiting for a $kind lease (the limit: --wait, else $(lease_var "$kind" WAIT)); another take of its worktree held the group's lock." >&2
        lease_waiting_clear
        return 75
      fi
      continue
    fi
    if g=$(lease_group_lease "$kind") && lease_join "$kind" "$g" "$label"; then
      lease_waiting_clear
      echo "$(lease_field "$g" worktree) already holds $kind lease $lease_n: joined it rather than take another slot." >&2
      return 0
    fi
    if [[ -z $joining ]] && g=$(lease_group_waiter "$kind"); then
      joining=$g key=$lease_waiting_key
      lease_waiting_clear
      lease_waiting_key=$key
      echo "$(lease_field "$g" worktree) already waits for a $kind lease: waiting with it rather than queue again." >&2
    fi
    if [[ -n $joining ]]; then
      lease_group_unlock
      if [[ -f $joining/name ]] && lease_alive "$joining" "$kind"; then
        if ((waited >= wait_max * 1000)); then
          echo "Gave up after $(fmt_secs $((waited / 1000))) waiting for a $kind lease (the limit: --wait, else $(lease_var "$kind" WAIT))." >&2
          return 75
        fi
        lease_wait_beat "$kind" $((waited / 1000))
        lease_poll_sleep "$poll" $((wait_max * 1000)) "$t0" || true # past the limit: the next round gives up
        continue
      fi
      # It took a lease (joined next round) or went without one: queue again by our own key.
      joining=""
      if [[ -n $announced ]]; then lease_waiting_mark "$kind" "$label"; else lease_waiting_mark "$kind" "$label" 1; fi
      continue
    fi
    # A waiter ahead in the queue (a landing's check ahead of a slice check,
    # else an earlier one of the same class) takes the next slot: this taker
    # takes none this round, freed or not.
    ahead=$(lease_ahead "$kind") || ahead=""
    prio_ahead=""
    [[ -z $ahead || $(lease_field "$ahead" priority) != 1 ]] || prio_ahead=1
    # Holders still under the old path (the move, see the top) count against
    # the limit; taking then goes under a short mutex, so two takers here can't
    # both fill the last free place.
    old=$(lease_old_live "$kind")
    if [[ -z $ahead ]] && ((old > 0)); then
      if lease_take_counted "$kind" "$label" "$slots" "$old"; then
        lease_waiting_clear
        [[ -n $announced ]] && echo "Took $kind lease $lease_n of $slots after waiting $(fmt_secs $((waited / 1000)))." >&2
        return 0
      fi
    fi
    [[ -n $ahead ]] || ((old > 0)) || for ((n = 1; n <= slots; n++)); do # (with old holders, only the counted take)
      if lease_claim "$kind" "$dir" "$n" && lease_write "$label"; then
        lease_waiting_clear
        if [[ -n $announced ]]; then
          echo "Took $kind lease $n of $slots after waiting $(fmt_secs $((waited / 1000)))." >&2
        else
          ${lease_say:-:} "Took $kind lease $n of $slots."
        fi
        return 0
      fi
    done
    # A check with the shared slots taken takes a load-free one while the load
    # leaves half the cores free (RISA-1614), by the queue as a shared one.
    loadfree=""
    if [[ -z $ahead ]] && ((after > slots && old == 0)) && lease_load_free; then
      loadfree=1
      for ((n = slots + 1; n <= after; n++)); do
        if lease_claim "$kind" "$dir" "$n" && lease_write "$label"; then
          lease_waiting_clear
          echo "The $slots shared $kind leases are taken and the 1-minute load leaves $(lease_free_cores) of $(lease_cores) cores free: took load-free $kind slot $n${announced:+, after waiting $(fmt_secs $((waited / 1000)))}." >&2
          return 0
        fi
      done
    fi
    # A short check with the shared slots taken (or queued for) takes one of
    # its own, unless a short waiter is ahead of it; a long one never does.
    short="" sahead=""
    if ((all > after)) && lease_short_ok "$kind"; then
      short=1
      sahead=$(lease_ahead_short "$kind") || sahead=""
      [[ -n $sahead ]] || for ((n = after + 1; n <= all; n++)); do
        if lease_claim "$kind" "$dir" "$n" && lease_write "$label"; then
          lease_waiting_clear
          echo "The $slots shared $kind leases are taken or queued for; as a short check (usual $(fmt_secs "$(lease_expect)"), under $(fmt_secs "$(lease_short_max)")), took $kind lease $n, the short checks' own${announced:+, after waiting $(fmt_secs $((waited / 1000)))}." >&2
          return 0
        fi
      done
    fi
    lease_group_unlock # the claims are done this round
    for ((n = 1; n <= all; n++)); do
      lease_alive "$dir/$n" "$kind" || lease_take_over "$kind" "$n"
    done
    free="" sfree=""
    for ((n = 1; n <= slots; n++)); do [[ -d $dir/$n ]] || free=1; done
    if ((old > 0 && $(lease_held "$kind") + old >= slots)); then free=""; fi
    [[ -n $free && -z $ahead ]] && continue # one was just freed: take it at once
    efree=""
    if [[ -n $loadfree ]]; then
      for ((n = slots + 1; n <= after; n++)); do [[ -d $dir/$n ]] || efree=1; done
      [[ -n $efree ]] && continue # a load-free one was just freed
    fi
    if [[ -n $short ]]; then
      for ((n = after + 1; n <= all; n++)); do [[ -d $dir/$n ]] || sfree=1; done
      [[ -n $sfree && -z $sahead ]] && continue # the short checks' own was just freed
    fi
    if [[ -z $announced ]]; then
      lease_waiting_mark "$kind" "$label" # in the queue now: a later taker yields to it
      if [[ -n $free && -n $prio_ahead ]]; then
        echo "A $kind lease is free, but a landing's check waits for it; waiting behind it (up to $(fmt_secs "$wait_max")):" >&2
      elif [[ -n $free ]]; then
        echo "A $kind lease is free, but an earlier waiter is ahead in the queue; waiting behind it (up to $(fmt_secs "$wait_max")):" >&2
      elif lease_priority; then
        echo "All $slots $kind leases are taken; waiting as a landing's check, ahead of slice checks (up to $(fmt_secs "$wait_max")):" >&2
      elif [[ -n $short ]]; then
        echo "All $slots $kind leases are taken, and the $((all - after)) kept for short checks too; waiting as a short check (up to $(fmt_secs "$wait_max")):" >&2
      else
        echo "All $slots $kind leases are taken; waiting (up to $(fmt_secs "$wait_max")):" >&2
      fi
      lease_list "$kind" >&2
      lease_list_old "$kind" >&2
      lease_behind "$kind" >&2
      announced=1
    fi
    if [[ -n $prio_ahead && -z $yielded ]]; then
      echo "Yielding to a landing's check: $(lease_line "$ahead")" >&2
      yielded=1
    fi
    lease_clock
    waited=$((lease_now_ms - t0))
    if ((waited >= wait_max * 1000)); then
      echo "Gave up after $(fmt_secs $((waited / 1000))) waiting for a $kind lease (the limit: --wait, else $(lease_var "$kind" WAIT)). Holders:" >&2
      lease_list "$kind" >&2
      lease_waiting_clear
      return 75
    fi
    lease_wait_beat "$kind" $((waited / 1000))
    lease_poll_sleep "$poll" $((wait_max * 1000)) "$t0" || true # past the limit: the next round gives up
  done
}

# lease_wait_beat KIND WAITED → inside a check (RISA_CHECK_STATE, check-run.sh),
# write "<pid> <kind> <seconds waited>" to its lease-wait file at each poll of a
# queued take: check-run counts a change there as output, so time queued for a
# lease isn't silence (RISA-1209). It advances only while the take polls, and
# the take gives up at its wait limit, so a step stuck past the take is still
# caught.
lease_wait_beat() {
  local f
  [[ -n ${RISA_CHECK_STATE:-} && -d $RISA_CHECK_STATE ]] || return 0
  f=$RISA_CHECK_STATE/lease-wait
  printf '%s %s %s\n' "${lease_pid:-$$}" "$1" "$2" > "$f.$$" 2>/dev/null && mv -f "$f.$$" "$f" 2>/dev/null
  return 0
}

# lease_unleased_mark KIND LABEL → a lease-less take's record (RISA-2949): a
# holder's name file in <dir>/.unleased/<pid>/, with the result log's size as
# its from, for `lease wait` (lease_mine, lease_mine_from); lease_release clears it.
lease_unleased=""
lease_unleased_mark() {
  local d log
  d=$(lease_dir "$1")/.unleased/${lease_pid:-$$}
  mkdir -p "$d" 2>/dev/null || return 0
  log=$(lease_result_log "$1")
  lease_clock
  lease_my_pstart
  {
    printf 'kind=%s\nworktree=%s\ncheck=%s\npid=%s\ncmd=%s\npstart=%s\nstarted=%s\n' "$1" \
      "${lease_worktree:-$(lease_here)}" "${2//$'\n'/ } (no lease: no test files)" "${lease_pid:-$$}" \
      "${lease_cmd-$(basename "$0")}" "$lease_my_start" "$lease_now"
    [[ -z $log ]] || printf 'from=%s\n' "$(lease_bytes "$log")"
  } 2>/dev/null > "$d/name.tmp.$$" && mv "$d/name.tmp.$$" "$d/name" 2>/dev/null || { rm -rf "$d"; return 0; }
  lease_unleased=$d
}

# lease_release → drop the lease this process took, synchronously, unless it
# was taken over (its name file names another pid). A lease whose name file
# is missing is still ours: we made the directory and nobody else has written
# one since. Safe to call twice, from an EXIT trap, and under errexit.
lease_release() {
  local p=$lease_path n=$lease_n owner j=$lease_joined
  lease_waiting_clear
  [[ -z $lease_unleased ]] || rm -rf "$lease_unleased"
  lease_unleased=""
  [[ -n $p ]] || return 0
  # A joiner released from another process (release --pid P) has no
  # lease_joined: its record is found by its pid (RISA-1784).
  [[ -n $j || ! -d $p/joined/${lease_pid:-$$} ]] || j=$p/joined/${lease_pid:-$$}
  lease_path="" lease_n="" lease_joined=""
  # A joiner (RISA-1784) leaves the lease to its holder, unless it was handed to it meanwhile:
  # its file goes and the owner is read under the group mutex, so a hand-over
  # under way finishes first and one after it finds no joiner (RISA-2260).
  if [[ -n $j ]]; then
    lease_release_lock "$p"
    rm -rf "$j"
    owner=$(lease_field "$p" pid)
    if [[ $owner != "${lease_pid:-$$}" ]]; then
      lease_group_unlock
      ${lease_say:-:} "Left $lease_kind lease $n to its holder."
      return 0
    fi
  fi
  owner=$(lease_field "$p" pid)
  if [[ -d $p && (-z $owner || $owner == "${lease_pid:-$$}") ]]; then
    # A live taker that joined it gets it; the name moved aside first, so one
    # joining from now on finds no holder and takes its own way.
    # All of it, from the look for joiners through the delete, under the
    # group's mutex (lease_release_lock), as a take's look for its group's
    # lease and its join are: one joining between the look and the delete
    # would lose its live lease (RISA-2259).
    [[ ! -f $p/name ]] || lease_release_lock "$p"
    if [[ -d $p/joined && -f $p/name ]] && mv -f "$p/name" "$p/name.released" 2>/dev/null &&
      { [[ $lease_test_hook != release:* ]] || lease_test_write_pause "${lease_test_hook#release:}"; } &&
      lease_hand_over "$p" "$p/name.released" "$lease_kind"; then
      lease_group_unlock
      ${lease_say:-:} "Handed $lease_kind lease $n to a taker that joined it."
      return 0
    fi
    [[ $lease_test_hook != drop:* ]] || lease_test_write_pause "${lease_test_hook#drop:}"
    rm -rf "$p" || rm -rf "$p" || true
    lease_group_unlock
    ${lease_say:-:} "Released $lease_kind lease $n."
  fi
  return 0
}

# lease_kill_tree PID → TERM PID and everything under it: its children listed
# first, PID signalled next, then each listed child's tree. Children first let a
# shell in the tree reap its killed foreground child before its own TERM came,
# and print "Terminated: 15" on stderr under load (RISA-1222, as RISA-1221 in
# browser.sh).
lease_kill_tree() {
  local c kids
  kids=$(pgrep -P "$1" 2>/dev/null || true)
  kill -TERM "$1" 2>/dev/null || true
  for c in $kids; do lease_kill_tree "$c"; done
}

lease_usage() { sed -n '2,15p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

lease_main() {
  set -euo pipefail
  local cmd=${1:-help} kind="" wait="" label="" pid="" watch="" num="" child="" rc worktree="" timeout=160
  (($#)) && shift
  case $cmd in
    take | release | run | hold | wait)
      kind=${1:-}
      lease_valid_kind "$kind" || die "lease $cmd: give a kind (browser, check, …)"
      shift
      ;;
  esac
  while (($#)); do
    case $1 in
      --wait) wait=${2:?--wait S}; shift 2 ;;
      --label) label=${2:?--label L}; shift 2 ;;
      --pid) pid=${2:?--pid P}; shift 2 ;;
      --watch) watch=${2:?--watch P}; shift 2 ;;
      --worktree) [[ $cmd =~ ^(wait|take|run|hold)$ ]] || die "lease $cmd: unknown argument $1"; worktree=${2:?--worktree W}; shift 2 ;;
      --timeout) [[ $cmd == wait ]] || die "lease $cmd: unknown argument $1"; timeout=${2:?--timeout S}; shift 2 ;;
      --) shift; break ;;
      [0-9]*) [[ $cmd == release ]] || die "lease $cmd: unexpected $1"; num=$1; shift ;;
      *) [[ $cmd == holders ]] || die "lease $cmd: unknown argument $1"; break ;;
    esac
  done
  [[ -z $wait || $wait =~ ^[0-9]+$ ]] || die "lease: --wait takes whole seconds"
  [[ $timeout =~ ^[0-9]+$ ]] || die "lease: --timeout takes whole seconds"
  [[ $cmd == wait || -z $worktree ]] || lease_worktree=$worktree # the take's group (RISA-1784)
  case $cmd in
    take)
      lease_pid=${pid:-$PPID}
      # A string from the holder's command (its program), so a reused pid isn't it.
      # From `command`, which lease_alive reads: Linux's `comm` is the main thread's
      # name, cut to 15 characters, and needn't appear in the command line.
      # One ps reads it and the start time the lease records (lease_my_start).
      lease_pinfo "$lease_pid"
      lease_cmd=$lease_pinfo_prog lease_my_pid=$lease_pid lease_my_start=$lease_pinfo_start
      lease_take "$kind" "${label:-pid $lease_pid}" "$wait" || exit
      echo "$lease_path"
      ;;
    release)
      local dir n
      lease_pid=${pid:-$PPID} lease_kind=$kind
      dir=$(lease_dir "$kind")
      for n in ${num:-$(seq 1 "$(lease_all_slots "$kind")")}; do
        lease_path=$dir/$n lease_n=$n
        lease_release
      done
      ;;
    run)
      (($#)) || die "lease run: give a command after --"
      trap lease_release EXIT
      trap '[[ -n $child ]] && lease_kill_tree "$child"; exit 143' TERM
      trap '[[ -n $child ]] && lease_kill_tree "$child"; exit 130' INT
      lease_take "$kind" "${label:-$*}" "$wait" || exit
      unset RISA_LEASE_PRIORITY RISA_LEASE_EXPECT RISA_LEASE_NO_TESTS # the command's own leases take no priority, nor its time, nor its no-tests pass
      "$@" <&0 &
      child=$!
      set +e
      wait "$child"
      rc=$?
      set -e
      child=""
      exit "$rc"
      ;;
    hold)
      trap lease_release EXIT
      trap 'exit 143' TERM
      trap 'exit 130' INT
      lease_take "$kind" "${label:-hold}" "$wait" || exit
      echo "lease $lease_n ${lease_path:-(off)}"
      while :; do
        if [[ -n $watch ]] && ! kill -0 "$watch" 2>/dev/null; then break; fi
        read -r -t 1 _ && continue
        rc=$?
        ((rc > 128)) || break # EOF: whoever started us is gone or done
      done
      ;;
    holders) lease_holders "$@" ;;
    wait)
      (($# == 0)) || die "lease wait: unexpected $1"
      lease_wait "$kind" "${worktree:-$(lease_here)}" "$timeout" || exit
      ;;
    help | -h | --help) lease_usage ;;
    *) lease_usage >&2; exit 64 ;;
  esac
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then lease_main "$@"; fi
