# shellcheck shell=bash
# run_phase, for land.sh: one phase of a landing run as a program, its answer read back
# from the file it writes (phase-result.ts holds the form).
#
# run_phase PROGRAM [ARG…] → runs `node PROGRAM --out <file> ARG…`, its output live, and
# sets phase_outcome (go, sync or refuse), phase_reason, phase_cause, phase_why,
# phase_exit, and phase_<name> for each value it names. Always returns 0: the caller
# reads phase_outcome. No file, an outcome or a cause it doesn't know, or a go from a program
# that failed, is a refusal (exit 1) with no cause, which the log calls other.
# On TERM or INT the child is ended and waited for, and the exit is 143.
phase_causes=" drift ci brake time-gate fence usage stale-head codex code-review docs-budget precondition resume skeptic card tier tip-moved queue gh "
run_phase() {
  local dir pid code=0 line key name
  name=$(basename "$1")
  phase_outcome="" phase_reason="" phase_cause="" phase_why="" phase_exit=""
  dir=$(mktemp -d "${TMPDIR:-/tmp}/risa-land-phase.XXXXXX")
  node "$1" --out "$dir/result" "${@:2}" &
  pid=$!
  trap 'kill -TERM "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; rm -rf "$dir"; exit 143' TERM INT
  wait "$pid" || code=$?
  trap - TERM INT
  if [[ -f $dir/result ]]; then
    while IFS= read -r line; do
      key=${line%%=*}
      [[ $key =~ ^[a-z][a-z0-9_]*$ ]] || continue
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
