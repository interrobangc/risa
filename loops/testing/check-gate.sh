# A check's own load gate, on queueing's: when a check asks it, how long it waits, and what it
# records of the wait. Source it after loops/shared/lib.sh.
# shellcheck shell=bash
# shellcheck source=../queueing/load-gate.sh
source "$loops_lib_dir/queueing/load-gate.sh"

# check_gate: a check's load gate, where check-hook.sh calls it (after its static
# step, before its tests; RISA-3445). check-run.sh hands its lane in RISA_CHECK_GATE
# (full or light; unset: no gate) and the check's
# test-file list in RISA_CHECK_GATE_LIST (check-gate.ts's RISA_LOAD_CHECK_LIST,
# RISA-2714; ceiling, for a queued take: the ceiling's wait alone), and its expected seconds in RISA_LOAD_CHECK_EXPECT with lease.sh's short
# bound in RISA_LOAD_CHECK_SHORT (the gate's when the table gives none, RISA-3322),
# dropped here so the tests' own checks don't see them. Each poll, and its end,
# writes the seconds waited to the check state's
# `load-wait`: check-run.sh hears it as output and leaves it out of its budget, its
# silence limit and its seconds, logging it as the load waited; a start the trend
# rule made (load_gated) goes to the state's `load-gated`, and a wait's end loads and
# rising polls (load_end) to its `load-end`, logged too, and what it waited on
# (load_wait_on) to its `load-on`, for check-run.sh's wait line. Once: the lane goes.
#
# A check that started under the limit doesn't wait (RISA-2714): check-run.sh reads the
# gate as the check starts (check_gate_start) into RISA_CHECK_GATE_START, and a reading
# there that isn't busy starts the tests whatever the load reads now. By the gate, after
# the static step, the load may have climbed, the static step's own share in it, and
# the 5-minute load lags minutes behind any drop: a slice check on 2026-12-14 started at
# 10.5 under 32, met 32 after its 228 s static step and waited 486 s for the 5-minute load
# to fall, the 1-minute one 10.5 by then. Over the limit now, it says so in one line
# (into the state's `notes` too: a slice check's output isn't shown). A check busy at
# its start, or with no start reading, waits as load_gate_wait says.
#
# A quick or slice check (the light lane) waits at most its own expected seconds
# (RISA_LOAD_CHECK_EXPECT) when they are under RISA_LOAD_WAIT (RISA-4087): a slice
# rerun on 2026-12-15 took a free lease and waited 7m32s for the load before a
# 4-minute check, its first run having queued 8m50s for its lease; waiting longer
# than the check itself runs costs more than its load spares. A full check, or one
# with no expected seconds, waits RISA_LOAD_WAIT as before.
#
# A check of either lane holding its lease waits at most one trend window
# (RISA_LOAD_TREND; RISA-3314): its wait keeps the slot idle, and on a slowly falling
# load one window opened after another (10 min on 2026-12-17). Held: lease.sh run's
# RISA_LEASE_HELD, or lease_held, where check-hook.sh keeps it once it drops the variable.
# A wait that ends at that bound is logged "trend" too, so a failure after it still
# counts as one under load.
#
# Over the ceiling (load-gate.sh's load_ceiling_wait) no check starts its tests at once (RISA-6117), small,
# on a slot another freed, or let go by the wait above on a load still rising: it waits first, up to
# RISA_LOAD_WAIT, its lease held idle keeping another from starting. One that goes ahead over it all
# the same is reported, and logged "trend" too.
check_gate() {
  local lane=${RISA_CHECK_GATE:-} list=${RISA_CHECK_GATE_LIST:-} start=${RISA_CHECK_GATE_START:-}
  local expect=${RISA_LOAD_CHECK_EXPECT:-} short=${RISA_LOAD_CHECK_SHORT:-} s0 l0 state l thr _c line
  local load_wait_tick=check_gate_beat
  local held=${RISA_LEASE_HELD:-${lease_held:-}} window=${RISA_LOAD_TREND:-150} capped=""
  unset RISA_CHECK_GATE RISA_CHECK_GATE_LIST RISA_CHECK_GATE_START RISA_LOAD_CHECK_EXPECT RISA_LOAD_CHECK_SHORT
  [[ $lane == full || $lane == light || $lane == ceiling ]] || return 0
  local load_before=0
  load_waited=0 load_gated="" load_end="" load_wait_on=""
  check_gate_ceiling "$start"
  if [[ $lane == ceiling ]] || ((load_waited > 0)); then
    check_gate_record
    return 0
  fi
  read -r s0 l0 _ <<< "$start"
  if [[ -n $s0 && $s0 != busy ]]; then
    load_waited=0 load_gated="" load_end="" load_wait_on=""
    read -r state l thr _c <<< "$(check_gate_lane "$lane" "$list" "$expect" "$short" load_gate)"
    if [[ $state == busy ]]; then
      line="The 5-minute load is $l, over $thr, but read $l0 ($s0) as the check started: its tests start without a load wait (RISA-2714)."
      echo "$line"
      [[ -z ${RISA_CHECK_STATE:-} ]] || echo "$line" >> "$RISA_CHECK_STATE/notes"
    fi
    check_gate_beat
    return 0
  fi
  local bound=${RISA_LOAD_WAIT:-600} load_wait_name=""
  [[ $bound =~ ^[0-9]+$ ]] || bound=600
  if [[ $lane == light && $expect =~ ^[0-9]+$ ]] && ((10#$expect > 0 && 10#$expect < 10#$bound)); then
    bound=$((10#$expect)) load_wait_name="the check's expected seconds, RISA-4087"
  fi
  [[ $window =~ ^[0-9]+$ ]] && ((10#$window > 0)) || window=150
  if [[ -n $held ]] && ((10#$window < 10#$bound)); then
    bound=$((10#$window)) capped=1 load_wait_name="one RISA_LOAD_TREND window, as the check holds its lease"
  fi
  RISA_LOAD_WAIT=$bound check_gate_lane "$lane" "$list" "$expect" "$short" load_gate_wait "the check's tests"
  [[ -z $capped ]] || ((load_waited < bound)) || load_gated=trend
  check_gate_ceiling "$start"
  check_gate_record
  return 0
}
# check_gate_ceiling READING: the ceiling's wait, on top of what the check has waited: load_waited is the
# two together, and the rest the first one's unless there was a second.
check_gate_ceiling() {
  local before=$load_waited gated=$load_gated end=$load_end on=$load_wait_on
  load_before=$before
  load_ceiling_wait "the check's tests" "${RISA_LOAD_WAIT:-600}" "$1"
  load_before=0
  ((load_waited > 0)) || load_gated=$gated load_end=$end
  [[ -z $on ]] || load_wait_on=$on
  load_waited=$((before + load_waited))
  [[ -n $load_gave_up ]] || return 0
  load_gated=trend
  start_over_told check "$load_gave_up"
}
# check_gate_record: what a check's wait was, in the check's state, for check-run.sh.
check_gate_record() {
  check_gate_beat
  # Why it started (load_gated: trend, RISA-3314), for check-run.sh's log.
  [[ -z ${RISA_CHECK_STATE:-} || -z $load_gated ]] || echo "$load_gated" > "$RISA_CHECK_STATE/load-gated"
  # The loads at the wait's end and its rising polls (load_end, RISA-3935), logged too.
  [[ -z ${RISA_CHECK_STATE:-} || -z $load_end ]] || echo "$load_end" > "$RISA_CHECK_STATE/load-end"
  # What it waited on (load_wait_on), named in check-run.sh's wait line.
  [[ -z ${RISA_CHECK_STATE:-} || -z $load_wait_on ]] || echo "$load_wait_on" > "$RISA_CHECK_STATE/load-on"
  return 0
}
# check_gate_lane LANE LIST EXPECT SHORT CMD…: CMD with the gate's settings for a check's
# lane (light: load-gate.ts's light limit), its test-file list and expected seconds, and
# load_gate asking check-gate.ts, which says from them whether the check is small.
check_gate_lane() {
  local lane=$1 list=$2 expect=$3 short=$4 load_gate_module="$loops_lib_dir/testing/check-gate.ts"
  shift 4
  if [[ $lane == light ]]; then
    RISA_LOAD_LANE=light RISA_LOAD_CHECK_LIST=$list RISA_LOAD_CHECK_EXPECT=$expect RISA_LOAD_CHECK_SHORT=$short "$@"
  else
    RISA_LOAD_CHECK_LIST=$list RISA_LOAD_CHECK_EXPECT=$expect RISA_LOAD_CHECK_SHORT=$short "$@"
  fi
}
# check_gate_start → the gate's reading as a check starts (check-run.sh, before its command),
# with the lane and list check_gate will use: load_gate's line;
# nothing with no lane.
check_gate_start() {
  local lane=${RISA_CHECK_GATE:-}
  [[ $lane == full || $lane == light || $lane == ceiling ]] || return 0
  check_gate_lane "$lane" "${RISA_CHECK_GATE_LIST:-}" "${RISA_LOAD_CHECK_EXPECT:-}" "${RISA_LOAD_CHECK_SHORT:-}" load_gate
}
check_gate_beat() { [[ -z ${RISA_CHECK_STATE:-} ]] || echo "$((${load_before:-0} + load_waited))" > "$RISA_CHECK_STATE/load-wait"; }
