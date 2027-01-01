#!/usr/bin/env bash
# risa lease run: run a stress or load script under a check lease (RISA-1485).
#
#   lease-run.sh run [--quiet] [--in-group] [--borrow] [--expect S] [--wait S] [--label L] -- cmd…
#
# A flake hunt's 40 busy loops on 16 cores once took check leases from about a
# minute to ten across every lane. So a load test takes a check lease first (it
# waits its turn like a check; --expect S gives the queue its expected seconds,
# as RISA_LEASE_EXPECT does, else the queue's rules stand; one under
# RISA_LEASE_SHORT, as a one-file repro's, takes the short checks' slot past long
# holders and waiters, RISA-1842; load runs hold at most all but one of the shared
# check slots, so a check always has one, RISA-2611), and runs with
# RISA_FREE_CORES set to the cores the 1-minute load leaves free (at least 1): the script starts no more workers than that. The command runs in a process
# group of its own; when it ends, fails or is stopped (TERM, INT), that group
# and every process under the command get TERM, then KILL for any left after
# RISA_LEASE_KILL_WAIT seconds (default 5), then the lease is released.
# Exits with the command's code (143 on TERM, 130 on INT, 75 when no lease came).
#
# --in-group (RISA-5772, a job's): the command stays in the caller's process group, so the KILL that
# ends a stopped job's group reaches it too. Where that group is the job's alone (this script leads it, or
# is the one child of the job's wrapper that does, RISA_JOB_GROUP), what the command left running in it is
# ended before the lease is let go; in any other group only the command's own tree is. One run through
# shared/noted-run.ts that died on a signal ends this script by the same one, so the job's record says so.
#
# --borrow (RISA-5817): the caller holds a check lease that outlasts the command, so none is taken, and the
# caller's free cores stand; all else is as above, what the command left running ended too.
#
# Over the load's ceiling (queueing/load-gate.sh's load_ceiling_wait; RISA-6117) the command waits, its lease
# held, as a check's tests do, up to RISA_LOAD_WAIT, then goes ahead and is reported (RISA-6305: queued
# typechecks and simulator boots started at any load, and mmm reached 717 on 10 cores). Not under
# --borrow, whose lease has started already, nor --quiet, which waits for far less.
#
# --quiet (RISA-4065): a timing run gets a quiet machine of its own. Before its
# take it marks itself a quiet run: while the 1-minute load is within
# RISA_LEASE_QUIET_NEAR (default twice the bound below), and from its command's start to
# its end, every other check take but a landing's queues behind it, so as the checks
# already held end, the load falls; no running work is stopped. Once it holds its lease
# it waits for the load to fall to at most RISA_LEASE_QUIET_LOAD (default a quarter of the
# cores, at least 1), up to RISA_LEASE_QUIET_MAX seconds from its start (default 1200), or
# until a look each RISA_LEASE_QUIET_LOOK seconds (default 180) shows no way there. Then
# it runs either way: the command gets RISA_QUIET_LOAD, the 1-minute load it started at,
# and RISA_QUIET (1 when that was within the bound, else 0), and a line says both. The hold
# ends with the run. The rules: queueing/quiet.ts and queueing/lease-admit.ts.

# shellcheck source=lease.sh
source "$(dirname "${BASH_SOURCE[0]}")/lease.sh"
# shellcheck source=queueing/load-gate.sh
source "$(dirname "${BASH_SOURCE[0]}")/queueing/load-gate.sh"

