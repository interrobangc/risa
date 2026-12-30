// A git command that writes refs, ended at its time limit whatever it does (RISA-5692). git takes its ref locks down
// on a TERM, which a KILL gives it no time for: so a TERM first, and a KILL only later. A lock one killed so leaves is
// never cleared here: nothing tells it from another git's, and git's own refusal names its file.
import { spawnSync } from "node:child_process";

/** How long all have from the TERM until the KILL. */
const ENDS_IN_S = 2;

/**
 * The shell that runs its arguments in a process group of their own, and ends that whole group on a TERM: a stalled
 * transport would outlive git. No process is looked up, so no look can hang, fail or name another's (RISA-6031).
 *   - The group's leader is a shell that goes with git; but ended on the TERM, it stays until the KILL, git gone or
 *     not, which it gives its group itself where the outer shell is gone by then. While it is there the group's number is no other's, and what ignores the TERM is still in the group.
 *   - What leaves the group on purpose (ssh's shared connection, git's detached maintenance) is left alone.
 *   - A group of its own can't read the terminal: a prompt there waits until the limit. CONT lets one so stopped end.
 *   - A Ctrl-C or a hang-up reaches this shell alone, so they end the group too.
 * Its own word of a killed child would go to a pipe that is closed by then, and end it.
 */
const SHELL = `leader= late= ended=
end() {
  late=1
  [ -n "$leader" ] && [ -z "$ended" ] || return
  ended=1
  [ -n "$(jobs -rp)" ] || return
  kill -TERM -- "-$leader"
  kill -CONT -- "-$leader"
  sleep ${ENDS_IN_S}
  kill -KILL -- "-$leader"
}
trap end TERM INT HUP
set -m
(
  told=
  trap 'told=1' TERM
  "$@" <&0 &
  child=$!
  exec 2> /dev/null
  [ -z "$told" ] || kill -TERM "$child"
  wait "$child"
  code=$?
  [ -n "$told" ] || exit "$code"
  sleep ${ENDS_IN_S * 2}
  kill -KILL -- "-$(exec sh -c 'echo $PPID')"
) <&0 &
leader=$!
set +m
exec 2> /dev/null
[ -z "$late" ] || end
wait "$leader"
code=$?
if [ -n "$ended" ]; then
  wait "$leader"
  code=$?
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
