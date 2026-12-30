#!/usr/bin/env bash
# Machine-wide leases: at most N holders of a kind at once, across every worktree of every project.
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
# This file is the thin shell face of loops/queueing (PAGE.md there): it reads the
# arguments and the caller's environment, holds a lease while a command or a caller
# runs, and lets go of it on every exit. Who goes next, the lease files and every wait
# are queueing's own process (queueing/lease.ts), one for each act. A take's runs only
# while it waits, never while a lease is held: it holds 40 to 70 MB, this shell 5.
#
# Kinds and their numbers are their owner's to declare: check and browser in
# testing/lease-kinds.json. Any other kind has 1 slot and waits up to 1200 s. RISA_<KIND>_SLOTS,
# _WAIT and _POLL beat them (all the settings: PAGE.md, Env contract); --wait beats _WAIT.
#
# What only this file reads, and turns into what queueing is told:
#   RISA_LEASES=off          takes nothing: every take succeeds at once, with no Node
#   RISA_LEASE_PRIORITY=1    a landing's check, ahead of every other (RISA-1285)
#   RISA_LEASE_EXPECT=<s>    how long the take is expected to hold its lease (RISA-1516)
#   RISA_LEASE_SHORT=<s>     a take expected to hold it for less is short (180; RISA-1561)
#   RISA_LEASE_PASS=<s>      a waiter that has waited this long is passed by no later one (600; RISA-4040)
#   RISA_LEASE_NO_TESTS=1    a check that runs no test files takes no check lease (RISA-2939)
#   RISA_CHECK_STATE         a running check's folder: a take that waits beats to its
#                            lease-wait file, so the time queued isn't silence (RISA-1209)
# `run` drops the take's own for its command.
#
# Giving a lease back mid-run (RISA-3674): `run` hands its command the lease it
# holds as RISA_LEASE_HELD ("<kind> <N> <pid>", the pid its own; none when it
# holds none or joined another's), and `give <kind> N --pid P` frees lease N
# while P runs on, still waited for by `lease wait`. A slice check waiting on CI's unit
# tier (check-tooling.ts's wideStep) gives its lease back so, so the slot isn't idle.
#
# A take that queued has RISA_LEASE_QUEUED=1 for its command: the slot it took was freed
# by another, so it adds no load, and check-run.sh skips the load gate's wait (RISA-2611).
#
# Source it for the functions (commands/browser.sh does): lease_take, lease_write,
# lease_release, lease_slots, lease_unleased_mark, lease_unleased_drop. Node callers in the
# core use checks/lease.ts (takeLease). A project's code runs `lease.sh hold` through the
# config's lease command (hooks.lease: `<command> <kind> [--wait S] [--label L] [--watch P]`,
# "lease <N> <dir>" once held, 75 on giving up): keep that CLI stable.

# A run's own start, before lib.sh's source: its take's or wait's limit counts
# from here, so --wait 1 gives up a second after the command began (RISA-2239).
# Nothing when sourced: a sourcing script's take counts from its own call.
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

# The lease this process holds (lease_take sets them; lease_release clears them): its
# folder, slot and kind, 1 when it is another's of this worktree's, joined (RISA-1784), and 1
# when the take queued. Callers may set lease_worktree, lease_pid and lease_cmd before
# taking, and lease_say to a function for chatter (commands/browser.sh: vsay).
lease_path="" lease_n="" lease_kind="" lease_joined="" lease_queued=""
# This process's record of running without a lease (lease_unleased_mark).
lease_unleased=""
# lease-run.sh's: 1 for a load run, and 1 for a quiet one; what its take answers.
lease_load_run="" lease_quiet="" lease_cores="" lease_quiet_load="" lease_quiet_ok=""

