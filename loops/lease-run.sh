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
# and every process under the command are killed, then the lease is released.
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

# lease_run_stop → kill the command's process group and its tree, once.
lease_run_child=""
lease_run_stop() {
  local c=$lease_run_child
  [[ -n $c ]] || return 0
  lease_run_child=""
  lease_kill_tree "$c"
  kill -TERM -- "-$c" 2>/dev/null || true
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
