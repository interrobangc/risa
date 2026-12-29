# Ending the CLI of the session this shell runs in. Sourced after shared/lib.sh, whose end_pid it
# falls back on, by end-session.sh, rotate.sh, rotate-into.sh and commands/rm.sh.

# loops/, absolute from the start: a caller may change its folder (rm.sh).
end_own_loops=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

# own_job [PID] → "<id> <program>" of the background session this shell runs in (whose process is
# PID, when given); else fails (RISA-4249).
own_job() { node "$end_own_loops/providers/command.ts" own-job "$@"; }

# stop_job "<id> <program>" → ends it by the program's own stop; fails, saying why, when that does.
stop_job() { node "$end_own_loops/providers/command.ts" stop-job "${1#* }" "${1%% *}"; }

# end_own_pid PID LABEL [SECS] → end_pid, unless PID is the background session this shell runs in:
# that one is stopped through its job, since its program's service resumes a signalled one
# (RISA-4382, RISA-4340). A stop that fails says so and signals as before.
end_own_pid() {
  local job
  if job=$(own_job "$1"); then
    stop_job "$job" && return 0
    echo "warning: ending $2 (pid $1) by signal: its own stop failed" >&2
  fi
  end_pid "$@"
}

# stop_headless NAME [ARG…] → headless.ts stop of NAME's background session, its exit code. 5: it failed before the
# program's own stop was asked (ps, its service, its record unread), and that service would resume a session ended by
# signal alone (RISA-4382, RISA-5708), so it is tried once more; still 5, the caller leaves the session running.
stop_headless() {
  local code=0 try
  for try in 1 2; do
    code=0
    node "$end_own_loops/sessions/headless.ts" stop "$@" || code=$?
    ((code == 5 && try == 1)) || break
    sleep 2
  done
  return "$code"
}