# 1 while a quiet wait runs under a lease (lease_quiet_wait).
lease_kept=""
# queueing's process: the one a take waits on, 1 from its start until its answer is read or
# its turn refused, 1 while its answer is open to read, when the take began, and the folder of a
# newer Node than the PATH's, once one was needed.
lease_child="" lease_left="" lease_answering="" lease_since="" lease_node_dir=""
# Imports the module only on a Node that strips types: an older one ends with
# $ts_node_old and says nothing, and is never taken for a refused turn or a failed one.
# Under node_modules, lib.sh's preload would fail on such a Node first: it is loaded here
# instead, and handed to the processes this one starts.
lease_node_code='import { pathToFileURL } from "node:url";
if (!process.features.typescript) process.exit('$ts_node_old');
const { env } = process, main = pathToFileURL(process.argv[1]);
if (env.lease_node_options) {
  env.NODE_OPTIONS = env.lease_node_options;
  delete env.lease_node_options;
  await import(new URL("../commands/ts-hook.mjs", main));
}
await import(main);'

# lease_exec ARG… → becomes queueing's process, on the machine's leases (shared/lease-root.ts) and the kinds testing
# declares. Call it in a ( … ) or with an & only.
lease_exec() {
  local hook="--import \"$loops_lib_dir/commands/ts-hook.mjs\""
  [[ -z $lease_node_dir ]] || PATH=$lease_node_dir:$PATH
  if [[ ${NODE_OPTIONS:-} == *"$hook"* ]]; then
    export lease_node_options=$NODE_OPTIONS
    NODE_OPTIONS=${NODE_OPTIONS/"$hook"/}
  fi
  exec node --input-type=module -e "$lease_node_code" "$loops_lib_dir/queueing/lease.ts" "$@" \
    --main "${main:-}" --kinds "$loops_lib_dir/testing/lease-kinds.json"
}
# lease_newer_node RC → true, once, when RC says the PATH's Node is too old and nvm has a
# newer one, which the next lease_exec uses.
lease_newer_node() {
  (($1 == ts_node_old)) && [[ -z $lease_node_dir ]] || return 1
  lease_node_dir=$(NODE_OPTIONS="" node "$loops_lib_dir/config/host.mjs" node-dir 24 2>/dev/null) && [[ -n $lease_node_dir ]] ||
    { old_node_line; return 1; }
}
# lease_node ARG… → one short act of queueing's process: its output and its exit (1 with no Node to run it).
lease_node() {
  local rc=0
  (lease_exec "$@") || rc=$?
  if lease_newer_node "$rc"; then rc=0; (lease_exec "$@") || rc=$?; fi
  ((rc != ts_node_old)) || rc=1
  return "$rc"
}
# lease_reap → waits for lease_child to end: its exit. In the background and waited for,
# since bash runs no trap while a foreground child runs. A trap that didn't end this
# shell only cut the wait short, so it waits on.
lease_reap() {
  local rc=0
  wait "$lease_child" || rc=$?
  while ((rc > 128)) && kill -0 "$lease_child" 2>/dev/null; do
    rc=0
    wait "$lease_child" || rc=$?
  done
  return "$rc"
}

lease_valid_kind() { [[ $1 =~ ^[a-z][a-z0-9-]*$ ]]; }

# lease_start_to OUT → when this run (else this call) began, in epoch milliseconds.
lease_start_to() {
  local _lt=${lease_t0:-${EPOCHREALTIME:-}}
  lease_t0=""
  if [[ $_lt =~ ^([0-9]+)[.,]([0-9]{3}) ]]; then
    printf -v "$1" '%s' "${BASH_REMATCH[1]}${BASH_REMATCH[2]}"
  else
    printf -v "$1" '%s' "$(date +%s)000"
  fi
}
# lease_secs_to OUT VALUE DEFAULT → VALUE when it is whole seconds, else DEFAULT.
lease_secs_to() { if [[ $2 =~ ^[0-9]+$ ]]; then printf -v "$1" '%d' "$((10#$2))"; else printf -v "$1" '%s' "$3"; fi; }

