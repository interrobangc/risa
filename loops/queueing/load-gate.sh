# The load gate for shell scripts: its reading (load_gate) and the wait for it (load_gate_wait).
# Source it after loops/shared/lib.sh, whose loops_lib_dir and load_avg it uses; what queueing is
# and must never know is in PAGE.md. The poll is in the shell on purpose: it starts no Node (RISA-4594).
# shellcheck shell=bash

# load_gate → "<busy|ok|off|unread> <load> <threshold> <cores> <ceiling>" (load-gate.ts decides; busy is
# the 5-minute load over RISA_LOAD_BUSY, default twice the cores); a missing or failing module
# reads as unread (not busy). A caller whose work may be small names a module of its own in
# load_gate_module, which says so to load-gate.ts and prints the same line.
load_gate() {
  local s out
  s=${load_gate_module:-"$loops_lib_dir/queueing/load-reading.ts"}
  out=$([[ -f $s ]] && node "$s" 2>/dev/null || true)
  echo "${out:-unread - - - -}"
}

# load_gate_wait WHAT: while the machine is busy, poll (RISA_LOAD_POLL, 15 s)
# for at most RISA_LOAD_WAIT (600 s), then go ahead and say so. Once it has
# said busy, an unread load (the file replaced or briefly missing) keeps it
# waiting (RISA-1022); unread from the start goes ahead. A caller's
# load_wait_name names where its bound came from in the first line (else
# RISA_LOAD_WAIT). Sets load_waited to
# the seconds waited, and load_gated to "trend" when the trend rule below
# started it early (else empty). RISA_LOAD_GATE=off or RISA_LEASES=off waits for
# nothing. Always returns 0.
#
# The trend (RISA-3314): the wait only pays while the load falls; a load the
# sessions themselves hold up never does, and waiting it out only delays them.
# So each RISA_LOAD_TREND seconds (150) of the wait is judged at its end: the
# 5-minute load must be under its reading at the window's start and the
# 1-minute load (load_read) under the 5-minute one. Either not, it goes
# ahead at once and says the load isn't falling; both, a new window starts.
#
# A load plainly rising doesn't wait the window out (RISA-2714): LOAD_RISING_POLLS busy
# readings in a row with the 1-minute load over the 5-minute one, and the 5-minute one
# not under the reading before, end the wait, said in one line and load_gated "trend"
# too. One reading that isn't so starts the count again; with no 1-minute load, the
# window alone judges. Four: over 40 sampled minutes (2026-12-14) it ended 18 of the 23
# simulated waits the window ended, 58 s sooner on average, and 1 of 55 whose load
# dropped; five ended 3 of the 23, three cut 2 of the 55.
#
# A load that already fell doesn't wait for the 5-minute one to follow (RISA-2714): that
# one lags minutes behind, so LOAD_UNDER_POLLS busy readings in a row with the 1-minute
# load at or under the limit (so under the 5-minute one: falling) end the wait, load_gated
# left empty. Two, so one low reading between two bursts doesn't.
#
# Each line ending a wait ends with the loads then and the rising polls it counted
# (load_end_read; RISA-3935), so a later look can check the rule against real waits:
# load_end is "<5-minute> <1-minute> <rising polls>" (`unread` for a load it lacks),
# empty when nothing was waited.
#
# Only its first reading starts Node (load_gate, RISA-4594): what else the gate judges by
# (its limit, whether the work is small, off) holds for the whole wait, so once it said busy each
# poll reads the loads in the shell (load_read) against that reading's limit.
#
# What it waited on goes to load_wait_on, "the 5-minute load <load>, over <threshold>"
# at its first busy reading (empty when nothing was waited), for the caller's log line.
LOAD_RISING_POLLS=4
LOAD_UNDER_POLLS=2
load_waited=0 load_gated="" load_end="" load_end_say="" load_wait_on=""
load_gate_wait() {
  local what=$1 max=${RISA_LOAD_WAIT:-600} poll=${RISA_LOAD_POLL:-15} t0 state l thr _c said=""
  local bl="" trend=${RISA_LOAD_TREND:-150} w0="" wl="" m1 now rising=0 under=0 pl="" load_one="" load_five=""
  load_waited=0 load_gated="" load_end="" load_end_say="" load_wait_on=""
  [[ ${RISA_LOAD_GATE:-} == off || ${RISA_LEASES:-} == off ]] && return 0
  [[ $max =~ ^[0-9]+$ ]] || max=600
  [[ $trend =~ ^[0-9]+$ && $trend -gt 0 ]] || trend=150
  t0=$(date +%s)
  read -r state l thr _c <<< "$(load_gate)"
  # The 1-minute load beside the gate's reading; later polls read both at once.
  [[ $state != busy ]] || load_read
  while [[ $state == busy || ($state == unread && -n $said) ]]; do
    # An unread poll keeps the last busy reading for the messages, not for load_end.
    if [[ $state == busy ]]; then bl=$l; else l=$bl; fi
    now=$(date +%s)
    load_waited=$((now - t0))
    if [[ -z $said ]]; then
      echo "The machine is busy (5-minute load $l, over $thr): waiting up to ${max}s before $what (${load_wait_name:-RISA_LOAD_WAIT})…"
      load_wait_on="the 5-minute load $l, over $thr"
      said=1
    fi
    if ((load_waited >= max)); then
      load_end_read "$state" "$l" "$rising"
      echo "Gave up waiting for the load after ${load_waited}s (still $l, over $thr): starting $what anyway. $load_end_say"
      return 0
    fi
    if [[ $state == busy ]]; then
      m1=$load_one
      if [[ -n $m1 ]] && ! load_lt "$thr" "$m1"; then under=$((under + 1)); else under=0; fi
      if ((under >= LOAD_UNDER_POLLS)); then
        load_end_read busy "$l" "$rising"
        echo "The 1-minute load is down to $m1, not over $thr on $under polls in a row (the 5-minute load, $l, lags) after ${load_waited}s: starting $what. $load_end_say"
        return 0
      fi
      if [[ -n $m1 ]] && load_lt "$l" "$m1" && { [[ -z $pl ]] || ! load_lt "$l" "$pl"; }; then
        rising=$((rising + 1))
      else
        rising=0
      fi
      pl=$l
      if ((rising >= LOAD_RISING_POLLS)); then
        load_end_read busy "$l" "$rising"
        echo "The load is rising (5-minute load $l, 1-minute $m1, on $rising polls in a row; over $thr) after ${load_waited}s: starting $what now. $load_end_say"
        load_gated=trend
        return 0
      fi
      if [[ -z $w0 ]]; then
        w0=$now wl=$l
      elif ((now - w0 >= trend)); then
        if ! load_lt "$l" "$wl" || { [[ -n $m1 ]] && ! load_lt "$m1" "$l"; }; then
          load_end_read busy "$l" "$rising"
          echo "The load isn't falling (5-minute load $l, was $wl ${trend}s ago; 1-minute ${m1:--}; over $thr) after ${load_waited}s: starting $what now (RISA_LOAD_TREND). $load_end_say"
          load_gated=trend
          return 0
        fi
        w0=$now wl=$l
      fi
    fi
    sleep "$poll"
    # A caller's step on each poll (commands/new.sh: its slot claim's progress, RISA-2913).
    [[ -z ${load_wait_tick-} ]] || $load_wait_tick
    load_read
    l=${load_five:--} state=ok
    if [[ -z $load_five ]]; then state=unread; elif load_lt "$thr" "$l"; then state=busy; fi
  done
  # Never busy: no wait (reading the load itself can cross a second).
  [[ -n $said ]] || return 0
  load_waited=$(($(date +%s) - t0))
  load_end_read "$state" "$l" "$rising"
  echo "The load dropped to $l (threshold $thr) after ${load_waited}s: starting $what. $load_end_say"
  return 0
}

