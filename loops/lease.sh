#!/usr/bin/env bash
# Machine-wide leases: at most N holders of a kind at once, across every worktree.
#
#   lease.sh take <kind> [--wait S] [--label L] [--pid P]   take one for process P (default: the caller),
#                                                           print its directory, and exit
#   lease.sh release <kind> [N] [--pid P]                   release lease N, or every one P holds
#   lease.sh give <kind> N --pid P                          give back P's lease N while P runs on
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
# (check: 1800 s; commands/browser.sh's take inside a check, RISA_CHECK_STATE set:
# 3600 s, RISA-1710); giving up exits 75. Waiters poll every RISA_<KIND>_POLL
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
# landing's or a wave gate's check (landing/land.sh's typecheck, prd.sh check on a prd/
# or hotfix/ branch). Its waiting mark records priority=1, and while a live one
# waits, every other taker of the kind yields: it takes no freed slot, so the
# landing's check takes it. Once no landing waits, the others take slots in
# their queue order. `run` drops the variable for its command.
#
# Shortest expected first (RISA-1516, RISA-4040): a take with RISA_LEASE_EXPECT=<seconds>
# is one expected to hold its lease that long (prd.sh check sets it from the
# check log's usual time, check-budget.ts --expect). Its waiting mark and its
# lease record expect=. Each class's waiters go shortest expected first (none
# recorded: RISA_<KIND>_EXPECT, else 600 s; a tie in queue order), up to an age
# bound: a waiter that has waited RISA_LEASE_PASS seconds (default 600) goes
# ahead of every younger one, the aged ones in queue order, so no waiter is
# passed by one queued more than that after it and none starves. The old rank
# (queue time plus the expected time, at most 300 s) put a 4-minute quick
# check behind seven long ones for 20 minutes; the 2-lease, 9-waiter case
# simulated (RISA-4040): total wait 133m05s to 121m55s, the quick check's
# 20m20s to 1m50s. With no expect anywhere (every kind but check) that is the
# plain queue order. A waiter prints what it waits behind (the holders, each
# with its time left by its usual time, and the waiters ahead), its place in
# the queue and the expected
# wait, counting usual times slowed a little by a load over the cores (RISA-1844,
# RISA-3877; lease_slow_x100_to). `run`
# drops the variable for its command, as the priority one.
# A long wait re-estimates itself (RISA-3508): once a waiter has waited its
# expected wait plus 60 s (at most RISA_LEASE_REESTIMATE), and then every
# RISA_LEASE_REESTIMATE seconds (default 300), it says it is still waiting,
# with the last estimate, and prints the holders and a fresh estimate. An
# unknown first estimate is never re-estimated.
#
# A claim checks the queue again once made (RISA-3706): a waiter that marked
# itself between a take's look at the queue and its claim (a landing's check,
# say) is ahead of it still, so the take gives the slot back and waits. One
# that marks itself after the claim queued after it: the slot is the take's.
#
# A queued take meets no load gate (RISA-2611): `run` gives its command
# RISA_LEASE_QUEUED=1 when the take waited in the queue, and check-run.sh then
# skips the load gate's wait: the slot it took was freed by another check, so it
# adds no load, and a gate waited inside the lease only held the slot idle (a
# slice check once queued 8m23s, then waited 106 s for the load while holding
# its lease; 8 slice checks on 2 leases each paid their gate in turn).
#
# One taker per worktree (RISA-1784): a take that names its worktree
# (--worktree, or lease_worktree from a sourcing caller as commands/browser.sh) records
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
# Load runs leave a shared slot (RISA-2611): `risa lease run` (lease-run.sh) sets
# lease_load_run, and its waiting mark and lease record load=1. Load runs hold at
# most all but one of a kind's shared slots (two `--expect 900` runs once held
# both check leases for half an hour while slice checks queued); with one shared
# slot there is no such limit. A load run over it takes no shared slot and yields
# its place: the checks queued after it don't count it ahead (lease_waiter_ahead),
# and it waits on, saying why in one line, until a load run ends. Load runs count
# and claim one at a time (<dir>/.load-run, lease_load_may), so two can't both
# take the last place; one a killed load run left is taken over at once, and a
# take's tries for it end at its own limit (RISA-3893). No running load run is stopped, and the load-free and
# short slots go to load runs as to any take.
#
# Standing in for a load run (RISA-3923): one load run still leaves every check
# the other shared slot (two slice checks once waited 14 minutes each behind one
# that way, the load under the gate they would have met). So a check that is no
# load run may also take a load-free slot while the 1-minute load is at most the
# light load gate's limit (lease_light_x100_to), for as many of them as live load
# runs hold shared slots, each check in a load-free slot counting as one
# (lease_stand_ins_to). Such takes count and claim one at a time (<dir>/.stand-in,
# lease_stand_in_may), so two can't both stand in for one load run; the taker says
# so in its line. Past that count, and for load runs, the half-the-cores rule stays.
#
# Quiet runs (RISA-4065): `risa lease run --quiet` (lease-run.sh) is a timing
# run that wants a quiet machine. It marks itself in <dir>/.quiet/<pid>/ (a name
# file as a waiter's) before its take, and while that mark's holder lives every
# other take of the kind takes no slot (shared, load-free or short) and waits
# behind it, as behind a landing's check (lease_quiet_ahead_to); a landing's
# check, a take its command makes (RISA_LEASE_QUIET_RUN names its pid) and a
# check of no tests pass it, and no running holder is stopped; two quiet runs
# take turns, the earlier mark first (RISA-4067). The hold stands only while
# the 1-minute load is within the mark's near bound (its `near`, twice the quiet
# bound by default) or its command runs (a `running` file), so a load that
# never nears the bound holds no check off for the whole ceiling (RISA-4073). The quiet run's
# own take yields to no ordinary waiter (lease_waiter_ahead), so the slots its
# hold frees go to it. A timing pass once polled 3 h for a 1-minute load of 4 while
# other loops' checks kept the load at 4.4-143.
#
# Short checks' own slot (RISA-1561): a take whose expected time is under
# RISA_LEASE_SHORT (default 180 s) may also take one of RISA_<KIND>_SHORT_SLOTS
# more slots (check: default 1; else 0), numbered after the shared and
# load-free ones, so a quick check needn't wait behind long holders; a long take
# never does. Short waiters take it in their own queue order (lease_ahead_short),
# and a short check says when it takes it.
#
# A check with no tests (RISA-2939): a check take with RISA_LEASE_NO_TESTS=1 in
# its environment (commands/arms-checkout.ts sets it when check-hook.sh --files counts no
# test files: a Markdown-only diff, or one the selection runs no tests for)
# takes no lease and waits for none, saying so in one line: its typecheck, lint
# and format are no full check's load, and a docs slice once queued 1m55s behind
# full checks for a check of no tests. It leaves a holder's name file in
# <dir>/.unleased/<pid>/ while it runs (its from too), cleared at its release,
# so `lease wait` waits for it and prints its result, not an older one
# (RISA-2949); it counts against no limit and queues no taker. `run` drops the
# variable for its command, as the priority one.
#
# Giving a lease back mid-run (RISA-3674): `run` hands its command the lease it
# holds as RISA_LEASE_HELD ("<kind> <N> <pid>", the pid its own; none when it
# holds none or joined another's), and `give <kind> N --pid P` frees lease N
# while P runs on: P's name file moves to <dir>/.unleased/P/ (counted against
# no limit, as a check with no tests, so `lease wait` still waits for P and
# reads its result from the same offset), then the lease is released as P's,
# going to a joiner or the queue. Nothing is given unless lease N is P's (exit
# 1). `run`'s exit clears that record. A slice check waiting on CI's unit tier
# (check-tooling.ts's wideStep) gives its check lease back for the wait, so the
# slot isn't idle while other checks queue.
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
# old commands/browser.sh can't see the new directory, so the limit holds only once
# every worktree has run `sync`. Drop this once nothing uses the old path.
#
# Source it for the functions (commands/browser.sh does): lease_take, lease_write,
# lease_release, lease_holders. Node callers in the core use checks/lease.ts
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
# shellcheck source=shared/lib.sh
if ! declare -F _mkdir_excl >/dev/null; then
  lib_base_only=1
  # This file's folder by its name (no dirname start, RISA-3616).
  if [[ ${BASH_SOURCE[0]} == */* ]]; then _lsrc=${BASH_SOURCE[0]%/*}; else _lsrc=.; fi
  source "${_lsrc:-/}/shared/lib.sh"
  unset lib_base_only _lsrc
fi

# The lease this process holds (lease_take sets them; lease_release clears them).
# Callers may set lease_worktree, lease_pid and lease_cmd before taking, and
# lease_say to a function for chatter (commands/browser.sh: vsay).
lease_path="" lease_n="" lease_kind="" lease_started="" lease_from=""
# The take's group (RISA-1784), and our join file when we joined another's lease.
lease_group="" lease_joined=""
# 1 when this take is a load run (lease-run.sh sets it after sourcing; RISA-2611).
lease_load_run=""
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
# The _to forms (RISA-3575): X_to OUT … sets the variable OUT (printf -v) to
# what X prints, so a take, a release, a poll or `holders` forks no $(…) for
# lease.sh's own helpers (a take and release once cost about 120 ms of CPU, a
# poll 35 ms, mostly forks). The printing forms stay for sourcing callers
# (commands/browser.sh, lease-run.sh, tidy) and tests. A _to function's locals
# start with _l, so the caller's OUT is never one of them.
lease_var_to() {
  local _lk=$2
  if ((BASH_VERSINFO[0] >= 4)); then _lk=${_lk^^}; else _lk=$(tr '[:lower:]' '[:upper:]' <<< "$_lk"); fi
  printf -v "$1" 'RISA_%s_%s' "${_lk//-/_}" "$3"
}
lease_var() {
  local v
  lease_var_to v "$1" "$2"
  echo "$v"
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
lease_env_to() {
  local _ln
  lease_var_to _ln "$2" "$3"
  printf -v "$1" '%s' "${!_ln:-$4}"
}
lease_env() {
  local v
  lease_env_to v "$@"
  echo "$v"
}

lease_root() { echo "${RISA_LEASE_ROOT:-$loops/.lease}"; }

# lease_dir KIND → the directory its leases live in.
# tidy's removeLease redefines lease_dir before its lease_take_over, which reads
# it so; every other path reads lease_dir_to.
lease_dir_to() {
  if [[ $2 == browser && -n ${RISA_BROWSER_LEASES:-} ]]; then
    printf -v "$1" '%s' "$RISA_BROWSER_LEASES"
  else
    printf -v "$1" '%s/%s' "${RISA_LEASE_ROOT:-$loops/.lease}" "$2"
  fi
}
lease_dir() {
  local v
  lease_dir_to v "$1"
  echo "$v"
}

# lease_old_dir KIND → the browser kind's old directory (.loops/.browser), whose
# live holders still count (see the top); nothing for other kinds, or when the
# leases were moved (tests) and RISA_BROWSER_OLD_LEASES isn't set.
lease_old_dir_to() {
  printf -v "$1" '%s' ""
  [[ $2 == browser ]] || return 0
  if [[ -n ${RISA_BROWSER_OLD_LEASES:-} ]]; then
    printf -v "$1" '%s' "$RISA_BROWSER_OLD_LEASES"
  elif [[ -z ${RISA_LEASE_ROOT:-}${RISA_BROWSER_LEASES:-} ]]; then
    printf -v "$1" '%s' "$loops/.browser"
  fi
  return 0
}

# lease_old_live KIND → how many live holders the old directory has.
lease_old_live_to() {
  local _ldir _ld _ln _lcount=0
  lease_old_dir_to _ldir "$2"
  if [[ -n $_ldir && -d $_ldir ]]; then
    for _ld in "$_ldir"/*/; do
      _ln=${_ld%/} _ln=${_ln##*/}
      [[ -d $_ld && $_ln =~ ^[0-9]+$ ]] || continue
      ! lease_alive "${_ld%/}" "$2" || _lcount=$((_lcount + 1))
    done
  fi
  printf -v "$1" '%d' "$_lcount"
}

# lease_held KIND → how many of the kind's shared lease directories exist (live
# or not); the load-free and short checks' slots aren't counted.
lease_held_to() {
  local _ld _ln _lcount=0 _lslots _ldir
  lease_slots_to _lslots "$2"
  lease_dir_to _ldir "$2"
  for _ld in "$_ldir"/*/; do
    _ln=${_ld%/} _ln=${_ln##*/}
    [[ -d $_ld && $_ln =~ ^[0-9]+$ ]] && ((_ln <= _lslots)) && _lcount=$((_lcount + 1))
  done
  printf -v "$1" '%d' "$_lcount"
}

lease_slots_to() {
  local _ld=1
  case $2 in browser) _ld=2 ;; check) _ld=2 ;; esac
  lease_env_to "$1" "$2" SLOTS "$_ld"
}
lease_slots() {
  local v
  lease_slots_to v "$1"
  echo "$v"
}
# lease_extra_slots KIND → the load-free slots after the shared ones
# (RISA-1614): for check, RISA_CHECK_SLOTS_MAX (default 4, never below the
# shared ones) less the shared ones; 0 for every other kind, and under a test's
# RISA_LEASE_ROOT unless RISA_LEASE_LOAD stubs the load.
lease_extra_slots_to() {
  local _lslots _lmax
  if [[ $2 != check || (-n ${RISA_LEASE_ROOT:-} && -z ${RISA_LEASE_LOAD:-}) ]]; then printf -v "$1" 0; return 0; fi
  lease_slots_to _lslots "$2"
  _lmax=${RISA_CHECK_SLOTS_MAX:-4}
  [[ $_lmax =~ ^[0-9]+$ ]] || _lmax=4
  _lmax=$((10#$_lmax))
  ((_lmax > _lslots)) || _lmax=$_lslots
  printf -v "$1" '%d' $((_lmax - _lslots))
}
lease_extra_slots() {
  local v
  lease_extra_slots_to v "$1"
  echo "$v"
}
# lease_cores → the machine's cores (RISA_LEASE_CORES stubs them); at least 1.
# Read once a process (lease_cores_n): a waiter's every poll asks (RISA-3575).
lease_cores_n=""
lease_cores_to() {
  local _lc=${RISA_LEASE_CORES:-}
  if [[ -z $_lc ]]; then
    [[ -n $lease_cores_n ]] || lease_cores_n=$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 1)
    _lc=$lease_cores_n
  fi
  [[ $_lc =~ ^[0-9]+$ ]] && ((10#$_lc > 0)) || _lc=1
  printf -v "$1" '%d' "$((10#$_lc))"
}
lease_cores() {
  local v
  lease_cores_to v
  echo "$v"
}
# lease_loads → set lease_l1 and lease_l5 to the 1- and 5-minute loads
# (RISA_LEASE_LOAD stubs both; RISA_LEASE_LOAD_FILE, a file's first words, a load
# that changes as a test runs): read by bash from /proc/loadavg where there is
# one, else load_avg's.
lease_l1="" lease_l5=""
lease_loads() {
  local _ll
  lease_l1="" lease_l5=""
  if [[ -n ${RISA_LEASE_LOAD:-} ]]; then
    lease_l1=$RISA_LEASE_LOAD lease_l5=$RISA_LEASE_LOAD
  elif [[ -n ${RISA_LEASE_LOAD_FILE:-} ]]; then
    read -r lease_l1 lease_l5 _ < "$RISA_LEASE_LOAD_FILE" 2>/dev/null || true
    lease_l5=${lease_l5:-$lease_l1}
  elif [[ -r /proc/loadavg ]] && read -r lease_l1 lease_l5 _ < /proc/loadavg; then
    :
  else
    _ll=$(load_avg)
    read -r lease_l1 lease_l5 _ <<< "$_ll" || true
  fi
  return 0
}
# lease_free_cores → the cores minus the 1-minute load (RISA_LEASE_LOAD stubs
# it), rounded up; at least 1.
lease_free_cores_to() {
  local _lcores _l1 _lbusy
  lease_cores_to _lcores
  lease_loads
  _l1=$lease_l1
  _lbusy=${_l1%%.*}
  [[ $_lbusy =~ ^[0-9]+$ ]] || _lbusy=0
  [[ $_l1 == *.* && ${_l1#*.} =~ [1-9] ]] && _lbusy=$((_lbusy + 1))
  printf -v "$1" '%d' $((_lcores - _lbusy > 0 ? _lcores - _lbusy : 1))
}
lease_free_cores() {
  local v
  lease_free_cores_to v
  echo "$v"
}
# lease_load_free → true while the 1-minute load leaves at least half the cores free.
lease_load_free() {
  local _lfree _lcores
  lease_free_cores_to _lfree
  lease_cores_to _lcores
  ((_lfree * 2 >= _lcores))
}
# lease_load_x100 → the 1- and 5-minute loads in hundredths, "<l1> <l5>"
# (RISA_LEASE_LOAD stubs both); nothing under a test's RISA_LEASE_ROOT unless
# it is set, or when the load can't be read.
lease_load_x100_to() {
  local _lv _lout=""
  printf -v "$1" '%s' ""
  [[ -n ${RISA_LEASE_LOAD:-} || -z ${RISA_LEASE_ROOT:-} ]] || return 0
  lease_loads
  for _lv in "$lease_l1" "$lease_l5"; do
    lease_x100_to _lv "$_lv"
    [[ -n $_lv ]] || return 0
    _lout+=" $_lv"
  done
  printf -v "$1" '%s' "${_lout# }"
}
# lease_x100_to OUT DECIMAL → DECIMAL (as 18.37) in hundredths; nothing when it isn't one.
lease_x100_to() {
  local _lf
  if [[ $2 =~ ^([0-9]+)([.,]([0-9]*))?$ ]]; then
    _lf=${BASH_REMATCH[3]}00
    printf -v "$1" '%d' $((10#${BASH_REMATCH[1]} * 100 + 10#${_lf:0:2}))
  else
    printf -v "$1" '%s' ""
  fi
}
# lease_light_x100_to OUT → the light load gate's limit in hundredths (RISA-3923):
# RISA_LOAD_BUSY when set, else the cores times LIGHT_BUSY_PER_CORE, read from its
# line in dispatch/load-gate.ts by bash, once a process (a poll starts no node);
# nothing, said once, when that line can't be read.
lease_light_per_core="" lease_light_read=""
lease_light_x100_to() {
  local _lx _lline _lgate=$loops_lib_dir/dispatch/load-gate.ts
  lease_x100_to _lx "${RISA_LOAD_BUSY:-}"
  if [[ -n $_lx ]] && ((_lx > 0)); then printf -v "$1" '%d' "$_lx"; return 0; fi
  if [[ -z $lease_light_read ]]; then
    lease_light_read=1
    { while IFS= read -r _lline; do
      [[ $_lline =~ ^export\ const\ LIGHT_BUSY_PER_CORE\ =\ ([0-9.]+)\;$ ]] || continue
      lease_x100_to lease_light_per_core "${BASH_REMATCH[1]}"
      break
    done < "$_lgate"; } 2>/dev/null || true # said below
    [[ -n $lease_light_per_core ]] ||
      echo "lease: can't read LIGHT_BUSY_PER_CORE in $_lgate: no check stands in for a load run." >&2
  fi
  printf -v "$1" '%s' ""
  [[ -n $lease_light_per_core ]] || return 0
  lease_cores_to _lx
  printf -v "$1" '%d' $((lease_light_per_core * _lx))
}
# lease_short_slots KIND → the slots after the shared and load-free ones that
# only a short take may hold (RISA-1561): RISA_<KIND>_SHORT_SLOTS, else 1 for
# check, 0 else.
lease_short_slots_to() {
  local _ld=0 _lv
  [[ $2 != check ]] || _ld=1
  lease_env_to _lv "$2" SHORT_SLOTS "$_ld"
  [[ $_lv =~ ^[0-9]+$ ]] || _lv=$_ld
  printf -v "$1" '%d' "$((10#$_lv))"
}
# lease_short_after KIND → the last slot before the short ones: the shared
# slots plus the load-free ones.
lease_short_after_to() {
  local _ls _le
  lease_slots_to _ls "$2"
  lease_extra_slots_to _le "$2"
  printf -v "$1" '%d' $((_ls + _le))
}
# lease_all_slots KIND → the shared slots, the load-free ones and the short ones.
lease_all_slots_to() {
  local _la _ls
  lease_short_after_to _la "$2"
  lease_short_slots_to _ls "$2"
  printf -v "$1" '%d' $((_la + _ls))
}
# lease_short_max → the expected time a short take stays under: RISA_LEASE_SHORT, else 180 s.
lease_short_max_to() {
  local _lv=${RISA_LEASE_SHORT:-180}
  [[ $_lv =~ ^[0-9]+$ ]] || _lv=180
  printf -v "$1" '%d' "$((10#$_lv))"
}
# lease_is_short [EXPECT] → true when EXPECT (else this take's, lease_expect) is
# a whole number of seconds under lease_short_max; no expected time is long.
lease_is_short() {
  local _le _lm
  if (($#)); then _le=$1; else lease_expect_to _le; fi
  lease_short_max_to _lm
  [[ $_le =~ ^[0-9]+$ ]] && ((10#$_le < _lm))
}
lease_wait_max_to() {
  local _ld=1200
  [[ $2 != check ]] || _ld=1800
  lease_env_to "$1" "$2" WAIT "$_ld"
}
lease_poll_to() { lease_env_to "$1" "$2" POLL "${RISA_LEASE_POLL:-5}"; }
# lease_ms SECS → SECS (whole or a decimal, as 0.2) in milliseconds; else 5 s's.
lease_ms_to() {
  local _li _lf=""
  [[ $2 =~ ^[0-9]*(\.[0-9]*)?$ && $2 =~ [0-9] ]] || { printf -v "$1" 5000; return 0; }
  _li=${2%%.*}
  [[ $2 != *.* ]] || _lf=${2#*.}
  _lf=${_lf}000
  printf -v "$1" '%d' $((10#${_li:-0} * 1000 + 10#${_lf:0:3}))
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
  lease_ms_to p "$1"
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
lease_here_to() {
  local _ltop
  if [[ $lease_here_at != "$PWD" ]]; then
    lease_here_at=$PWD
    if git_top_to _ltop "$PWD"; then
      if [[ $_ltop == "$main" ]]; then lease_here_v=main; else lease_here_v=${_ltop##*/}; fi
    else
      lease_here_v=${PWD##*/}
    fi
  fi
  printf -v "$1" '%s' "$lease_here_v"
}
lease_here() {
  local v
  lease_here_to v
  echo "$v"
}
# lease_worktree_to OUT → the worktree a record names: lease_worktree, else lease_here.
lease_worktree_to() {
  if [[ -n ${lease_worktree:-} ]]; then printf -v "$1" '%s' "$lease_worktree"; else lease_here_to "$1"; fi
}

# A waiter's folder can go between the test and the read (RISA-1389); a missing file reads as nothing.
# As env_get (the last KEY= line, quotes dropped), read by bash itself: no grep
# pipeline, and no test before the open for the folder to go after.
lease_field() {
  local line out="" found=""
  { while IFS= read -r line || [[ -n $line ]]; do [[ $line != "$2="* ]] || out=${line#*=} found=1; done < "$1/name"; } 2>/dev/null || true # a missing file under errexit (CI's bash) is no failure
  [[ -z $found ]] || echo "${out//\"/}"
  return 0
}
# lease_field_to OUT DIR KEY → lease_field's, nothing when it's missing.
lease_field_to() {
  local _lline _lout=""
  { while IFS= read -r _lline || [[ -n $_lline ]]; do [[ $_lline != "$3="* ]] || _lout=${_lline#*=}; done < "$2/name"; } 2>/dev/null || true # a missing file under errexit (CI's bash) is no failure
  printf -v "$1" '%s' "${_lout//\"/}"
}

# lease_mtime PATH → its modification time (epoch seconds), or 0.
lease_mtime_to() {
  local _lt
  _lt=$(file_mtime "$2") || _lt=0
  printf -v "$1" '%s' "$_lt"
}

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
  [[ $lease_my_pid != "$me" ]] || return 0
  lease_pinfo "$me"
  lease_my_pid=$me lease_my_start=$lease_pinfo_start
}

# The ps snapshot (RISA-3575): lease_alive reads a holder's start time and
# command line once a round (each take round, wait poll, `holders` kind and
# release start afresh, lease_ps_clear), not once a look: a round looks at a
# holder up to three times. Where there is a /proc (Linux), one `ps` reads every
# pid the kind's name files record (its leases, their joiners, its waiters and
# lease-less checks) at the round's first look; elsewhere each pid gets its own,
# once: macOS's ps of two or more pids reads every process on the machine, about
# 100 ms against 7 ms for one. The snapshot only finds a holder alive: one whose
# start or command differs gets its own ps, so a take-over never acts on an old one.
lease_ps_at="" lease_ps_pids=() lease_ps_lines=()
lease_ps_clear() { lease_ps_at="" lease_ps_pids=() lease_ps_lines=(); }
# lease_ps_read PIDS → add each running pid of PIDS (comma-separated) to the snapshot.
lease_ps_read() {
  local _lpid _la _lb _lc _ld _le _lrest
  while read -r _lpid _la _lb _lc _ld _le _lrest; do
    [[ -n ${_le:-} ]] || continue
    lease_ps_pids+=("$_lpid") lease_ps_lines+=("$_la $_lb $_lc $_ld $_le|$_lrest")
  done < <(LC_ALL=C ps -p "$1" -o pid= -o lstart= -o command= 2>/dev/null)
  return 0
}
# lease_ps_prime KIND → with a /proc, the snapshot of every pid KIND's name files record.
lease_ps_prime() {
  local _ldir _lf _lp _lpids=""
  lease_ps_at=$1
  [[ -d /proc/self ]] || return 0
  lease_dir_to _ldir "$1"
  for _lf in "$_ldir"/*/name "$_ldir"/*/joined/*/name "$_ldir"/.waiting/*/name "$_ldir"/.unleased/*/name; do
    [[ -f $_lf ]] || continue
    lease_field_to _lp "${_lf%/name}" pid
    [[ $_lp =~ ^[0-9]+$ && ",$_lpids," != *",$_lp,"* ]] || continue
    _lpids+=${_lpids:+,}$_lp
  done
  [[ -z $_lpids ]] || lease_ps_read "$_lpids"
}
# lease_ps_find PID → set lease_ps_line to PID's snapshot line ("<lstart>|<command>"), read now if the snapshot hasn't it; false when it isn't running.
lease_ps_line=""
lease_ps_find() {
  local _li _lpass
  lease_ps_line=""
  for _lpass in 1 2; do
    for ((_li = 0; _li < ${#lease_ps_pids[@]}; _li++)); do
      [[ ${lease_ps_pids[_li]} == "$1" ]] || continue
      lease_ps_line=${lease_ps_lines[_li]}
      return 0
    done
    ((_lpass == 1)) || return 1
    lease_ps_read "$1"
  done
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
    lease_mtime_to out "$1"
    ((lease_now - out < 60))
    return
  fi
  lease_field_to pid "$1" pid
  [[ -n $pid ]] && kill -0 "$pid" 2>/dev/null || return 1
  lease_field_to cmd "$1" cmd
  lease_field_to start "$1" pstart
  [[ -n $cmd$start ]] || return 0
  if [[ -n ${2:-} ]]; then
    [[ $lease_ps_at == "$2" ]] || { lease_ps_clear; lease_ps_prime "$2"; }
    if lease_ps_find "$pid"; then
      out=$lease_ps_line
      [[ -z $start || ${out%%|*} == "$start" ]] && [[ -z $cmd || ${out#*|} == *"$cmd"* ]] && return 0
    fi
  fi
  out=$(LC_ALL=C ps -p "$pid" -o lstart= -o command= 2>/dev/null) || return 1
  read -r a b c d e rest <<< "$out"
  [[ -z $start || "$a $b $c $d $e" == "$start" ]] || return 1
  [[ -z $cmd || $rest == *"$cmd"* ]]
}

# lease_line DIR → "worktree: what (pid P, 3m12s)" for messages.
lease_line_to() {
  local _ls _lw _lc _lp _lt
  [[ -f $2/name ]] || { printf -v "$1" '%s' "(being taken)"; return 0; }
  lease_field_to _ls "$2" started
  lease_field_to _lw "$2" worktree
  lease_field_to _lc "$2" check
  lease_field_to _lp "$2" pid
  lease_clock
  _lt=$((lease_now - ${_ls:-$lease_now}))
  printf -v "$1" '%s: %s (pid %s, %dm%02ds)' "$_lw" "$_lc" "$_lp" $((_lt / 60)) $((_lt % 60))
}
lease_line() {
  local v
  lease_line_to v "$1"
  printf '%s' "$v"
}

# lease_list KIND → one line per held lease of KIND: "  lease N: …".
lease_list() {
  local dir n d slots after all what line j joined
  lease_dir_to dir "$1"
  lease_slots_to slots "$1"
  lease_short_after_to after "$1"
  lease_all_slots_to all "$1"
  for ((n = 1; n <= all; n++)); do
    d=$dir/$n
    [[ -d $d ]] || continue
    what="lease $n"
    if ((n > after)); then what+=" (short checks' own)"; elif ((n > slots)); then what+=" (load-free extra)"; fi
    lease_line_to line "$d"
    if lease_alive "$d" "$1"; then
      joined=0 # (RISA-1784)
      for j in "$d"/joined/*/; do
        [[ -f $j/name ]] && lease_alive "${j%/}" "$1" && joined=$((joined + 1))
      done
      if ((joined == 0)); then echo "  $what: $line"; else echo "  $what: $line, with $joined more taker(s) of its worktree joined"; fi
    else
      echo "  $what: stale, $line isn't running (the next taker takes it over)"
    fi
  done
}

# lease_list_old KIND → the old directory's live holders (see the top), if any.
lease_list_old() {
  local dir d line
  lease_old_dir_to dir "$1"
  [[ -n $dir && -d $dir ]] || return 0
  for d in "$dir"/*/; do
    d=${d%/}
    [[ -d $d && ${d##*/} =~ ^[0-9]+$ ]] || continue
    lease_alive "$d" "$1" || continue
    lease_line_to line "$d"
    echo "  old path ($dir/${d##*/}): $line, counted until that worktree syncs"
  done
  return 0
}

# lease_holders [KIND…] → each kind's count, then its held leases.
lease_holders() {
  local kinds=("$@") kind d k held extra n slots after dir v
  if ((${#kinds[@]} == 0)); then
    kinds=(browser check)
    for d in "${RISA_LEASE_ROOT:-$loops/.lease}"/*/; do
      [[ -d $d ]] || continue
      k=${d%/} k=${k##*/}
      lease_valid_kind "$k" && [[ " ${kinds[*]} " != *" $k "* ]] && kinds+=("$k")
    done
  fi
  for kind in "${kinds[@]}"; do
    lease_ps_clear
    lease_held_to held "$kind"
    lease_slots_to slots "$kind"
    lease_short_after_to after "$kind"
    lease_dir_to dir "$kind"
    echo "$kind leases: $held of $slots held"
    held=0 extra=0
    for d in "$dir"/*/; do
      n=${d%/} n=${n##*/}
      [[ -d $d && $n =~ ^[0-9]+$ ]] || continue
      if ((n > after)); then held=$((held + 1)); elif ((n > slots)); then extra=$((extra + 1)); fi
    done
    lease_extra_slots_to v "$kind"
    ((extra == 0)) || echo "$kind leases taken while the load left cores free (load-free extras): $extra of $v held"
    lease_short_slots_to v "$kind"
    ((held == 0)) || echo "$kind leases for short checks: $held of $v held"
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
  local p=$lease_path me=${lease_pid:-$$} tmp ok="" expect wt owner
  tmp=$p/name.tmp.${BASHPID:-$$}
  [[ $lease_test_hook != write:* ]] || lease_test_write_pause "${lease_test_hook#write:}"
  lease_my_pstart
  lease_expect_to expect
  lease_worktree_to wt
  [[ -n $lease_started ]] || lease_clock
  if {
    printf 'kind=%s\nworktree=%s\ncheck=%s\npid=%s\ncmd=%s\npstart=%s\nstarted=%s\n' "$lease_kind" \
      "$wt" "${1//$'\n'/ }" "$me" "${lease_cmd-${0##*/}}" \
      "$lease_my_start" "${lease_started:-$lease_now}"
    [[ -z $lease_from ]] || printf 'from=%s\n' "$lease_from"
    [[ -z $expect ]] || printf 'expect=%s\n' "$expect"
    [[ -z $lease_group ]] || printf 'group=%s\n' "$lease_group"
    [[ -z $lease_load_run ]] || echo "load=1"
  } 2>/dev/null > "$tmp"; then
    if [[ ! -f $p/name ]]; then
      ln "$tmp" "$p/name" 2>/dev/null && ok=1
    else
      lease_field_to owner "$p" pid
      [[ $owner != "$me" ]] || { mv -f "$tmp" "$p/name" 2>/dev/null && ok=1; }
    fi
  fi
  rm -f "$tmp" 2>/dev/null
  lease_field_to owner "$p" pid
  [[ -n $ok && $owner == "$me" ]] && return 0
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
  [[ ! -e $2/$3 ]] || return 1 # taken: _mkdir_excl's own first test, before the traps' read forks
  saved=$(trap -p TERM INT)
  lease_deferred=""
  trap 'lease_deferred=TERM' TERM
  trap 'lease_deferred=INT' INT
  if _mkdir_excl "$2/$3"; then
    [[ -z $lease_test_hook || $lease_test_hook == write:* || $lease_test_hook == mark:* || $lease_test_hook == release:* || $lease_test_hook == drop:* || $lease_test_hook == hand:* || $lease_test_hook == over:* ]] || lease_test_pause "$lease_test_hook"
    lease_clock
    lease_kind=$1 lease_path=$2/$3 lease_n=$3 lease_started=$lease_now lease_from=""
    lease_result_log_to log "$1"
    [[ -z $log ]] || lease_bytes_to lease_from "$log"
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
# A mutex left over 30 s by a killed taker is removed and taken in the same call;
# one whose age can't be read is left, never taken for stale (RISA-1841).
lease_take_over() {
  local dir d mutex t line
  dir=$(lease_dir "$1") d=$dir/$2 mutex=$dir/.takeover
  lease_ps_clear
  if ! _mkdir_excl "$mutex"; then
    lease_clock
    lease_mtime_to t "$mutex"
    ((t > 0 && lease_now - t > 30)) && rmdir "$mutex" 2>/dev/null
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
      lease_line_to line "$d"
      echo "Handing stale $1 lease $2 to a live taker that joined it: $line." >&2
    else
      lease_line_to line "$d"
      echo "Taking over stale $1 lease $2: $line isn't running." >&2
      rm -rf "$d"
    fi
    lease_other_unlock
    [[ -n $own_lock ]] || lease_group_unlock
  fi
  rmdir "$mutex" 2>/dev/null || true # gone already: the take-over's work is done either way (RISA-1841)
}

# lease_take_counted KIND LABEL SLOTS OLD → take a free lease while fewer than
# SLOTS are held here plus OLD under the old path, under the kind's take mutex.
lease_take_counted() {
  local dir mutex n rc=1 t held
  lease_dir_to dir "$1"
  mutex=$dir/.take
  if ! _mkdir_excl "$mutex"; then
    lease_clock
    lease_mtime_to t "$mutex"
    ((t > 0 && lease_now - t > 30)) && rmdir "$mutex" 2>/dev/null
    return 1
  fi
  lease_held_to held "$1"
  if ((held + $4 < $3)); then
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
  local d what expect wt
  lease_dir_to d "$1"
  d+=/.waiting/${lease_pid:-$$}
  [[ -n $lease_waiting_key ]] || lease_order_key_to lease_waiting_key "$1"
  [[ $lease_test_hook != mark:* ]] || lease_test_write_pause "${lease_test_hook#mark:}"
  [[ -d $d ]] || mkdir -p "$d" || return 0
  lease_expect_to expect
  lease_worktree_to wt
  lease_clock
  lease_my_pstart
  what="waiting for a lease"
  ! lease_priority || what="a landing's check, waiting for a lease ahead of slice checks"
  {
    printf 'kind=%s\nworktree=%s\ncheck=%s\npid=%s\ncmd=%s\npstart=%s\nstarted=%s\norder=%s\n' "$1" \
      "$wt" "${2//$'\n'/ } ($what)" "${lease_pid:-$$}" \
      "${lease_cmd-${0##*/}}" "$lease_my_start" "$lease_now" "$lease_waiting_key"
    ! lease_priority || echo "priority=1"
    [[ -z $expect ]] || echo "expect=$expect"
    [[ -z $lease_group ]] || echo "group=$lease_group"
    [[ -z $lease_load_run ]] || echo "load=1"
    [[ ${3:-} != 1 ]] || echo "taking=1"
  } > "$d/name.tmp.$$" && mv "$d/name.tmp.$$" "$d/name"
  lease_waiting=$d
}
# lease_order_key KIND → a queue key for a new waiter of KIND: the time in
# nanoseconds (bash's EPOCHREALTIME, else `date +%s%N`), else (macOS's date has
# no %N) the seconds then a counter: one past the highest key a waiter of KIND
# already has in that second. Ties go to the lower pid (lease_ahead).
lease_order_key_to() {
  local _lt _ld _lk _ldir
  _lt=${EPOCHREALTIME:-}
  if [[ $_lt =~ ^([0-9]+)[.,]([0-9]{6})$ ]]; then printf -v "$1" '%s' "${BASH_REMATCH[1]}${BASH_REMATCH[2]}000"; return 0; fi
  _lt=$(date +%s%N)
  if [[ $_lt =~ ^[0-9]{19}$ ]]; then printf -v "$1" '%s' "$_lt"; return 0; fi
  _lt=$(($(date +%s) * 1000000000))
  lease_dir_to _ldir "$2"
  for _ld in "$_ldir"/.waiting/*/; do
    lease_field_to _lk "${_ld%/}" order
    [[ $_lk =~ ^[0-9]+$ ]] && ((_lk >= _lt)) && _lt=$((_lk + 1))
  done
  printf -v "$1" '%s' "$_lt"
}
lease_order_key() {
  local v
  lease_order_key_to v "$1"
  echo "$v"
}
# lease_priority → true when this take is a landing's check (RISA_LEASE_PRIORITY=1).
lease_priority() { [[ ${RISA_LEASE_PRIORITY:-} == 1 ]]; }
# lease_expect → this take's expected time in whole seconds (RISA_LEASE_EXPECT), or nothing.
lease_expect_to() {
  printf -v "$1" '%s' ""
  [[ ${RISA_LEASE_EXPECT:-} =~ ^[0-9]+$ ]] && ((10#$RISA_LEASE_EXPECT > 0)) && printf -v "$1" '%d' "$((10#$RISA_LEASE_EXPECT))"
  return 0
}
lease_expect() {
  local v
  lease_expect_to v
  [[ -z $v ]] || echo "$v"
}
# lease_expect_default KIND → the expected time a waiter that records none
# counts as in the queue: RISA_<KIND>_EXPECT, else 600 s.
lease_expect_default_to() {
  local _lv
  lease_env_to _lv "$2" EXPECT 600
  [[ $_lv =~ ^[0-9]+$ ]] || _lv=600
  printf -v "$1" '%d' "$((10#$_lv))"
}
# lease_pass_max → the age bound (RISA_LEASE_PASS, else 600 s): a waiter that
# has waited this long is passed by no later one (RISA-2611, RISA-4040).
lease_pass_max_to() {
  local _lv=${RISA_LEASE_PASS:-600}
  [[ $_lv =~ ^[0-9]+$ ]] || _lv=600
  printf -v "$1" '%d' "$((10#$_lv))"
}
# lease_now_ns → the time in nanoseconds, as a queue key counts it (lease_clock's globals untouched).
lease_now_ns_to() {
  local _lt=${EPOCHREALTIME:-}
  if [[ $_lt =~ ^([0-9]+)[.,]([0-9]{6})$ ]]; then
    printf -v "$1" '%s' "${BASH_REMATCH[1]}${BASH_REMATCH[2]}000"
  else
    printf -v "$1" '%s' "$(($(date +%s) * 1000000000))"
  fi
}
# lease_rank KIND ORDER EXPECT NOW → a waiter's place in its class at NOW (ns),
# lower first (RISA-4040): one that has waited lease_pass_max by its queue key,
# else past every such one by its expected time (EXPECT, else the kind's default).
# Equal ranks go by the full queue keys (lease_waiter_ahead), so a tie keeps arrival order.
lease_rank_to() {
  local _le=$4 _lm
  [[ $_le =~ ^[0-9]+$ ]] || lease_expect_default_to _le "$2"
  ((10#$_le <= 100000000)) || _le=100000000
  lease_pass_max_to _lm
  if (($3 + _lm * 1000000000 <= $5)); then
    printf -v "$1" '%s' "$3"
  else
    printf -v "$1" '%s' $((4000000000000000000 + 10#$_le * 10000000000))
  fi
}
# lease_key DIR → a waiting mark's queue key (order; a mark from before keys:
# its started seconds), or nothing.
lease_key_to() {
  local _lk _ls
  lease_field_to _lk "$2" order
  if [[ ! $_lk =~ ^[0-9]+$ ]]; then
    lease_field_to _ls "$2" started
    _lk=""
    [[ ! $_ls =~ ^[0-9]+$ ]] || _lk=$((_ls * 1000000000))
  fi
  printf -v "$1" '%s' "$_lk"
}
# lease_waiter_ahead KIND DIR [SHORT] → true when the waiting mark DIR is a live waiter
# ahead of this taker in the queue (RISA-1449): a priority waiter of an ordinary
# taker, else one of the same class with a lower rank (lease_rank: aged ones by
# key, then shortest expected first, RISA-1516, RISA-4040), the lower pid on a tie. A dead waiter
# (lease_alive) and one still in its first try (taking=1) are no one's waiter
# ahead; a priority taker (or a quiet run, RISA-4065) yields to no ordinary one. Nor is a load run that the
# load runs' limit keeps from the shared slots (RISA-2611), but to another load
# run, which keeps its place behind it, and for the short slots (SHORT given),
# which the limit doesn't cover.
lease_waiter_ahead() {
  local d=$2 short=${3:-} mine=${lease_waiting_key:-} me=${lease_pid:-$$} p prio=0 k r rm pid v e now
  ! lease_priority || prio=1
  [[ -z $lease_quiet ]] || prio=1 # a quiet run yields to no ordinary waiter (RISA-4065)
  [[ -f $d/name && $d != "$lease_waiting" ]] || return 1
  lease_field_to v "$d" taking
  [[ $v != 1 ]] || return 1
  p=0
  lease_field_to v "$d" priority
  [[ $v != 1 ]] || p=1
  ((p >= prio)) || return 1
  if ((p == prio)); then
    [[ -n $mine ]] || return 1
    lease_key_to k "$d"
    [[ -n $k ]] || return 1
    lease_now_ns_to now
    lease_field_to e "$d" expect
    lease_rank_to r "$1" "$k" "$e" "$now"
    lease_expect_to e
    lease_rank_to rm "$1" "$mine" "$e" "$now"
    lease_field_to pid "$d" pid
    # An equal rank goes by the queue keys, then the lower pid (RISA-4040).
    ((r < rm)) || { ((r == rm)) && { ((k < mine)) || { ((k == mine)) && [[ $pid =~ ^[0-9]+$ ]] && ((pid < me)); }; }; } || return 1
  fi
  if [[ -z $lease_load_run && -z $short ]]; then
    lease_field_to v "$d" load
    [[ $v != 1 ]] || ! lease_load_full "$1" || return 1
  fi
  lease_alive "$d" "$1"
}
# lease_load_full KIND → true when load runs hold all the shared slots they may,
# all but one (RISA-2611); never with a single shared slot. A dead load run's
# lease counts until a taker takes it over, as any does.
lease_load_full() {
  local n slots dir v held=0
  lease_slots_to slots "$1"
  ((slots > 1)) || return 1
  lease_dir_to dir "$1"
  for ((n = 1; n <= slots; n++)); do
    lease_field_to v "$dir/$n" load
    [[ $v != 1 ]] || held=$((held + 1))
  done
  ((held >= slots - 1))
}
# lease_load_over KIND → true when this take is a load run the limit keeps from
# the shared slots now.
lease_load_over() { [[ -n $lease_load_run ]] && lease_load_full "$1"; }
# lease_load_may KIND [LIMIT_MS START_MS] → true when this take may claim a
# shared slot. A load run first takes the load runs' mutex (tries for 5 s, at
# most until LIMIT_MS after START_MS, always once; RISA-3893), kept through its
# claim and name file and dropped with the group's (lease_group_unlock), so the
# count it reads is still right when it claims. lease_load_busy: 1 when another
# load run kept it.
lease_load_held="" lease_load_busy=""
lease_load_may() {
  local m i
  lease_load_busy=""
  [[ -n $lease_load_run ]] || return 0
  if [[ -z $lease_load_held ]]; then
    lease_dir_to m "$1"
    m+=/.load-run
    for ((i = 0; i < 100; i++)); do
      lease_load_mutex_take "$m" && lease_load_held=$m && break
      if [[ -n ${2:-} ]]; then
        lease_clock
        ((lease_now_ms - $3 < $2)) || break
      fi
      sleep 0.05
    done
    [[ -n $lease_load_held ]] || { lease_load_busy=1; return 1; }
  fi
  ! lease_load_full "$1"
}
# lease_load_mutex_take DIR → take the load runs' (or stand-ins') mutex DIR (_mkdir_excl) and
# record this process in it as the file DIR/<pid>. One whose recorded process is
# gone is taken over at once; one killed before it recorded itself, or whose pid
# runs as another process, once it is over 30 s old (RISA-3893). Only the taker
# that removes the recorded file removes the folder, and a new holder's file has
# another name, so no taker removes a live one's mutex.
lease_load_mutex_take() {
  local o t pid=""
  if ! _mkdir_excl "$1"; then
    for o in "$1"/*; do [[ ! -e $o ]] || pid=${o##*/}; done
    if [[ -z $pid ]] || kill -0 "$pid" 2>/dev/null; then
      lease_mtime_to t "$1"
      lease_clock
      ((t > 0 && lease_now - t > 30)) || return 1
    fi
    [[ -z $pid ]] || rm "$1/$pid" 2>/dev/null || return 1
    rmdir "$1" 2>/dev/null || true
    _mkdir_excl "$1" || return 1
  fi
  { : > "$1/$$"; } 2>/dev/null
}
# lease_stand_ins_to OUT KIND → how many load-free slots this take may have as a
# stand-in for a load run now (RISA-3923): the live load runs holding shared slots,
# less the load-free slots checks hold (one being taken counts as a check's), at
# most the load-free slots not held; 0 for a load run, and with the 1-minute load
# over the light load gate's limit. The load is the round's last reading (lease_l1).
lease_stand_ins_to() {
  local _ln _lslots _lafter _ldir _lv _lruns=0 _lroom=0 _ll _lmax
  printf -v "$1" 0
  [[ -z $lease_load_run ]] || return 0
  lease_slots_to _lslots "$2"
  lease_short_after_to _lafter "$2"
  ((_lafter > _lslots)) || return 0
  lease_dir_to _ldir "$2"
  for ((_ln = 1; _ln <= _lslots; _ln++)); do
    lease_field_to _lv "$_ldir/$_ln" load
    [[ $_lv != 1 ]] || ! lease_alive "$_ldir/$_ln" "$2" || _lruns=$((_lruns + 1))
  done
  ((_lruns > 0)) || return 0
  lease_x100_to _ll "$lease_l1"
  lease_light_x100_to _lmax
  [[ -n $_ll && -n $_lmax ]] && ((_ll <= _lmax)) || return 0
  for ((_ln = _lslots + 1; _ln <= _lafter; _ln++)); do
    if [[ ! -d $_ldir/$_ln ]]; then _lroom=$((_lroom + 1)); continue; fi
    lease_field_to _lv "$_ldir/$_ln" load
    [[ $_lv == 1 ]] || _lruns=$((_lruns - 1))
  done
  ((_lruns <= _lroom)) || _lruns=$_lroom
  ((_lruns <= 0)) || printf -v "$1" '%d' "$_lruns"
}
# lease_stand_in_may KIND → true when this take may claim a load-free slot as a
# stand-in for a load run. It first takes the stand-ins' mutex, kept through the
# claim and name file as the load runs' is (lease_load_held: no take needs both),
# and counts again under it; while another check holds it, no stand-in this round
# (lease_stand_busy: 1).
lease_stand_busy=""
lease_stand_in_may() {
  local v
  lease_stand_busy=""
  lease_stand_ins_to v "$1"
  ((v > 0)) || return 1
  if [[ -z $lease_load_held ]]; then
    lease_dir_to v "$1"
    v+=/.stand-in
    lease_load_mutex_take "$v" || { lease_stand_busy=1; return 1; }
    lease_load_held=$v
    lease_stand_ins_to v "$1"
  fi
  ((v > 0))
}
# lease_load_unlock → drop the load runs' mutex, or the stand-ins', if this take holds it still.
lease_load_unlock() {
  [[ -z $lease_load_held ]] || { rm "$lease_load_held/$$" && rmdir "$lease_load_held"; } 2>/dev/null || true
  lease_load_held=""
}
# lease_ahead KIND → the first live waiter of KIND ahead of this taker in the
# queue (lease_waiter_ahead), as its directory; nothing (and false) when none is.
lease_ahead_to() {
  local _ld _ldir
  printf -v "$1" '%s' ""
  lease_dir_to _ldir "$2"
  for _ld in "$_ldir"/.waiting/*/; do
    _ld=${_ld%/}
    lease_waiter_ahead "$2" "$_ld" || continue
    printf -v "$1" '%s' "$_ld"
    return 0
  done
  return 1
}
# lease_ahead_short KIND → the first live short waiter (lease_is_short) of KIND
# ahead of this taker in the queue, as its directory: the one a short check's
# own slot goes to first (RISA-1561); nothing (and false) when none is.
lease_ahead_short_to() {
  local _ld _ldir _le
  printf -v "$1" '%s' ""
  lease_dir_to _ldir "$2"
  for _ld in "$_ldir"/.waiting/*/; do
    _ld=${_ld%/}
    [[ -f $_ld/name ]] || continue
    lease_field_to _le "$_ld" expect
    lease_is_short "$_le" || continue
    lease_waiter_ahead "$2" "$_ld" short || continue
    printf -v "$1" '%s' "$_ld"
    return 0
  done
  return 1
}
# lease_quiet_mark KIND LABEL [NEAR_X100] → mark this process a quiet run of KIND
# (RISA-4065, see the top) in <dir>/.quiet/<pid>, until lease_quiet_clear; NEAR is
# the 1-minute load (in hundredths) its hold starts at before it runs (RISA-4073).
lease_quiet=""
lease_quiet_mark() {
  local d wt
  lease_dir_to d "$1"
  d+=/.quiet/${lease_pid:-$$}
  mkdir -p "$d" || return 1
  lease_worktree_to wt
  lease_clock
  lease_my_pstart
  printf 'kind=%s\nworktree=%s\ncheck=%s\npid=%s\ncmd=%s\npstart=%s\nstarted=%s\nnear=%s\n' "$1" \
    "$wt" "${2//$'\n'/ } (a quiet run, holding new $1 takes off)" "${lease_pid:-$$}" \
    "${lease_cmd-${0##*/}}" "$lease_my_start" "$lease_now" "${3:-}" > "$d/name.tmp.$$" && mv "$d/name.tmp.$$" "$d/name"
  lease_quiet=$d
}
# lease_quiet_running → the quiet run's command starts: its hold stands whatever
# the load, until lease_quiet_clear (its own work raises the load).
lease_quiet_running() {
  [[ -z $lease_quiet ]] || : > "$lease_quiet/running"
}
lease_quiet_clear() {
  [[ -z $lease_quiet ]] || rm -rf "$lease_quiet"
  lease_quiet=""
  return 0
}
# lease_quiet_ahead KIND → a live quiet run's mark this take waits behind, as its
# directory: none for a landing's check, the quiet run itself or a take its
# command makes (RISA_LEASE_QUIET_RUN); a dead one's mark is dropped. A quiet run
# waits only behind an earlier one (the mark's time, then the lower pid), so of
# two at once the first runs and the other waits its turn (RISA-4067). Any other
# take waits behind a mark only while the 1-minute load is within its near bound
# or its command runs (RISA-4073): a timing pass held every check off for its
# whole 20-minute ceiling at a load of 22.7 to 7.46 that never reached its 4.00,
# then ran on a busy machine anyway. Nothing (and false) when none is.
lease_quiet_ahead_to() {
  local _lq _ldir _lp _lt _mt="" _mp="" _ln _ll=""
  printf -v "$1" '%s' ""
  ! lease_priority || return 1
  if [[ -n $lease_quiet ]]; then
    lease_field_to _mt "$lease_quiet" started
    lease_field_to _mp "$lease_quiet" pid
  fi
  lease_dir_to _ldir "$2"
  for _lq in "$_ldir"/.quiet/*/; do
    _lq=${_lq%/}
    [[ -f $_lq/name && $_lq != "$lease_quiet" ]] || continue
    lease_field_to _lp "$_lq" pid
    [[ $_lp != "${RISA_LEASE_QUIET_RUN:-}" ]] || continue
    lease_alive "$_lq" "$2" || { rm -rf "$_lq"; continue; }
    if [[ $_mt =~ ^[0-9]+$ && $_mp =~ ^[0-9]+$ ]]; then
      lease_field_to _lt "$_lq" started
      # A later quiet run is behind this one, not ahead (an unreadable mark stays ahead).
      [[ ! $_lt =~ ^[0-9]+$ || ! $_lp =~ ^[0-9]+$ ]] || ((_lt < _mt || (_lt == _mt && _lp < _mp))) || continue
    elif [[ -z $lease_quiet && ! -e $_lq/running ]]; then
      # Not near its bound yet: it waits as a load run, and holds nothing off
      # (an unread load or near stays ahead).
      lease_field_to _ln "$_lq" near
      if [[ $_ln =~ ^[0-9]+$ ]]; then
        [[ -n $_ll ]] || { lease_loads; lease_x100_to _ll "$lease_l1"; _ll=${_ll:-x}; }
        [[ ! $_ll =~ ^[0-9]+$ ]] || ((_ll <= _ln)) || continue
      fi
    fi
    printf -v "$1" '%s' "$_lq"
    return 0
  done
  return 1
}
# lease_short_ok KIND → true when this take may hold the kind's short slots:
# it is short, the kind has some, and no holder is left under the old path.
lease_short_ok() {
  local n old
  lease_short_slots_to n "$1"
  ((n > 0)) || return 1
  lease_old_live_to old "$1"
  ((old == 0)) && lease_is_short
}
# lease_slow_x100_to VAR LOAD CORES → how many times its usual time a holder
# takes at this 1-minute load, in hundredths; LOAD is in hundredths too. 1 up to
# the cores, then a tenth of each further multiple of them, at most 2. Measured
# (RISA-3877) on 2010 passing slice checks, each against the time its lease would
# have expected: the median ran 1.0 times it at up to 1.5 times the cores, 1.1 at
# 2 to 4 times and 1.7 past 6 times (upper quartile 2.2). A usual time already
# holds the usual load, and a check waits on more than the cores. The load over
# the cores itself told a waiter 135 minutes for a wait of 14.
lease_slow_x100_to() {
  local _sl=$((100 + ($2 / $3 - 100) / 10))
  ((_sl >= 100)) || _sl=100
  ((_sl <= 200)) || _sl=200
  printf -v "$1" '%d' "$_sl"
}
# lease_behind KIND → one line saying what this waiter waits behind: each
# holder (its worktree, and its time left by its usual time, expect=), the
# waiters ahead of it, any longer ones it went ahead of, and the expected wait:
# the waiters ahead, in rank order, each take the slot that frees first, and
# this one the next (RISA-1516), and its place in the queue: 1 + the waiters
# ahead, of all live waiters (RISA-4040). A holder or a waiter ahead that records
# no usual time counts recent checks' (lease_usual_to, RISA-4218); with none
# recorded, the wait is unknown. Under load (RISA-1844): with the 1-minute
# load over the cores, each usual time counts as longer by lease_slow_x100_to (a
# holder past its usual time still has its slowed time left), and the line says
# so. A holder past its slowed usual time counts the longer of 60 s and half
# the time it has run, never none (RISA-1824). A queued check meets no load gate after its turn (RISA-2611). The wait
# is kept in lease_behind_wait, in seconds (empty when unknown; RISA-3508).
lease_behind_wait=""
# lease_usual_to OUT KIND DIR → the usual seconds, from the check log, of a holder
# or a waiter (DIR) that records none of its own (RISA-4218: a landing's typecheck or
# a load run made every wait behind it unknown): the median of the last 20
# passing checks, or of their static steps for a typecheck. Nothing, and
# false, for another kind or with none recorded.
lease_usual_to() {
  local _ll _lw="" _lv=""
  printf -v "$1" '%s' ""
  [[ $2 == check ]] || return 1
  lease_result_log_to _ll "$2"
  [[ -f $_ll ]] || return 1
  lease_field_to _lw "$3" check
  [[ $_lw == *typecheck* ]] && _lw=1 || _lw=""
  _lv=$(tail -n 1000 "$_ll" | awk -F '\t' -v static="$_lw" '
    $9 == "0" && $6 ~ /^[0-9]+(\.[0-9]+)?$/ {
      s = $6
      if (static) {
        if (!match($18, /(^|,)static:[0-9.]+/)) next
        s = substr($18, RSTART, RLENGTH); sub(/.*:/, "", s)
      }
      t[n++ % 20] = s + 0
    }
    END {
      if (n > 20) n = 20
      if (!n) exit
      for (i = 1; i < n; i++) { v = t[i]; for (j = i - 1; j >= 0 && t[j] > v; j--) t[j + 1] = t[j]; t[j + 1] = v }
      m = n % 2 ? t[(n - 1) / 2] : (t[n / 2 - 1] + t[n / 2]) / 2
      printf "%d", (m < 1 ? 1 : m + 0.5)
    }') || _lv=""
  [[ $_lv =~ ^[0-9]+$ ]] || return 1
  printf -v "$1" '%s' "$_lv"
}
lease_behind() {
  local kind=$1 dir now d n e s left held="" ahead="" passed=0 behind=0 known=1 k mine rank i best wait slots after nums ns
  local slow=100 l1 c note="" all w v1 v2 src
  local -a free=() queue=()
  local over="" # a load run over the limit waits for a load run's slot alone (RISA-2611)
  ! lease_load_over "$kind" || over=1
  lease_behind_wait=""
  lease_clock
  now=$lease_now
  lease_dir_to dir "$kind"
  lease_slots_to slots "$kind"
  lease_short_after_to after "$kind"
  lease_load_x100_to l1
  l1=${l1%% *}
  if [[ -n ${l1:-} ]]; then
    lease_cores_to c
    lease_slow_x100_to slow "$l1" "$c"
  fi
  all=$after # a load-free slot counts only while held (the load may keep it shut) or open to a stand-in
  lease_stand_ins_to n "$kind"
  for ((; n > 0; n--)); do free+=(0); done
  ! lease_short_ok "$kind" || lease_all_slots_to all "$kind" # a short check waits for its own slot too
  for ((n = 1; n <= all; n++)); do
    d=$dir/$n
    if [[ ! -d $d ]]; then [[ -n $over ]] || ((n > slots && n <= after)) || free+=(0); continue; fi
    lease_field_to v1 "$d" load
    if [[ -n $over && $v1 != 1 ]] && ((n <= slots)); then continue; fi
    lease_field_to e "$d" expect
    lease_field_to s "$d" started
    lease_field_to w "$d" worktree
    src=""
    [[ $e =~ ^[0-9]+$ ]] || { lease_usual_to e "$kind" "$d" && src=" by recent checks"; }
    [[ $s =~ ^[0-9]+$ ]] || s=$now
    if [[ $e =~ ^[0-9]+$ ]]; then
      left=$((10#$e * slow / 100 - (now - s)))
      # Past its slowed usual time, its time left is unknown, not none: one that has run T
      # counts the longer of 60 s and T/2 more (RISA-1824).
      if ((left <= 0)); then
        left=$(((now - s) / 2))
        ((left >= 60)) || left=60
      fi
      free+=("$left")
      v1=$(fmt_secs "$e") v2=$(fmt_secs "$left")
      if ((now - s > 10#$e)); then
        held+="; lease $n, $w (over its usual $v1$src, $v2 left at this load)"
      else
        held+="; lease $n, $w ($v2 left of its usual $v1$src)"
      fi
    else
      known="" free+=(0)
      held+="; lease $n, $w (usual time unknown)"
    fi
  done
  mine=${lease_waiting_key:-0}
  lease_now_ns_to ns
  for d in "$dir"/.waiting/*/; do
    d=${d%/}
    [[ -f $d/name && $d != "$lease_waiting" ]] || continue
    lease_field_to e "$d" expect
    if lease_waiter_ahead "$kind" "$d"; then
      lease_key_to k "$d"
      lease_rank_to rank "$kind" "$k" "$e" "$ns" # by its own record, as the queue goes
      src=""
      [[ $e =~ ^[0-9]+$ ]] || { lease_usual_to e "$kind" "$d" && src=" by recent checks"; } || known=""
      queue+=("$rank $k ${e:-0}")
      lease_field_to w "$d" worktree
      ahead+=", $w"
      [[ ! $e =~ ^[0-9]+$ ]] || ahead+=" (usual $(fmt_secs "$e")$src)"
    else
      lease_field_to v1 "$d" priority
      lease_field_to v2 "$d" taking
      if [[ $v2 != 1 ]] && lease_alive "$d" "$kind"; then
        behind=$((behind + 1))
        if [[ $v1 != 1 ]] && ! lease_priority; then
          lease_key_to k "$d"
          if [[ -n $k ]] && ((k < mine)); then passed=$((passed + 1)); fi
        fi
      fi
    fi
  done
  if [[ -n $known ]]; then
    while read -r _ _ e; do
      [[ -n ${e:-} ]] || continue
      best=0
      for i in "${!free[@]}"; do if ((free[i] < free[best])); then best=$i; fi; done
      free[best]=$((free[best] + e * slow / 100))
    done < <(printf '%s\n' ${queue[@]+"${queue[@]}"} | sort -k1,1n -k2,2n)
    wait=${free[0]:-0}
    for i in "${free[@]}"; do if ((i < wait)); then wait=$i; fi; done
    lease_behind_wait=$wait
    ((slow == 100)) || note=", usual times at $((slow / 100)).$(printf '%02d' $((slow % 100)))x for the 1-minute load $((l1 / 100)).$(printf '%02d' $((l1 % 100))) on $c cores"
  fi
  printf 'Waiting behind %s' "${held:+${held#; }}"
  [[ -n $held ]] || printf 'no holder'
  [[ -z $ahead ]] || printf '; then %d waiter(s) ahead: %s' "${#queue[@]}" "${ahead#, }"
  ((passed == 0)) || printf '; ahead of %d longer waiter(s) queued before it (shortest expected first)' "$passed"
  printf '; place %d of %d in the queue' "$((${#queue[@]} + 1))" "$((${#queue[@]} + 1 + behind))"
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
lease_group_lease_to() {
  local _ldir _ln _ld _lall _lg
  printf -v "$1" '%s' ""
  [[ -n $lease_group ]] || return 1
  lease_dir_to _ldir "$2"
  lease_all_slots_to _lall "$2"
  for ((_ln = 1; _ln <= _lall; _ln++)); do
    _ld=$_ldir/$_ln
    [[ -f $_ld/name ]] || continue
    lease_field_to _lg "$_ld" group
    [[ $_lg == "$lease_group" ]] && lease_live "$_ld" "$2" || continue
    lease_alive "$_ld" "$2" || lease_take_over "$2" "$_ln"
    lease_alive "$_ld" "$2" || continue
    printf -v "$1" '%s' "$_ld"
    return 0
  done
  return 1
}
# lease_group_waiter KIND → a live waiting mark of this take's group and class
# (priority or not) queued before it (a lower key, the lower pid on a tie), as
# its directory: the waiter this take waits with (RISA-1784). A check doesn't
# wait with a load run, which the load runs' limit may hold back (RISA-2611).
lease_group_waiter_to() {
  local _ld _lk _lpid _lme=${lease_pid:-$$} _lprio="" _ldir _lv
  printf -v "$1" '%s' ""
  [[ -n $lease_group && -n $lease_waiting_key ]] || return 1
  ! lease_priority || _lprio=1
  lease_dir_to _ldir "$2"
  for _ld in "$_ldir"/.waiting/*/; do
    _ld=${_ld%/}
    [[ -f $_ld/name && $_ld != "$lease_waiting" ]] || continue
    lease_field_to _lv "$_ld" group
    [[ $_lv == "$lease_group" ]] || continue
    lease_field_to _lv "$_ld" priority
    [[ $_lv == "$_lprio" ]] || continue
    lease_field_to _lv "$_ld" load
    [[ $_lv != 1 || -n $lease_load_run ]] || continue
    lease_field_to _lk "$_ld" order
    lease_field_to _lpid "$_ld" pid
    [[ $_lk =~ ^[0-9]+$ ]] || continue
    ((_lk < lease_waiting_key)) || { ((_lk == lease_waiting_key)) && [[ $_lpid =~ ^[0-9]+$ ]] && ((_lpid < _lme)); } || continue
    lease_alive "$_ld" "$2" || continue
    printf -v "$1" '%s' "$_ld"
    return 0
  done
  return 1
}
# lease_join KIND DIR LABEL → join lease DIR, which our group holds: record us
# in DIR/joined/<pid> and set lease_path and the rest, lease_joined to that
# file; false when the lease went meanwhile (RISA-1784). A lease handed to us
# meanwhile (its name file names our pid) is ours outright.
lease_join() {
  local d=$2 me=${lease_pid:-$$} j v wt
  j=$d/joined/$me
  lease_field_to v "$d" pid
  if [[ $v != "$me" ]]; then
    mkdir "$d/joined" 2>/dev/null || true # never -p: a released lease's directory isn't made again
    mkdir "$j" 2>/dev/null || [[ -d $j ]] || return 1
    lease_my_pstart
    lease_worktree_to wt
    lease_clock
    printf 'kind=%s\nworktree=%s\ncheck=%s\npid=%s\ncmd=%s\npstart=%s\nstarted=%s\n%s' "$1" \
      "$wt" "${3//$'\n'/ }" "$me" "${lease_cmd-${0##*/}}" \
      "$lease_my_start" "$lease_now" "${lease_load_run:+load=1$'\n'}" 2>/dev/null > "$j/name.tmp.$$" && mv "$j/name.tmp.$$" "$j/name" 2>/dev/null ||
      { rm -rf "$j"; return 1; }
    # Read after our file is in: a holder releasing from now on sees it and
    # hands the lease over (lease_hand_over); one gone already took its name.
    lease_field_to v "$d" pid
    if [[ $v == "$me" ]]; then
      lease_joined=""
    else
      lease_field_to v "$d" group
      if [[ -d $j && $v == "$lease_group" ]] && lease_alive "$d" "$1"; then
        lease_joined=$j
      else
        rm -rf "$j"
        return 1
      fi
    fi
  fi
  lease_clock
  lease_kind=$1 lease_path=$d lease_n=${d##*/} lease_started=$lease_now
  lease_field_to lease_from "$d" from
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
  lease_field_to g "$1" group
  [[ -n $g || ! -f $1/name.released ]] || g=$(grep -m1 '^group=' "$1/name.released" 2>/dev/null) g=${g#group=}
  [[ -n $g ]] || return 0
  if [[ -n $lease_group_held ]]; then
    lease_group_mutex_to m "${1%/*}" "$g" # the lease's kind directory, wherever lease_dir puts it
    [[ $m != "$lease_group_held" && -z $lease_group_other ]] || return 0
    for ((i = 0; i < 100; i++)); do
      lease_mutex_take "$m" && lease_group_other=$m && break
      sleep 0.05
    done
    return 0
  fi
  lease_group=$g
  for ((i = 0; i < 100; i++)); do
    lease_group_lock "${2:-$lease_kind}" "${1%/*}" && break
    sleep 0.05
  done
  lease_group=$own
  return 0
}
# lease_hand_over DIR SRC KIND → give lease DIR to its first live joiner: its
# name file becomes SRC's (a released or dead holder's record) with the
# joiner's pid, cmd, pstart, check and load, and the joiner's file goes; a dead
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
    if { grep -vE '^(pid|cmd|pstart|check|load)=' "$src" && grep -E '^(pid|cmd|pstart|check|load)=' "$j/name"; } > "$tmp" 2>/dev/null &&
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

# lease_group_lock KIND [DIR] → take this take's group mutex (<dir>/.group-<group>; DIR: the kind's directory),
# held from looking for the group's lease and waiter through a claim and its
# name file, so two takers of a group can't both miss each other and take two
# slots (RISA-1784); false while another of the group holds it. One left over
# 30 s by a killed taker is removed and taken in the same call. No group: true.
lease_group_held=""
lease_group_lock() {
  local m=${2:-}
  [[ -n $lease_group ]] || return 0
  [[ -z $lease_group_held ]] || return 0
  [[ -n $m ]] || lease_dir_to m "$1"
  lease_group_mutex_to m "$m" "$lease_group"
  lease_mutex_take "$m" || return 1
  lease_group_held=$m
}
# lease_group_mutex_to OUT DIR GROUP → GROUP's mutex directory under DIR, a kind's.
lease_group_mutex_to() { printf -v "$1" '%s/.group-%s' "$2" "${3//[^A-Za-z0-9._-]/_}"; }
# lease_mutex_take DIR → take mutex DIR (_mkdir_excl); one left over 30 s is
# removed and taken in the same call. False while another holds it.
lease_mutex_take() {
  local t
  _mkdir_excl "$1" && return 0
  lease_clock
  lease_mtime_to t "$1"
  ((t > 0 && lease_now - t > 30)) && rmdir "$1" 2>/dev/null
  _mkdir_excl "$1"
}
# lease_group_unlock → drop the group mutex, if this take holds it, and any
# second one (lease_other_unlock), and the load runs' or stand-ins' (lease_load_unlock).
lease_group_unlock() {
  lease_other_unlock
  lease_load_unlock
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
lease_mine_to() {
  local _ldir _ld _lw _ll _lout=""
  lease_dir_to _ldir "$2"
  for _ld in "$_ldir"/*/ "$_ldir"/.waiting/*/ "$_ldir"/.unleased/*/; do
    _ld=${_ld%/}
    [[ -d $_ld && -f $_ld/name ]] || continue
    if ! lease_live "$_ld" "$2"; then
      [[ $_ld != */.waiting/* && $_ld != */.unleased/* ]] || rm -rf "$_ld" # a waiter or lease-less check that was killed
      continue
    fi
    lease_field_to _lw "$_ld" worktree
    [[ $_lw == "$3" ]] || continue
    lease_line_to _ll "$_ld"
    _lout+=${_lout:+$'\n'}"  $_ll"
  done
  printf -v "$1" '%s' "$_lout"
}

# lease_mine_from KIND WORKTREE → the smallest result-log offset (from) recorded
# by WORKTREE's live leases of KIND and lease-less checks (not its waiters), or
# nothing when none records one (a lease taken before leases recorded it).
lease_mine_from_to() {
  local _ldir _ld _lf _lw _lmin=""
  lease_dir_to _ldir "$2"
  for _ld in "$_ldir"/*/ "$_ldir"/.unleased/*/; do
    _ld=${_ld%/}
    [[ -f $_ld/name ]] && lease_live "$_ld" "$2" || continue # a killed holder's lease a joiner still runs counts (RISA-1784)
    lease_field_to _lw "$_ld" worktree
    [[ $_lw == "$3" ]] || continue
    lease_field_to _lf "$_ld" from
    [[ $_lf =~ ^[0-9]+$ ]] || continue
    [[ -n $_lmin ]] && ((_lmin <= _lf)) || _lmin=$_lf
  done
  printf -v "$1" '%s' "$_lmin"
}

# lease_result_log KIND → the file a finished run of KIND records its result in:
# the check log (check-run.sh) for check, the run log (commands/browser.sh) for browser,
# nothing for any other kind.
lease_result_log_to() {
  case $2 in
    check) printf -v "$1" '%s' "${RISA_CHECK_LOG:-$loops/.check-times.log}" ;;
    browser) printf -v "$1" '%s' "${RISA_RUN_LOG:-$loops/.run-log.jsonl}" ;;
    *) printf -v "$1" '%s' "" ;;
  esac
}

# lease_bytes FILE → its size in bytes, or 0.
lease_bytes_to() {
  local _lb=0
  [[ ! -f $2 ]] || _lb=$(wc -c < "$2") || _lb=0
  printf -v "$1" '%d' "$((_lb))"
}
lease_bytes() {
  local v
  lease_bytes_to v "$1"
  echo "$v"
}

# lease_results KIND WORKTREE LOG FROM → the results of WORKTREE's runs of KIND
# that LOG gained past byte FROM (all of it if it's shorter now), each as its
# outcome and then its line; FROM "last" gives the last one recorded at all.
lease_results() {
  local kind=$1 wt=$2 log=$3 from=$4 lines size
  [[ -f $log ]] || return 0
  lease_bytes_to size "$log"
  if [[ $from == last ]]; then lines=$(tail -n 2000 "$log")
  elif ((size < from)); then lines=$(cat "$log")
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
  lease_poll_to poll "$kind" # (waited: wall milliseconds since t0, lease_poll_sleep)
  lease_start_ms
  lease_result_log_to log "$kind"
  [[ -z $log ]] || lease_bytes_to from "$log"
  while :; do
    lease_ps_clear
    lease_mine_to mine "$kind" "$wt"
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
    [[ -n $leased || -z $log ]] || lease_mine_from_to leased "$kind" "$wt"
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
  local all short="" sahead="" sfree after loadfree efree t0 joining="" g key v held
  local est="" reest_at="" reest grace over="" overtold="" freed last="" standin quiet="" quiettold=""
  lease_queued="" # set once this take waits in the queue (RISA-2611)
  lease_start_ms # (waited: wall milliseconds since t0, lease_poll_sleep)
  lease_valid_kind "$kind" || { echo "lease: not a kind: $kind" >&2; return 64; }
  if [[ ${RISA_LEASES:-} == off ]]; then
    lease_kind=$kind lease_path="" lease_n=0
    return 0
  fi
  if [[ $kind == check && ${RISA_LEASE_NO_TESTS:-} == 1 ]]; then
    lease_kind=$kind lease_path="" lease_n=0
    lease_unleased_mark "$kind" "$label" # before the line: `lease wait` finds it once it shows (RISA-3707)
    echo "The check runs no test files: it takes no check lease (RISA-2939)." >&2
    return 0
  fi
  lease_dir_to dir "$kind"
  lease_slots_to slots "$kind"
  lease_poll_to poll "$kind"
  [[ -n $wait_max ]] || lease_wait_max_to wait_max "$kind"
  lease_short_after_to after "$kind"
  lease_all_slots_to all "$kind"
  [[ -d $dir ]] || mkdir -p "$dir"
  lease_joined=""
  lease_group=${lease_worktree:+worktree:$lease_worktree}
  lease_waiting_key=""
  lease_waiting_mark "$kind" "$label" 1
  while :; do
    lease_ps_clear # each round's holders afresh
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
    if lease_group_lease_to g "$kind" && lease_join "$kind" "$g" "$label"; then
      lease_waiting_clear
      lease_field_to v "$g" worktree
      echo "$v already holds $kind lease $lease_n: joined it rather than take another slot." >&2
      return 0
    fi
    if [[ -z $joining ]] && lease_group_waiter_to g "$kind"; then
      joining=$g key=$lease_waiting_key
      lease_waiting_clear
      lease_waiting_key=$key
      lease_field_to v "$g" worktree
      echo "$v already waits for a $kind lease: waiting with it rather than queue again." >&2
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
    lease_ahead_to ahead "$kind" || :
    # A quiet run holds every other take off (RISA-4065): its mark is ahead of
    # all, read with a queue ahead too, so the short slots stay held (RISA-4068).
    lease_quiet_ahead_to quiet "$kind" || :
    [[ -n $ahead ]] || ahead=$quiet
    prio_ahead=""
    v=""
    [[ -z $ahead ]] || lease_field_to v "$ahead" priority
    [[ $v != 1 ]] || prio_ahead=1
    # Holders still under the old path (the move, see the top) count against
    # the limit; taking then goes under a short mutex, so two takers here can't
    # both fill the last free place.
    lease_old_live_to old "$kind"
    if [[ -z $ahead ]] && ((old > 0)); then
      if lease_take_counted "$kind" "$label" "$slots" "$old"; then
        lease_waiting_clear
        [[ -n $announced ]] && echo "Took $kind lease $lease_n of $slots after waiting $(fmt_secs $((waited / 1000)))." >&2
        return 0
      fi
    fi
    # A load run over the load runs' limit claims no shared slot (RISA-2611).
    [[ -n $ahead ]] || ((old > 0)) || ! lease_load_may "$kind" $((wait_max * 1000)) "$t0" || for ((n = 1; n <= slots; n++)); do # (with old holders, only the counted take)
      if lease_claim "$kind" "$dir" "$n" && lease_write "$label"; then
        lease_claim_yields "$kind" lease_ahead_to && continue 2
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
    # leaves half the cores free (RISA-1614), or, with no more than the light
    # load gate's limit, as a stand-in for a load run holding a shared one
    # (RISA-3923), by the queue as a shared one.
    loadfree="" standin="" lease_stand_busy=""
    if [[ -z $ahead ]] && ((after > slots && old == 0)); then
      if lease_load_free; then loadfree=1; elif lease_stand_in_may "$kind"; then standin=1; fi
    fi
    if [[ -n $loadfree$standin ]]; then
      for ((n = slots + 1; n <= after; n++)); do
        if lease_claim "$kind" "$dir" "$n" && lease_write "$label"; then
          lease_claim_yields "$kind" lease_ahead_to && continue 2
          lease_waiting_clear
          if [[ -n $standin ]]; then
            echo "The $slots shared $kind leases are taken, a load run among them, and the 1-minute load $lease_l1 is within the light load gate's limit: took load-free $kind slot $n, standing in for the load run${announced:+, after waiting $(fmt_secs $((waited / 1000)))}." >&2
            return 0
          fi
          lease_free_cores_to v
          lease_cores_to held
          echo "The $slots shared $kind leases are taken${lease_load_run:+ or kept for checks} and the 1-minute load leaves $v of $held cores free: took load-free $kind slot $n${announced:+, after waiting $(fmt_secs $((waited / 1000)))}." >&2
          return 0
        fi
      done
    fi
    # A short check with the shared slots taken (or queued for) takes one of
    # its own, unless a short waiter is ahead of it; a long one never does.
    short="" sahead=""
    if ((all > after)) && lease_short_ok "$kind"; then
      short=1
      lease_ahead_short_to sahead "$kind" || :
      [[ -n $sahead ]] || sahead=$quiet
      [[ -n $sahead ]] || for ((n = after + 1; n <= all; n++)); do
        if lease_claim "$kind" "$dir" "$n" && lease_write "$label"; then
          lease_claim_yields "$kind" lease_ahead_short_to && continue 2
          lease_waiting_clear
          lease_expect_to v
          lease_short_max_to held
          echo "The $slots shared $kind leases are taken or queued for; as a short check (usual $(fmt_secs "$v"), under $(fmt_secs "$held")), took $kind lease $n, the short checks' own${announced:+, after waiting $(fmt_secs $((waited / 1000)))}." >&2
          return 0
        fi
      done
    fi
    lease_group_unlock # the claims are done this round
    for ((n = 1; n <= all; n++)); do
      lease_alive "$dir/$n" "$kind" || lease_take_over "$kind" "$n"
    done
    over=""
    ! lease_load_over "$kind" || over=1 # read after the take-overs: a dead load run's place is free
    free="" sfree=""
    for ((n = 1; n <= slots; n++)); do [[ -d $dir/$n ]] || free=1; done
    if ((old > 0)); then
      lease_held_to held "$kind"
      ((held + old < slots)) || free=""
    fi
    freed=""
    [[ -z $free || -n $ahead || -n $over ]] || freed=1 # one was just freed: take it at once
    efree=""
    if [[ -n $loadfree ]]; then
      for ((n = slots + 1; n <= after; n++)); do [[ -d $dir/$n ]] || efree=1; done
      [[ -z $efree ]] || freed=1 # a load-free one was just freed
    elif [[ -z $ahead && -z $lease_stand_busy ]] && ((old == 0)); then
      lease_stand_ins_to v "$kind"
      ((v == 0)) || freed=1 # a stand-in's was just freed (RISA-3923)
    fi
    if [[ -n $short ]]; then
      for ((n = after + 1; n <= all; n++)); do [[ -d $dir/$n ]] || sfree=1; done
      [[ -z $sfree || -n $sahead ]] || freed=1 # the short checks' own was just freed
    fi
    # Past the limit, one last round for the freed slot (a --wait 0 take gets a
    # stale lease it took over), then it gives up (RISA-3893).
    if [[ -n $freed ]]; then
      lease_clock
      waited=$((lease_now_ms - t0))
      ((waited < wait_max * 1000)) && continue
      [[ -n $last ]] || { last=1; continue; }
      v="a free one went to other takers each time"
      [[ -z $lease_load_busy ]] || v="another load run held the load runs' lock ($dir/.load-run)"
      echo "Gave up after $(fmt_secs $((waited / 1000))) waiting for a $kind lease (the limit: --wait, else $(lease_var "$kind" WAIT)); $v." >&2
      lease_waiting_clear
      return 75
    fi
    if [[ -z $announced ]]; then
      lease_waiting_mark "$kind" "$label" # in the queue now: a later taker yields to it
      if [[ -n $over ]]; then
        echo "Load runs hold all the shared $kind leases they may ($((slots - 1)) of $slots; the rest stays for checks); this load run waits for one of them to end, and checks go ahead of it meanwhile (up to $(fmt_secs "$wait_max")):" >&2
        overtold=1
      elif [[ -n $quiet ]]; then
        lease_line_to v "$quiet"
        echo "A quiet run holds new $kind takes off while it waits for a quiet machine and runs; waiting behind it (up to $(fmt_secs "$wait_max")): $v" >&2
        quiettold=1
      elif [[ -n $free && -n $prio_ahead ]]; then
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
      announced=1 lease_queued=1
      # A long wait re-estimates itself (RISA-3508): first past the estimate
      # plus a grace (60 s, at most the period), then every period.
      est=$lease_behind_wait reest_at=""
      lease_reestimate_to reest
      grace=$((reest < 60 ? reest : 60))
      [[ -z $est ]] || reest_at=$(((est + grace) * 1000))
    fi
    if [[ -n $over && -z $overtold ]]; then
      echo "Load runs hold all the shared $kind leases they may ($((slots - 1)) of $slots; the rest stays for checks); this load run waits on for one of them to end, and checks go ahead of it meanwhile." >&2
      overtold=1
    fi
    if [[ -n $quiet && -z $quiettold ]]; then
      lease_line_to v "$quiet"
      echo "Waiting behind a quiet run, which holds new $kind takes off: $v" >&2
      quiettold=1
    fi
    if [[ -n $prio_ahead && -z $yielded ]]; then
      lease_line_to v "$ahead"
      echo "Yielding to a landing's check: $v" >&2
      yielded=1
    fi
    lease_clock
    waited=$((lease_now_ms - t0))
    if [[ -n $reest_at ]] && ((waited >= reest_at)); then
      v=unknown
      [[ -z $est ]] || v="about $(fmt_secs "$est")"
      echo "Still waiting after $(fmt_secs $((waited / 1000))) (the last estimate: $v):" >&2
      lease_list "$kind" >&2
      lease_behind "$kind" >&2
      est=$lease_behind_wait
      reest_at=$((waited + reest * 1000))
    fi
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

# lease_claim_yields KIND AHEAD_FN → after a claim and its name file: give the
# slot back and say true when a waiter is ahead of this take now (AHEAD_FN:
# lease_ahead_to, or lease_ahead_short_to for the short slot; RISA-3706). The
# queue was read before the claim, so a waiter that marked itself between that
# read and the claim (a landing's check, under load) would be passed; one that
# marks itself after this read queued after the claim, and the slot is ours.
# Our waiting mark stays: the next round waits in the queue as before.
lease_claim_yields() {
  local _la
  "$2" _la "$1" || :
  [[ -n $_la ]] || return 1
  rm -f "$lease_path/name"
  rm -rf "$lease_path"
  lease_path="" lease_n=""
  return 0
}

# lease_reestimate → RISA_LEASE_REESTIMATE in whole seconds (default 300, at least 1).
lease_reestimate_to() {
  local _lv=${RISA_LEASE_REESTIMATE:-300}
  [[ $_lv =~ ^[0-9]+$ ]] && ((10#$_lv > 0)) || _lv=300
  printf -v "$1" '%d' "$((10#$_lv))"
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

# lease_unleased_mark KIND LABEL [WHY] → a lease-less take's record (RISA-2949): a
# holder's name file in <dir>/.unleased/<pid>/, with the result log's size as
# its from, for `lease wait` (lease_mine, lease_mine_from); lease_release clears it.
# WHY (default "no lease: no test files") follows the label in the holder line.
lease_unleased=""
lease_unleased_mark() {
  local d log wt from why=${3:-no lease: no test files}
  lease_dir_to d "$1"
  d+=/.unleased/${lease_pid:-$$}
  mkdir -p "$d" 2>/dev/null || return 0
  lease_result_log_to log "$1"
  lease_worktree_to wt
  lease_clock
  lease_my_pstart
  {
    printf 'kind=%s\nworktree=%s\ncheck=%s\npid=%s\ncmd=%s\npstart=%s\nstarted=%s\n' "$1" \
      "$wt" "${2//$'\n'/ } ($why)" "${lease_pid:-$$}" \
      "${lease_cmd-${0##*/}}" "$lease_my_start" "$lease_now"
    [[ -z $log ]] || { lease_bytes_to from "$log" && printf 'from=%s\n' "$from"; }
  } 2>/dev/null > "$d/name.tmp.$$" && mv "$d/name.tmp.$$" "$d/name" 2>/dev/null || { rm -rf "$d"; return 0; }
  lease_unleased=$d
}

# lease_unleased_drop → remove this process's lease-less record and forget it, and
# nothing else: a run that marked itself before its take (commands/browser.sh,
# RISA-2000) drops it once the take succeeds, so lease_release doesn't read the
# surviving record as the lease given away.
lease_unleased_drop() {
  [[ -z $lease_unleased ]] || rm -rf "$lease_unleased"
  lease_unleased=""
}

# lease_release → drop the lease this process took, synchronously, unless it
# was taken over (its name file names another pid). A lease whose name file
# is missing is still ours: we made the directory and nobody else has written
# one since. Safe to call twice, from an EXIT trap, and under errexit.
lease_release() {
  local p=$lease_path n=$lease_n owner j=$lease_joined given=""
  # A run whose command gave the lease back (give's record) owns it no more, and a
  # new taker's may have no name file yet (RISA-3689): only a name naming us counts.
  [[ -z $lease_unleased || ! -f $lease_unleased/name ]] || given=1
  lease_waiting_clear
  lease_ps_clear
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
    lease_field_to owner "$p" pid
    if [[ $owner != "${lease_pid:-$$}" ]]; then
      lease_group_unlock
      ${lease_say:-:} "Left $lease_kind lease $n to its holder."
      return 0
    fi
  fi
  lease_field_to owner "$p" pid
  if [[ -d $p && ((-z $owner && -z $given) || $owner == "${lease_pid:-$$}") ]]; then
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
# commands/browser.sh).
lease_kill_tree() {
  local c kids
  kids=$(pgrep -P "$1" 2>/dev/null || true)
  kill -TERM "$1" 2>/dev/null || true
  for c in $kids; do lease_kill_tree "$c"; done
}

lease_usage() { sed -n '2,17p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

lease_main() {
  set -euo pipefail
  local cmd=${1:-help} kind="" wait="" label="" pid="" watch="" num="" child="" rc worktree="" timeout=160
  (($#)) && shift
  case $cmd in
    take | release | give | run | hold | wait)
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
      [0-9]*) [[ $cmd == release || $cmd == give ]] || die "lease $cmd: unexpected $1"; num=$1; shift ;;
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
      local dir n all
      lease_pid=${pid:-$PPID} lease_kind=$kind
      lease_dir_to dir "$kind"
      if [[ -n $num ]]; then
        lease_path=$dir/$num lease_n=$num
        lease_release
      else
        lease_all_slots_to all "$kind"
        for ((n = 1; n <= all; n++)); do
          lease_path=$dir/$n lease_n=$n
          lease_release
        done
      fi
      ;;
    give)
      local dir owner u
      [[ -n $num && -n $pid ]] || die "lease give: give the lease's number and --pid P"
      lease_pid=$pid lease_kind=$kind
      lease_dir_to dir "$kind"
      lease_path=$dir/$num lease_n=$num
      lease_field_to owner "$lease_path" pid
      [[ -f $lease_path/name && $owner == "$pid" ]] || {
        lease_path="" lease_n=""
        echo "lease give: $kind lease $num isn't pid $pid's; nothing given" >&2
        exit 1
      }
      # P's record first, so `lease wait` never sees P gone between the two.
      u=$dir/.unleased/$pid
      mkdir -p "$u" && grep -vE '^(expect|group)=' "$lease_path/name" > "$u/name.tmp.$$" &&
        mv -f "$u/name.tmp.$$" "$u/name" || { rm -rf "$u"; die "lease give: can't record pid $pid's run in $u"; }
      lease_release
      ;;
    run)
      (($#)) || die "lease run: give a command after --"
      trap lease_release EXIT
      trap '[[ -n $child ]] && lease_kill_tree "$child"; exit 143' TERM
      trap '[[ -n $child ]] && lease_kill_tree "$child"; exit 130' INT
      lease_take "$kind" "${label:-$*}" "$wait" || exit
      unset RISA_LEASE_PRIORITY RISA_LEASE_EXPECT RISA_LEASE_NO_TESTS # the command's own leases take no priority, nor its time, nor its no-tests pass
      # A check's load gate passes one expected under the short take's bound with no
      # durations table (load-gate.ts, RISA-3322): the bound, read here alone.
      if [[ $kind == check ]]; then lease_short_max_to short_max; export RISA_LOAD_CHECK_SHORT=$short_max; fi
      # A take that queued: its command (check-run.sh) skips the load gate (RISA-2611).
      if [[ -n ${lease_queued:-} ]]; then export RISA_LEASE_QUEUED=1; else unset RISA_LEASE_QUEUED; fi
      # The lease its command may give back mid-run (give, RISA-3674); a give's record goes at our exit.
      if [[ -n $lease_path && -z $lease_joined ]]; then
        export RISA_LEASE_HELD="$kind $lease_n $$"
        lease_unleased=${lease_path%/*}/.unleased/$$
      else
        unset RISA_LEASE_HELD
      fi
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
      [[ -n $worktree ]] || lease_here_to worktree
      lease_wait "$kind" "$worktree" "$timeout" || exit
      ;;
    help | -h | --help) lease_usage ;;
    *) lease_usage >&2; exit 64 ;;
  esac
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then lease_main "$@"; fi
