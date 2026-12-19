#!/usr/bin/env bash
# risa lease run: run a stress or load script under a check lease (RISA-1485).
#
#   lease-run.sh run [--quiet] [--expect S] [--wait S] [--label L] -- cmd…
#
# A flake hunt's 40 busy loops on 16 cores once took check leases from about a
# minute to ten across every lane. So a load test takes a check lease first (it
# waits its turn like a check; --expect S gives the queue its expected seconds,
# as RISA_LEASE_EXPECT does, else the queue's rules stand; one under
# RISA_LEASE_SHORT, as a one-file repro's, takes the short checks' slot past long
# holders and waiters, RISA-1842; load runs hold at most all but one of the shared
# check slots, so a check always has one, RISA-2611), and runs with
# RISA_FREE_CORES set to the cores the 1-minute load leaves free (at least 1;
# lease.sh's lease_free_cores): the script starts no more workers than that. The command runs in a process
# group of its own; when it ends, fails or is stopped (TERM, INT), that group
# and every process under the command get TERM, then KILL for any left after
# RISA_LEASE_KILL_WAIT seconds (default 5), then the lease is released.
# Exits with the command's code (143 on TERM, 130 on INT, 75 when no lease came).
#
# --quiet (RISA-4065): a timing run gets a quiet machine of its own. Before its
# take it marks itself a quiet run (lease.sh's Quiet runs): while the 1-minute
# load is within RISA_LEASE_QUIET_NEAR (default twice the bound below), and from
# its command's start to its end, every other check take but a landing's queues
# behind it, so as the checks already held end, the load falls; no running work
# is stopped. Above that, it waits as a load run and holds no check off (RISA-4073:
# a timing pass held every check off for its 20-minute ceiling at a load that
# never neared its bound). Once it holds its lease it
# waits, polling as a waiter, for the 1-minute load to fall to at most
# RISA_LEASE_QUIET_LOAD (default a quarter of the cores, at least 1), up to
# RISA_LEASE_QUIET_MAX seconds from its start (default 1200), or until the load
# shows no way there before that ceiling (RISA-4614: a run waited 20 minutes at a
# load of 22-32 while two checks held leases, then ran at 32.19): each
# RISA_LEASE_QUIET_LOOK seconds (default 180, by when a 1-minute load has lost 95%
# of any work that ended) the load's fall since the last look, kept up to the
# ceiling, must reach the bound. While its hold stands and another lease is held
# it waits on, since that holder's end brings the load down. Then it runs either
# way: the command gets RISA_QUIET_LOAD, the 1-minute load it started at, and
# RISA_QUIET (1 when that was within the bound, else 0), and a line says both.
# The hold ends with the run. A timing pass once polled 3 h for a 1-minute load
# of 4 while other loops' checks kept it at 4.4-143; the gate opened 4 times.

# shellcheck source=lease.sh
source "$(dirname "${BASH_SOURCE[0]}")/lease.sh"

lease_run_usage() { sed -n '2,4p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

# lease_run_quiet_bounds → set lease_run_bound and lease_run_near, the quiet
# bound and the load its hold starts at, in hundredths.
lease_run_bound="" lease_run_near=""
lease_run_quiet_bounds() {
  local cores
  lease_cores_to cores
  lease_x100_to lease_run_bound "${RISA_LEASE_QUIET_LOAD:-}"
  [[ -n $lease_run_bound ]] && ((lease_run_bound > 0)) || lease_run_bound=$((cores * 25 > 100 ? cores * 25 : 100))
  lease_x100_to lease_run_near "${RISA_LEASE_QUIET_NEAR:-}"
  [[ -n $lease_run_near ]] && ((lease_run_near >= lease_run_bound)) || lease_run_near=$((lease_run_bound * 2))
}

# lease_run_holders_to OUT → the other live leases of every kind, one lease_line
# each, joined by "; " (nothing when there are none).
lease_run_holders_to() {
  local _rd _rk _rl _rout="" _rroot=${RISA_LEASE_ROOT:-$loops/.lease}
  lease_ps_clear
  for _rd in "$_rroot"/*/*/ ${RISA_BROWSER_LEASES:+"$RISA_BROWSER_LEASES"/*/}; do
    _rd=${_rd%/}
    [[ ${_rd##*/} =~ ^[0-9]+$ && -d $_rd && $_rd != "$lease_path" ]] || continue
    _rk=browser
    [[ $_rd != "$_rroot"/* ]] || { _rk=${_rd%/*}; _rk=${_rk##*/}; }
    lease_live "$_rd" "$_rk" || continue
    lease_line_to _rl "$_rd"
    _rout+="${_rout:+; }$_rl"
  done
  printf -v "$1" '%s' "$_rout"
}

