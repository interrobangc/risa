// A git command that writes refs, ended at its time limit whatever it does (RISA-5692). git takes its ref locks down
// on a TERM, which a KILL gives it no time for: so a TERM first, and a KILL only once ENDS_IN_S has passed. A lock one
// killed so leaves is never cleared here: nothing tells it from another git's, and git's own refusal names its file.
import { spawnSync } from "node:child_process";

/** How long git has from the TERM until the KILL. */
const ENDS_IN_S = 2;

/**
 * The shell that runs its arguments as its one child, and passes a TERM on, to all that runs below it too: a stalled transport would outlive git. The killer starts in the trap itself, so
 * no moment the TERM comes at leaves the child waited for without one; the child is this shell's until it is waited
 * for, so its pid is no other's. Its own word of a killed child would go to a pipe that is closed by then, and end it.
 */
const SHELL = `child= killer=
below() {
  for p in $(pgrep -P "$1"); do echo "$p"; below "$p"; done
}
end() {
  [ -z "$child" ] || [ -n "$killer" ] && return
  kill -TERM "$child" $(below "$child")
  (sleep ${ENDS_IN_S}; kill -KILL "$child") > /dev/null 2>&1 &
  killer=$!
}
late=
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
  kill "$killer" 2> /dev/null
fi
exit "$code"`;

/** The command and arguments that run git with ARGS so. */
export const endable = (args: string[]): [string, string[]] => [
  "bash",
  ["-c", SHELL, "ref-writer", "git", ...args],
];

/** One such run of at most MS. */
export const runEndable = (args: string[], ms: number, env: NodeJS.ProcessEnv = process.env) =>
  spawnSync(...endable(args), { encoding: "utf8", timeout: ms, env });