lease_run_usage() { sed -n '2,4p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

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
lease_run_in_group="" # 1 with --in-group
lease_run_signal=""   # the file naming the signal the command died on
# lease_run_group → in a group that is the job's alone, its processes but this script, the wrapper above
# it and what this script itself runs beside the command; in any other, none.
lease_run_group() {
  ps -A -o pid= -o ppid= -o pgid= -o stat= 2>/dev/null | awk -v self="$$" -v job="${lease_run_job:-}" '
    { up[$1] = $2; group[$1] = $3; if ($4 ~ /^Z/) dead[$1] = 1 }
    END {
      g = group[self]
      if (g != self && !(g == job && up[self] == job)) exit
      for (p in up) {
        if (group[p] != g || p == self || p == g || p in dead) continue
        for (q = p; q in up && q > 1 && q != self; q = up[q]);
        if (q != self) print p
      }
    }'
}
lease_run_stop() {
  local c=$lease_run_child pids p
  [[ -n $c ]] || return 0
  pids=$(pid_tree "$c")
  [[ -z $lease_run_in_group ]] || pids+=" $(lease_run_group)"
  lease_run_child=""
  lease_kill_tree "$c"
  if [[ -n $lease_run_in_group ]]; then
    for p in $pids; do kill -TERM "$p" 2>/dev/null || true; done
  else
    kill -TERM -- "-$c" 2>/dev/null || true
  fi
  # shellcheck disable=SC2086 # pids is a list
  lease_run_gone "$c" $pids && return 0
  [[ -n $lease_run_in_group ]] || kill -KILL -- "-$c" 2>/dev/null || true
  # shellcheck disable=SC2086
  for p in $(lease_run_left "$c" $pids); do kill -KILL "$p" 2>/dev/null || true; done
  # shellcheck disable=SC2086
  RISA_LEASE_KILL_WAIT=2 lease_run_gone "$c" $pids || true
}

lease_run_main() {
  set -euo pipefail
  local cmd=${1:-help} wait="" label="" expect="" borrow="" rc died="" arg reading all load_one="" load_five=""
  local -a noted=()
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
      --quiet) lease_quiet=1; shift ;;
      --in-group) lease_run_in_group=1; shift ;;
      --borrow) borrow=1; shift ;;
      --) shift; break ;;
      *) die "lease run: unknown argument $1 (the command goes after --)" ;;
    esac
  done
  (($#)) || die "lease run: give a command after --"
  [[ -z $borrow || -z $lease_quiet ]] || die "lease run: --borrow takes no lease, so it can't be --quiet"
  [[ -z $wait || $wait =~ ^[0-9]+$ ]] || die "lease run: --wait takes whole seconds"
  [[ -z $expect || $expect =~ ^[0-9]+$ ]] || die "lease run: --expect takes whole seconds"
  lease_run_job=${RISA_JOB_GROUP:-}
  unset RISA_JOB_GROUP
  [[ -z $expect ]] || export RISA_LEASE_EXPECT=$expect
  trap 'lease_run_stop; lease_release; rm -f "$lease_run_signal"' EXIT
  trap 'lease_run_stop; exit 143' TERM
  trap 'lease_run_stop; exit 130' INT
  lease_load_run=1
  if [[ -n $lease_quiet ]]; then label=${label:-quiet: $*}; else label=${label:-load: $*}; fi
  # Its answer has the free cores too and, for a quiet run, comes once the machine is quiet
  # or its wait is over, with the load.
  [[ -n $borrow ]] || lease_take check "$label" "$wait" || exit
  # Said on stderr: stdout is the command's.
  if [[ -z $borrow && -z $lease_quiet && ${RISA_LOAD_GATE:-} != off && ${RISA_LEASES:-} != off ]]; then
    reading=$(load_gate)
    load_ceiling_wait "the command" "${RISA_LOAD_WAIT:-600}" "$reading" >&2
    [[ -z $load_gave_up ]] || start_over_told "queued command" "$label: $load_gave_up"
    # After any wait, one under a second too, the free cores are the take's, read while the load was high:
    # read again, as lease-admit.ts's freeCores.
    if [[ -n $load_wait_on ]]; then
      load_read
      read -r _ _ _ all _ <<< "$reading"
      if [[ -n $load_one ]]; then
        lease_cores=$((all - $(awk -v l="$load_one" 'BEGIN { n = int(l); print (l > n ? n + 1 : n) }')))
        ((lease_cores >= 1)) || lease_cores=1
      fi
    fi
  fi
  unset RISA_LEASE_PRIORITY RISA_LEASE_EXPECT # the command's own leases take no priority, nor its time
  if [[ -n $lease_quiet ]]; then
    export RISA_QUIET_LOAD=$lease_quiet_load RISA_QUIET=$lease_quiet_ok
    export RISA_LEASE_QUIET_RUN=$$ # the command's own takes pass the hold
  fi
  if [[ -z $borrow ]]; then
    export RISA_FREE_CORES=$lease_cores RISA_LEASE_RUN=$$
    echo "Running under a check lease with RISA_FREE_CORES=$RISA_FREE_CORES: start no more workers than that." >&2
  fi
  if [[ -n $lease_run_in_group ]]; then
    lease_run_signal=$(mktemp "${TMPDIR:-/tmp}/lease-signal.XXXXXX")
    export RISA_LEASE_SIGNAL=$lease_run_signal
  else
    set -m # the command gets a process group of its own
  fi
  "$@" <&0 &
  lease_run_child=$!
  set +m
  set +e
  wait "$lease_run_child"
  rc=$?
  set -e
  [[ -z $lease_run_signal ]] || died=$(cat "$lease_run_signal")
  if [[ -n $died ]]; then
    lease_run_stop
    lease_release
    rm -f "$lease_run_signal"
    trap - EXIT TERM INT
    # By noted-run.ts, given before the command's `--`: Bash ignores some signals itself.
    for arg in "$@"; do
      [[ $arg != -- ]] || break
      noted+=("$arg")
    done
    exec "${noted[@]}" --as "$died"
  fi
  exit "$rc"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then lease_run_main "$@"; fi
