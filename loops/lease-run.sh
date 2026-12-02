#!/usr/bin/env bash
# risa lease run: run a stress or load script under a check lease (RISA-1485).
#
#   lease-run.sh run [--expect S] [--wait S] [--label L] -- cmd…
#
# A flake hunt's 40 busy loops on 16 cores once took check leases from about a
# minute to ten across every lane. So a load test takes a check lease first (it
# waits its turn like a check; --expect S gives the queue its expected seconds,
# as RISA_LEASE_EXPECT does, else the queue's rules stand), and runs with
# RISA_FREE_CORES set to the cores the 1-minute load leaves free (at least 1):
# the script starts no more workers than that. The command runs in a process
# group of its own; when it ends, fails or is stopped (TERM, INT), that group
# and every process under the command get TERM, then KILL for any left after
# RISA_LEASE_KILL_WAIT seconds (default 5), then the lease is released.
# Exits with the command's code (143 on TERM, 130 on INT, 75 when no lease came).

# shellcheck source=lease.sh
source "$(dirname "${BASH_SOURCE[0]}")/lease.sh"

# lease_free_cores → the cores minus the 1-minute load, rounded up; at least 1.
lease_free_cores() {
  local cores l1 busy
  cores=$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 1)
  [[ $cores =~ ^[0-9]+$ ]] || cores=1
  read -r l1 _ <<< "$(load_avg)"
  busy=${l1%%.*}
  [[ $busy =~ ^[0-9]+$ ]] || busy=0
  [[ $l1 == *.* && ${l1#*.} =~ [1-9] ]] && busy=$((busy + 1))
  echo $((cores - busy > 0 ? cores - busy : 1))
}

lease_run_usage() { sed -n '2,4p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

# lease_run_tree PID → PID and every process under it, one per line.
lease_run_tree() {
  local c
  echo "$1"
  for c in $(pgrep -P "$1" 2>/dev/null || true); do lease_run_tree "$c"; done
}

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
  pids=$(lease_run_tree "$c")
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
  local cmd=${1:-help} wait="" label="" expect="" rc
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
      --) shift; break ;;
      *) die "lease run: unknown argument $1 (the command goes after --)" ;;
    esac
  done
  (($#)) || die "lease run: give a command after --"
  [[ -z $wait || $wait =~ ^[0-9]+$ ]] || die "lease run: --wait takes whole seconds"
  [[ -z $expect || $expect =~ ^[0-9]+$ ]] || die "lease run: --expect takes whole seconds"
  [[ -z $expect ]] || export RISA_LEASE_EXPECT=$expect
  trap 'lease_run_stop; lease_release' EXIT
  trap 'lease_run_stop; exit 143' TERM
  trap 'lease_run_stop; exit 130' INT
  lease_take check "${label:-load: $*}" "$wait" || exit
  unset RISA_LEASE_PRIORITY RISA_LEASE_EXPECT # the command's own leases take no priority, nor its time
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
