// A git command that writes refs, ended at its time limit whatever it does (RISA-5692). git takes its ref locks down
// on a TERM, which a KILL gives it no time for: so a TERM first, and a KILL only later. A lock one killed so leaves is
// never cleared here: nothing tells it from another git's, and git's own refusal names its file.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** How long all have from the TERM until the KILL. */
const ENDS_IN_S = 2;
/** How long what runs below git may take to list, before the TERM. */
const LISTS_IN_S = 2;

/** The exit of a run ended so whose processes below git couldn't all be listed. */
const UNLISTED = 71;

/** What to add to the failure of a run that exited with STATUS: that something of it may still run, or "". */
export const leftRunning = (status: unknown): string =>
  status === UNLISTED ? " (what git had started may still run: it couldn't all be listed)" : "";

/**
 * The shell that runs its arguments as its one child, and passes a TERM on, to all that runs below it too: a stalled
 * transport would outlive git. In the trap itself, in this order:
 *   - git's killer starts, so that no moment the TERM comes at, and no walk that hangs, leaves the child waited for
 *     without one. The child is this shell's until it is waited for, so its pid is no other's;
 *   - what runs below is listed (pid-tree.sh), while git still holds it together, and for about LISTS_IN_S at most;
 *   - all get the TERM, and those below that still run a KILL after ENDS_IN_S, whether git has gone or not: each only
 *     where it began when the listed one did, since a pid may be another's by then.
 * Its own word of a killed child would go to a pipe that is closed by then, and end it: an exit tells of the walk.
 */
const SHELL = `. "$1"; shift
child= killer= late= unlisted=
kill_in() {
  (sleep "$1"; kill -KILL "$child") > /dev/null 2>&1 &
  killer=$!
}
end() {
  [ -z "$child" ] || [ -n "$killer" ] && return
  kill_in ${LISTS_IN_S + ENDS_IN_S}
  local first=$killer below= p whole= until=$((SECONDS + ${LISTS_IN_S}))
  while [ "$SECONDS" -le "$until" ] && read -r -t ${LISTS_IN_S} p; do
    case $p in
      whole) whole=1; break ;;
      *[!0-9]*) unlisted=1 ;;
      "$child") ;;
      *) below="$below $p" ;;
    esac
  done < <(pid_tree "$child" 2>&1; echo whole)
  [ -n "$whole" ] || unlisted=1
  [ -z "$below" ] || {
    pids=$(echo $below | tr ' ' ,)
    was=" $(ps -o pid=,lstart= -p "$pids")"
    sleep ${ENDS_IN_S}
    ps -o pid=,lstart= -p "$pids" | while read -r p at; do
      case $was in *[!0-9]"$p $at"*) kill -KILL "$p" ;; esac
    done
  } > /dev/null 2>&1 &
  kill -TERM "$child" $below
  kill_in ${ENDS_IN_S}
  kill "$first"
}
trap 'late=1; end' TERM
"$@" <&0 &
child=$!
exec 2> /dev/null
[ -z "$late" ] || end
wait "$child"
code=$?
if [ -n "$killer" ]; then
  wait "$child"
  code=$?
  kill "$killer"
fi
[ -z "$unlisted" ] || code=${UNLISTED}
exit "$code"`;

const PID_TREE = fileURLToPath(new URL("./pid-tree.sh", import.meta.url));

/** The command and arguments that run git with ARGS so. */
export const endable = (args: string[]): [string, string[]] => [
  "bash",
  ["-c", SHELL, "ref-writer", PID_TREE, "git", ...args],
];

/** One such run of at most MS. */
export const runEndable = (args: string[], ms: number, env: NodeJS.ProcessEnv = process.env) =>
  spawnSync(...endable(args), { encoding: "utf8", timeout: ms, env });