# lease_run_quiet_wait T0_MS → wait for the 1-minute load to fall to the quiet
# bound, up to RISA_LEASE_QUIET_MAX seconds after T0_MS, or until a look finds
# the load not on its way there (RISA-4614, see the top); then export
# RISA_QUIET_LOAD and RISA_QUIET and say what load the run starts at.
lease_run_quiet_wait() {
  local start=$1 cores bound=$lease_run_bound max look poll l1 waited=0 told="" from_ms="" from_l1 fall holders="" noway=""
  lease_cores_to cores
  max=${RISA_LEASE_QUIET_MAX:-1200}
  [[ $max =~ ^[0-9]+$ ]] || max=1200
  look=${RISA_LEASE_QUIET_LOOK:-180}
  [[ $look =~ ^[1-9][0-9]*$ ]] || look=180
  lease_poll_to poll check
  while :; do
    lease_loads
    lease_x100_to l1 "$lease_l1"
    [[ -z $l1 ]] || ((l1 > bound)) || break
    if [[ -z $l1 ]]; then
      echo "Quiet run: can't read the 1-minute load; running now." >&2
      break
    fi
    if [[ -z $told ]]; then
      echo "Quiet run: waiting for the 1-minute load $lease_l1 to fall to $(lease_run_load "$bound") on $cores cores (up to $(fmt_secs "$max") from the start), holding new check takes off while it is within $(lease_run_load "$lease_run_near")." >&2
      told=1
    fi
    lease_clock
    if [[ -z $from_ms ]]; then
      from_ms=$lease_now_ms from_l1=$l1
    elif ((lease_now_ms - from_ms >= look * 1000 && lease_now_ms - start < max * 1000)); then
      fall=$((from_l1 - l1))
      if ((fall * (start + max * 1000 - lease_now_ms) < (l1 - bound) * (lease_now_ms - from_ms))); then
        lease_run_holders_to holders
        if ((l1 > lease_run_near)) || [[ -z $holders ]]; then
          noway="$(lease_run_load "$from_l1") to $lease_l1 in $(fmt_secs $(((lease_now_ms - from_ms) / 1000)))"
          waited=$((lease_now_ms - start))
          break
        fi
      fi
      from_ms=$lease_now_ms from_l1=$l1
    fi
    lease_poll_sleep "$poll" $((max * 1000)) "$start" || break
  done
  RISA_QUIET_LOAD=${lease_l1:-unread} RISA_QUIET=0
  if [[ -n $l1 ]] && ((l1 <= bound)); then
    RISA_QUIET=1
    echo "Quiet run: running at a 1-minute load of $lease_l1, within $(lease_run_load "$bound")${told:+, after waiting $(fmt_secs $((waited / 1000)))}." >&2
  else
    if [[ -n $noway ]]; then
      echo "Quiet run: the 1-minute load went from $noway, no way to $(lease_run_load "$bound") before the ceiling ($(fmt_secs "$max")); ending the wait after $(fmt_secs $((waited / 1000))), running at $lease_l1. Leases held: ${holders:-none but its own}." >&2
    elif [[ -n $l1 ]]; then
      echo "Quiet run: past its ceiling ($(fmt_secs "$max")), running anyway at a 1-minute load of $lease_l1, over $(lease_run_load "$bound")." >&2
    fi
    echo "This is NOT a quiet timing (RISA_QUIET=0): read its times as a busy machine's." >&2
  fi
  export RISA_QUIET_LOAD RISA_QUIET
}
# lease_run_load X100 → hundredths as a load (4.00).
lease_run_load() { printf '%d.%02d' $(($1 / 100)) $(($1 % 100)); }

