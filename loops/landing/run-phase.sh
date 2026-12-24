# shellcheck shell=bash
# run_phase, for land.sh: one phase of a landing run as a program, its answer read back
# from the file it writes (phase-result.ts holds the form).
#
# run_phase PROGRAM [ARG…] → runs `node PROGRAM --out <file> ARG…`, its output live, and
# sets phase_outcome (go, sync or refuse), phase_reason, phase_cause, phase_why,
# phase_exit, and phase_<name> for each value it names; those of the phase before are emptied.
# Always returns 0: the caller reads phase_outcome. No file, an outcome or a cause it doesn't know, or a go from a program
# that failed, is a refusal (exit 1) with no cause, which the log calls other.
# On TERM or INT the program and what it runs are ended and waited for (phase_end; pid_tree is
# lib.sh's), and the exit is 143.
phase_causes=" drift ci brake time-gate fence usage stale-head codex code-review docs-budget precondition resume skeptic card tier tip-moved queue gh "
# phase_end PID → TERM to the program, then to what it left running (a step it was waiting on: a
# sync, an install), KILL to what is still there after 5 s: a resume never starts beside one.
phase_end() {
  local under p n left
  under=$(pid_tree "$1" | tail -n +2)
  kill -TERM "$1" 2>/dev/null || true
  wait "$1" 2>/dev/null || true
  under=$(for p in $under; do pid_tree "$p"; done | sort -u)
  for p in $under; do kill -TERM "$p" 2>/dev/null || true; done
  for ((n = 0; n < 50; n++)); do
    left=""
    for p in $under; do ! kill -0 "$p" 2>/dev/null || left+=" $p"; done
    [[ -n $left ]] || return 0
    sleep 0.1
  done
  for p in $left; do kill -KILL "$p" 2>/dev/null || true; done
}
run_phase() {
  local dir pid code=0 line key name
  name=$(basename "$1")
  for key in "${!phase_@}"; do [[ $key == phase_causes ]] || printf -v "$key" '%s' ""; done
  phase_outcome="" phase_reason="" phase_cause="" phase_why="" phase_exit=""
  dir=$(mktemp -d "${TMPDIR:-/tmp}/risa-land-phase.XXXXXX")
  node "$1" --out "$dir/result" "${@:2}" &
  pid=$!
  trap 'phase_end "$pid"; rm -rf "$dir"; exit 143' TERM INT
  wait "$pid" || code=$?
  trap - TERM INT
  if [[ -f $dir/result ]]; then
    while IFS= read -r line; do
      key=${line%%=*}
      [[ $key =~ ^[a-z][a-z0-9_]*$ && $key != causes ]] || continue
      # Every backslash of a value is doubled but a newline's: %b turns both back.
      printf -v "phase_$key" '%b' "${line#*=}"
    done < "$dir/result"
  fi
  rm -rf "$dir"
  case $phase_outcome in
    go | sync) ((code != 0)) || return 0 ;;
    refuse) [[ -z $phase_cause || $phase_causes != *" $phase_cause "* || ! $phase_exit =~ ^[1-9][0-9]*$ ]] || return 0 ;;
  esac
  phase_why="$name ended (exit $code) with no answer land can read${phase_outcome:+ (it said $phase_outcome${phase_cause:+, $phase_cause})}"
  phase_outcome=refuse phase_cause="" phase_exit=1
}
