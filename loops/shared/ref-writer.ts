// A git command that writes refs, ended at its time limit whatever it does (RISA-5692). git takes its ref locks down
// on a TERM, which a KILL gives it no time for: so a TERM first, a KILL once ENDS_IN_S has passed, and then the lock
// it left is cleared, as that would fail every later fetch.
import { spawnSync } from "node:child_process";
import { rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { sleep as pause } from "./processes.ts";

/** How long git has from the TERM until the KILL. */
const ENDS_IN_S = 2;
/** How long a lock has stood, unchanged, before it is taken for one left behind: another command holds its own for moments. */
const LEFT_MS = 1_000;
/** The shell's exit for a child ended by a KILL. */
const KILLED = 137;

/**
 * The shell that runs its arguments as its one child, and passes a TERM on. The killer starts in the trap itself, so
 * no moment the TERM comes at leaves the child waited for without one; the child is this shell's until it is waited
 * for, so its pid is no other's. Its own word of a killed child would go to a pipe that is closed by then, and end it.
 */
const SHELL = `child= killer=
end() {
  [ -z "$child" ] || [ -n "$killer" ] && return
  kill -TERM "$child"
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

/** After a failure E of one run from BEGAN (ms) in the repo whose git folder is DIR: the locks of REF it left are cleared, where it was ended by the KILL. */
export function clearLocks(
  e: unknown,
  {
    dir,
    ref,
    began,
    sleep = pause,
  }: { dir: string; ref: string; began: number; sleep?: (ms: number) => void },
): void {
  if ((e as { status?: unknown } | null)?.status !== KILLED) return;
  const seen = [`${ref}.lock`, "packed-refs.lock"].flatMap((name) => {
    const file = join(dir, name);
    const at = stampOf(file);
    // One from before it began isn't its own.
    return at && at.ms >= Math.floor(began / 1000) * 1000 ? [{ file, stamp: at.stamp }] : [];
  });
  if (!seen.length) return;
  sleep(LEFT_MS);
  for (const { file, stamp } of seen)
    try {
      if (stampOf(file)?.stamp === stamp) rmSync(file, { force: true });
    } catch (fault) {
      // The caller's failure is git's, E: this one is only said.
      console.error(`warning: a killed git's lock ${file} is left: ${(fault as Error).message}`);
    }
}

const stampOf = (file: string) => {
  const s = statSync(file, { throwIfNoEntry: false });
  return s ? { stamp: `${s.ino}:${s.size}:${s.mtimeMs}`, ms: s.mtimeMs } : null;
};