# lease_run_left PGID PIDS… → the processes still running (not zombies) in
# group PGID or among PIDS, one per line.
lease_run_left() {
  local g=$1
  shift
  ps -A -o pid= -o pgid= -o stat= 2>/dev/null | awk -v g="$g" -v p=" $* " '
    $3 !~ /^Z/ && ($2 == g || index(p, " " $1 " ")) { print $1 }'
}

# lease_run_gone PGID PIDS… → wait up to RISA_LEASE_KILL_WAIT seconds (default
# 5) for the group and PIDS to end; fails if any still run.
lease_run_gone() {
  local end
  end=$(($(date +%s) + ${RISA_LEASE_KILL_WAIT:-5}))
  while [[ -n $(lease_run_left "$@") ]]; do
    (($(date +%s) < end)) || return 1
    sleep 0.1
  done
}

# lease_run_stop → TERM the command's tree and process group, once; wait for
# them (RISA_LEASE_KILL_WAIT), then KILL what is left, so a worker that ignores
# TERM can't load the machine after the lease is released (RISA-1573). The
# tree is listed before the TERM: a child whose parent dies goes to init.
lease_run_child=""
lease_run_stop() {
  local c=$lease_run_child pids p
  [[ -n $c ]] || return 0
  lease_run_child=""
  pids=$(pid_tree "$c")
  lease_kill_tree "$c"
  kill -TERM -- "-$c" 2>/dev/null || true
  # shellcheck disable=SC2086 # pids is a list
  lease_run_gone "$c" $pids && return 0
  kill -KILL -- "-$c" 2>/dev/null || true
  # shellcheck disable=SC2086
  for p in $(lease_run_left "$c" $pids); do kill -KILL "$p" 2>/dev/null || true; done
  # shellcheck disable=SC2086
  RISA_LEASE_KILL_WAIT=2 lease_run_gone "$c" $pids || true
}

lease_run_main() {
  set -euo pipefail
  local cmd=${1:-help} wait="" label="" expect="" quiet="" rc t0
  (($#)) && shift
  case $cmd in
    run) ;;
    help | -h | --help) lease_run_usage; return 0 ;;
    *) lease_run_usage >&2; exit 64 ;;
  esac
  while (($#)); do
    case $1 in
      --wait) wait=${2:?--wait S}; shift 2 ;;
      --label) label=${2:?--label L}; shift 2 ;;
      --expect) expect=${2:?--expect S}; shift 2 ;;
      --quiet) quiet=1; shift ;;
      --) shift; break ;;
      *) die "lease run: unknown argument $1 (the command goes after --)" ;;
    esac
  done
  (($#)) || die "lease run: give a command after --"
  [[ -z $wait || $wait =~ ^[0-9]+$ ]] || die "lease run: --wait takes whole seconds"
  [[ -z $expect || $expect =~ ^[0-9]+$ ]] || die "lease run: --expect takes whole seconds"
  [[ -z $expect ]] || export RISA_LEASE_EXPECT=$expect
  trap 'lease_run_stop; lease_quiet_clear; lease_release' EXIT
  trap 'lease_run_stop; exit 143' TERM
  trap 'lease_run_stop; exit 130' INT
  lease_load_run=1
  lease_clock
  t0=$lease_now_ms
  [[ -z $quiet ]] || lease_run_quiet_bounds
  [[ -z $quiet ]] || lease_quiet_mark check "${label:-quiet: $*}" "$lease_run_near" || die "lease run: can't mark the quiet run"
  lease_take check "${label:-load: $*}" "$wait" || exit
  unset RISA_LEASE_PRIORITY RISA_LEASE_EXPECT # the command's own leases take no priority, nor its time
  if [[ -n $quiet ]]; then
    lease_run_quiet_wait "$t0"
    export RISA_LEASE_QUIET_RUN=$$ # the command's own takes pass the hold
    lease_quiet_running              # which stands from here to its end
  fi
  RISA_FREE_CORES=$(lease_free_cores)
  export RISA_FREE_CORES
  echo "Running under a check lease with RISA_FREE_CORES=$RISA_FREE_CORES: start no more workers than that." >&2
  set -m # the command gets a process group of its own
  "$@" <&0 &
  lease_run_child=$!
  set +m
  set +e
  wait "$lease_run_child"
  rc=$?
  set -e
  exit "$rc"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then lease_run_main "$@"; fi