# load_ceiling_wait WHAT MAX READING: while the load is over the ceiling (load-gate.ts), wait for at
# most MAX seconds, then go ahead and say so. It is for what starts on a high load without
# load_gate_wait: a slice start, a check on a slot another freed (RISA-6117). A load that rises
# or stands still doesn't end it: over the ceiling that is the reason to wait. READING is load_gate's
# line, for the ceiling; work it calls small, a gate turned off and a load that can't be read
# at the start wait for nothing. The loads are read in the shell. It ends once the 5-minute load is
# not over the ceiling, or the 1-minute one isn't on LOAD_UNDER_POLLS polls in a row, the other lagging.
# Those that waited end one at a time, at that and at MAX alike (load_turn): together they would only
# raise the load again. One whose turn hasn't come LOAD_TURN_MOST seconds after MAX goes without.
# Said again about once a minute. Sets what load_gate_wait sets, load_gated always empty, and
# load_gave_up to what it still was at MAX, else empty: whom to tell is the caller's. Always 0.
LOAD_TURN=30
LOAD_TURN_MOST=300
load_gave_up=""
load_ceiling_wait() {
  local what=$1 max=$2 poll=${RISA_LOAD_POLL:-15} state l thr _c most t0 now said under=0 bl="" load_one="" load_five=""
  load_waited=0 load_gated="" load_end="" load_end_say="" load_wait_on="" load_gave_up=""
  [[ ${RISA_LOAD_GATE:-} != off && ${RISA_LEASES:-} != off ]] || return 0
  read -r state l thr _c most <<< "$3"
  [[ $most =~ ^[0-9]+([.][0-9]+)?$ && $state != off ]] || return 0
  # Over its limit and not busy: small.
  [[ $state != ok || ! $l =~ ^[0-9]+([.][0-9]+)?$ ]] || ! load_lt "$thr" "$l" || return 0
  [[ $max =~ ^[0-9]+$ ]] || max=600
  t0=$(date +%s) said=$t0
  load_read
  [[ -n $load_five ]] && load_lt "$most" "$load_five" || return 0
  load_wait_on="the 5-minute load $load_five, over $most"
  echo "The machine is far too busy (5-minute load $load_five, over $most, the most anything starts on): waiting up to ${max}s before $what…"
  while :; do
    [[ -z $load_five ]] || bl=$load_five
    now=$(date +%s)
    load_waited=$((now - t0))
    if [[ -n $load_one ]] && ! load_lt "$most" "$load_one"; then under=$((under + 1)); else under=0; fi
    if ((under >= LOAD_UNDER_POLLS)) || { [[ -n $load_five ]] && ! load_lt "$most" "$load_five"; }; then
      if load_turn "$now" || ((load_waited >= max + LOAD_TURN_MOST)); then
        load_end_read ok "$bl" 0
        echo "The load is down after ${load_waited}s (over $most, the most anything starts on, before): starting $what. $load_end_say"
        return 0
      fi
    elif ((load_waited >= max)) && { load_turn "$now" || ((load_waited >= max + LOAD_TURN_MOST)); }; then
      load_end_read busy "$bl" 0
      load_gave_up="the 5-minute load $bl, over $most, after ${load_waited}s"
      echo "Gave up waiting for the load after ${load_waited}s (still $bl, over $most): starting $what anyway. $load_end_say"
      return 0
    fi
    if ((now - said >= 60)); then
      echo "Still waiting for the load, or a turn after it, before $what (5-minute load $bl; the most is $most), ${load_waited}s of about ${max}s."
      said=$now
    fi
    sleep "$poll"
    [[ -z ${load_wait_tick-} ]] || $load_wait_tick
    load_read
  done
}