# lease_here_to OUT → the worktree a record names: lease_worktree, else this one's name
# (main for the main checkout).
lease_here_to() {
  local _ltop
  if [[ -n ${lease_worktree:-} ]]; then
    _ltop=$lease_worktree
  elif git_top_to _ltop "$PWD"; then
    if [[ $_ltop == "$main" ]]; then _ltop=main; else _ltop=${_ltop##*/}; fi
  else
    _ltop=${PWD##*/}
  fi
  printf -v "$1" '%s' "$_ltop"
}
# lease_who LABEL → sets lease_args to who takes: the process, what its records say of it.
lease_args=()
lease_who() {
  local wt
  lease_here_to wt
  lease_args=(--pid "${lease_pid:-$$}" "--worktree=$wt" "--label=$1")
  # `take --pid P` leaves it to queueing: P's own program.
  [[ -z ${lease_cmd-${0##*/}} ]] || lease_args+=("--cmd=${lease_cmd-${0##*/}}")
}

# lease_take KIND LABEL [WAIT] → hold a lease of KIND, waiting while all are taken (up to
# WAIT seconds, else the kind's own time). Returns 75 on giving up, 1 when it couldn't be
# asked for. The caller releases it (lease_release, from an EXIT trap), which also ends a take
# a signal caught midway.
lease_take() {
  local kind=$1 label=$2 wait_max=${3:-} t0 v act=take
  local -a args
  lease_path="" lease_n="" lease_joined="" lease_queued=""
  lease_start_to t0
  lease_valid_kind "$kind" || { echo "lease: not a kind: $kind" >&2; return 64; }
  lease_kind=$kind
  if [[ ${RISA_LEASES:-} == off && -z $lease_load_run ]]; then
    lease_n=0
    return 0
  fi
  if [[ $kind == check && ${RISA_LEASE_NO_TESTS:-} == 1 ]]; then
    lease_n=0
    lease_unleased_mark "$kind" "$label" # before the line: `lease wait` finds it once it shows (RISA-3707)
    echo "The check runs no test files: it takes no check lease (RISA-2939)." >&2
    return 0
  fi
  lease_who "$label"
  args=("$kind" "${lease_args[@]}" --parent "$$" --since "$t0")
  [[ -z ${lease_worktree:-} ]] || args+=("--group=worktree:$lease_worktree") # one taker a worktree (RISA-1784)
  [[ -z $wait_max ]] || args+=(--wait "$wait_max")
  lease_secs_to v "${RISA_LEASE_SHORT:-}" 180
  args+=(--small-under "$v")
  lease_secs_to v "${RISA_LEASE_PASS:-}" 600
  args+=(--pass "$v")
  lease_secs_to v "${RISA_LEASE_EXPECT:-}" 0
  ((v == 0)) || args+=(--expect "$v")
  [[ ${RISA_LEASE_PRIORITY:-} != 1 ]] || args+=(--priority)
  [[ -z ${RISA_CHECK_STATE:-} || ! -d $RISA_CHECK_STATE ]] || args+=("--beat=$RISA_CHECK_STATE/lease-wait")
  [[ -z $lease_load_run ]] || args+=(--load-run)
  [[ -z $lease_quiet ]] || act=quiet
  [[ ${RISA_LEASES:-} != off ]] || args+=(--off)
  lease_ask "$act" "$t0" "${args[@]}"
}
# lease_ask ACT SINCE ARG… → runs a take, its answer read into the lease_ variables; its exit as lease_take's.
lease_ask() {
  local act=$1 t0=$2 rc f
  shift 2
  # Its answer goes to a file already removed, open here to write and to read: a pipe would
  # need a reader, and bash runs no trap while it reads.
  f=$(mktemp "${TMPDIR:-/tmp}/lease-take.XXXXXX") || return 1
  exec 8> "$f" 9< "$f"
  lease_answering=1 lease_left=1 lease_since=$t0
  rm -f "$f"
  while :; do
    rc=0
    lease_exec "$act" "$@" >&8 8>&- 9<&- &
    lease_child=$!
    lease_reap || rc=$?
    lease_newer_node "$rc" || break
  done
  lease_child=""
  lease_answer
  ((rc != 0 && rc != 75)) || { lease_left=""; return "$rc"; }
  # Killed, or broken: never a refused turn. What it left goes with lease_release.
  ((rc == 1 || rc == ts_node_old)) || echo "lease: the take of a $lease_kind lease ended by itself (exit $rc)" >&2
  return 1
}
# lease_quiet_wait LABEL → a quiet run's hold and its wait for the load (lease-run.sh --quiet), under
# the lease this process has, which it keeps: lease_quiet_ok is 1 once the load is down, and
# lease_quiet_load what it is. The hold stays till lease_quiet_end. Not 0: it broke.
lease_quiet_wait() {
  local t0
  lease_start_to t0
  lease_who "$1"
  lease_quiet=1 lease_quiet_ok="" lease_quiet_load="" lease_kept=1
  local rc=0
  lease_ask quiet "$t0" "$lease_kind" "${lease_args[@]}" --parent "$$" --since "$t0" --small-under 0 --pass 0 --off || rc=$?
  lease_kept=""
  return "$rc"
}
# lease_quiet_end → its hold on the others ends; the lease stays.
lease_quiet_end() {
  [[ -n $lease_quiet ]] || return 0
  # 0: nobody's slot. One that failed is tried again by lease_release, which lease_quiet asks for.
  if lease_node release "$lease_kind" 0 --pid "${lease_pid:-$$}" --marks; then lease_quiet=""; fi
}
# lease_answer → reads what a take answered into the lease_ variables, once; a read a signal
# cut short goes on where it stopped.
lease_answer() {
  local k v
  [[ -n $lease_answering ]] || return 0
  while IFS='=' read -r k v; do
    # A wait under a lease says nothing of the lease.
    [[ -z $lease_kept || $k == load || $k == quiet ]] || continue
    case $k in
      n) lease_n=$v ;;
      path) lease_path=$v ;;
      joined) lease_joined=$v ;;
      queued) lease_queued=$v ;;
      slots) lease_slots_n=$v ;;
      cores) lease_cores=$v ;;
      load) lease_quiet_load=$v ;;
      quiet) lease_quiet_ok=$v ;;
    esac
  done <&9
  lease_answering=""
  exec 8>&- 9<&-
}