# load_turn NOW: whether what waited over the ceiling may start at NOW (epoch seconds): the first on
# this machine to ask in each LOAD_TURN seconds. A turn is a folder named for its stretch of time,
# beside the machine's leases, so nothing holds one and none is ever taken back; the one that gets
# it clears the earlier ones. No folder can be made: no turns, so it may.
load_turn() {
  local root=${RISA_LEASE_ROOT:-${machine_file:-$loops/.lease}} dir turn=$(($1 / LOAD_TURN)) old
  dir=$(dirname "$root")/.load-turns
  mkdir -p "$dir" 2> /dev/null || return 0
  _mkdir_excl "$dir/$turn" || { [[ -e $dir/$turn ]] && return 1 || return 0; }
  for old in "$dir"/*; do
    [[ ! ${old##*/} =~ ^[0-9]+$ ]] || ((${old##*/} >= turn)) || rmdir "$old" 2> /dev/null || true
  done
}

# load_end_read STATE LOAD RISING: a wait's end (load_gate_wait) → load_end and its
# words, load_end_say. The 5-minute load is LOAD unless STATE is unread or it isn't a
# number; the 1-minute one is the last poll's (load_one).
load_end_read() {
  local five=unread one=${load_one:-unread}
  [[ $1 != unread && $2 =~ ^[0-9]+([.][0-9]+)?$ ]] && five=$2
  load_end="$five $one $3"
  load_end_say="At its end: 5-minute load $five, 1-minute $one; $3 rising polls in a row."
}

# load_lt A B → true when the load A is under B (plain decimal numbers), in the shell alone.
load_lt() {
  local ai=${1%%.*} bi=${2%%.*} af="" bf=""
  [[ $1 != *.* ]] || af=${1#*.}
  [[ $2 != *.* ]] || bf=${2#*.}
  af=${af}000000 bf=${bf}000000
  ((10#$ai < 10#$bi || (10#$ai == 10#$bi && 10#${af:0:6} < 10#${bf:0:6})))
}

# load_read → sets load_five and load_one, the 5- and 1-minute loads, from where the gate
# reads (loops/shared/load.ts's parseLoad: RISA_LOAD_FILE's numbers, else the OS's). Both empty when
# a number is unreadable; one number alone is the 5-minute load. A wait reads it on each poll
# (RISA-4594), so it starts no process but macOS's sysctl.
load_read() {
  local text="" w words=()
  load_one="" load_five=""
  if [[ -n ${RISA_LOAD_FILE:-} ]]; then
    IFS= read -r -d '' text 2> /dev/null < "$RISA_LOAD_FILE" || true
  elif [[ -r /proc/loadavg ]]; then
    read -r -a words < /proc/loadavg || true
    text="${words[*]:0:3}"
  else
    text=$(LC_ALL=C sysctl -n vm.loadavg 2> /dev/null) || text=$(load_avg)
  fi
  read -r -d '' -a words <<< "${text//[\{\},]/ }" || true
  ((${#words[@]})) || return 0
  for w in "${words[@]}"; do [[ $w =~ ^[0-9]+([.][0-9]+)?$ ]] || return 0; done
  load_five=${words[0]}
  if ((${#words[@]} >= 2)); then load_one=${words[0]} load_five=${words[1]}; fi
  # As the gate prints it: 24.30 is 24.3.
  while [[ $load_five == *.*0 ]]; do load_five=${load_five%0}; done
  load_five=${load_five%.}
}