# lease_slots KIND → its shared slots: as the last take of it said, else asked for.
lease_slots_n=""
lease_slots() {
  if [[ -n $lease_slots_n && $1 == "$lease_kind" ]]; then echo "$lease_slots_n"; else lease_node slots "$1"; fi
}

# lease_write LABEL → our lease is for LABEL now. False when it is another's: it is
# dropped here then, its folder left to its holder (B-867). One that can't be asked of
# stays ours, with its old label.
lease_write() {
  [[ -n $lease_path && -z $lease_joined ]] || return 0 # a joiner's label stays its own
  local rc=0
  lease_who "$1"
  lease_node label "$lease_kind" "$lease_n" "${lease_args[@]}" || rc=$?
  ((rc == 3)) || return 0
  ${lease_say:-:} "Lost $lease_kind lease $lease_n to another taker."
  lease_path="" lease_n=""
  return 1
}

# lease_unleased_mark KIND LABEL [WHY] → records this process as running without a lease,
# so `lease wait` waits for it and prints its result, not an older one (RISA-2949);
# lease_release clears it. WHY (default "no lease: no test files") follows the label.
lease_unleased_mark() {
  lease_kind=$1
  lease_who "$2"
  lease_unleased=$(lease_node mark "$1" "${lease_args[@]}" "--why=${3:-no lease: no test files}") || lease_unleased=""
}
# lease_unleased_drop → removes that record alone: a run that marked itself before its take
# (commands/browser.sh, RISA-2000) drops it once the take succeeds.
lease_unleased_drop() {
  [[ -z $lease_unleased ]] || rm -rf "$lease_unleased"
  lease_unleased=""
}

# lease_release → lets go of the lease this process took, synchronously, and of its marks;
# a live taker of its worktree that joined it gets it. Ends a take still waiting first. Safe
# to call twice, from an EXIT trap, and under errexit.
lease_release() {
  local line
  if [[ -n $lease_child ]]; then
    kill -TERM "$lease_child" 2>/dev/null || true
    lease_reap || true
    lease_child=""
  fi
  lease_answer # it may have had the lease already
  [[ -n $lease_path$lease_unleased$lease_quiet$lease_left ]] || return 0
  # Our lease; else all that a take which never answered had since it began; else our marks alone.
  local -a which=(0) # nobody's slot
  if [[ -n $lease_path ]]; then which=("$lease_n"); elif [[ -n $lease_left ]]; then which=(--since "$lease_since"); fi
  while IFS= read -r line; do ${lease_say:-:} "$line"; done < <(
    lease_node release "$lease_kind" "${which[@]}" --pid "${lease_pid:-$$}" --marks
  )
  lease_path="" lease_n="" lease_joined="" lease_unleased="" lease_quiet="" lease_left=""
  return 0
}

lease_usage() { sed -n '2,17p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

lease_main() {
  set -euo pipefail
  local cmd=${1:-help} kind="" wait="" label="" pid="" watch="" num="" child="" rc worktree="" timeout=160 t0 v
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
      lease_pid=${pid:-$PPID} lease_cmd=""
      trap 'lease_release; exit 143' TERM
      trap 'lease_release; exit 130' INT
      lease_take "$kind" "${label:-pid $lease_pid}" "$wait" || { rc=$?; [[ -z $lease_left ]] || lease_release; exit "$rc"; }
      echo "$lease_path"
      ;;
    release) lease_node release "$kind" ${num:+"$num"} --pid "${pid:-$PPID}" > /dev/null || exit ;;
    give)
      [[ -n $num && -n $pid ]] || die "lease give: give the lease's number and --pid P"
      lease_node give "$kind" "$num" --pid "$pid" > /dev/null || exit
      ;;
    run)
      (($#)) || die "lease run: give a command after --"
      trap lease_release EXIT
      trap '[[ -n $child ]] && lease_kill_tree "$child"; exit 143' TERM
      trap '[[ -n $child ]] && lease_kill_tree "$child"; exit 130' INT
      lease_take "$kind" "${label:-$*}" "$wait" || exit
      unset RISA_LEASE_PRIORITY RISA_LEASE_EXPECT RISA_LEASE_NO_TESTS # the command's own leases take no priority, nor its time, nor its no-tests pass
      # A check's load gate passes one expected under the short take's bound with no
      # durations table (testing/check-gate.ts, RISA-3322): the bound, read here alone.
      if [[ $kind == check ]]; then lease_secs_to v "${RISA_LEASE_SHORT:-}" 180; export RISA_LOAD_CHECK_SHORT=$v; fi
      if [[ -n $lease_queued ]]; then export RISA_LEASE_QUEUED=1; else unset RISA_LEASE_QUEUED; fi
      if [[ -n $lease_path && -z $lease_joined ]]; then export RISA_LEASE_HELD="$kind $lease_n $$"; else unset RISA_LEASE_HELD; fi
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
    holders) lease_node holders "$@" || exit ;;
    wait)
      (($# == 0)) || die "lease wait: unexpected $1"
      [[ -n $worktree ]] || lease_here_to worktree
      lease_start_to t0
      # In the background, so that a TERM or an INT ends the wait's Node with this shell.
      trap '[[ -z $lease_child ]] || kill -TERM "$lease_child" 2>/dev/null; exit 143' TERM
      trap '[[ -z $lease_child ]] || kill -TERM "$lease_child" 2>/dev/null; exit 130' INT
      while :; do
        rc=0
        lease_exec wait "$kind" "--worktree=$worktree" --timeout "$timeout" --since "$t0" &
        lease_child=$!
        lease_reap || rc=$?
        lease_newer_node "$rc" || break
      done
      ((rc != ts_node_old)) || rc=1
      exit "$rc"
      ;;
    help | -h | --help) lease_usage ;;
    *) lease_usage >&2; exit 64 ;;
  esac
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then lease_main "$@"; fi
