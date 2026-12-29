// What a stop and the watchdog leave beside the dispatcher's state, under a checkout's .loops/, each with its
// one reader here:
//   .dispatch-intent.json  the kept intent to reopen the dispatcher: { at, why, by }
//   .watchdog.json         the watchdog's own state (watchdog-rules.ts WatchdogState)
// and the dispatcher's lock as the watchdog, the incident and the inventory judge it: no lock, a stale one and
// a zombie's stay apart (`lockHolder` in lock-holder.ts answers null for the first two and for a zombie).
// recover.sh writes the intent too. The down record, the stay-down mark and a running recover's lock are
// build's (build/down-marks.ts), asked of its door. Nothing here reads the project's config.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readRecoverLock as recoverLock } from "../build/door.ts";
import { type Unreadable, pidIn, readMark } from "../shared/read-mark.ts";
import { pathsOf, signalable } from "./lock-holder.ts";

export { readDownRecord, readStayDown, stayDownMark } from "../build/door.ts";
export { type Unreadable, readMark } from "../shared/read-mark.ts";

const marksOf = (main: string) => {
  const loops = join(main, ".loops");
  return {
    intent: join(loops, ".dispatch-intent.json"),
    watchdog: join(loops, ".watchdog.json"),
  };
};

/** A time as the marks and the logs write it. */
export const stamp = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");

/** BY: `--restart`, for one kept while its own successor is on its way. */
export type Intent = { at?: string; why?: string; by?: string };

/** MAIN's kept intent to reopen its dispatcher, or null. */
export const readIntent = (main: string, say?: Unreadable): Intent | null =>
  readMark(marksOf(main).intent, say);

/** The watchdog's own state in MAIN, typed by the caller (watchdog-rules.ts WatchdogState), or null. */
export const readWatchdogState = <T extends object>(main: string, say?: Unreadable) =>
  readMark(marksOf(main).watchdog, say) as T | null;

/** Write the watchdog's own state in MAIN, atomically. */
export const writeWatchdogState = (main: string, state: object) => writeMark(marksOf(main).watchdog, state);

/** Is process PID alive? (EPERM means it is, just not ours; a zombie counts, as recover.sh's own check has it.) */
export function pidAlive(pid: number | null | undefined) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  return signalable(pid);
}

/** Whether a recover runs in MAIN, and the pid its lock holds. */
export const readRecoverLock = (main: string) => recoverLock(main, pidAlive);

/**
 * The dispatcher's lock in MAIN: none, live, or stale (its pid is gone, or it names none), and its pid. A stale one is
 * looked at once more: a dispatcher that ends frees it between two reads, and its successor may have it by then.
 */
export function readDispatchLock(
  main: string,
  alive = pidAlive,
): { lock: "none" | "live" | "stale"; pid: number | null } {
  const file = pathsOf(main).lock;
  const look = () => {
    if (!existsSync(file)) return { lock: "none", pid: null } as const;
    const pid = pidIn(file);
    if (alive(pid)) return { lock: "live", pid } as const;
    return existsSync(file) ? ({ lock: "stale", pid } as const) : ({ lock: "none", pid: null } as const);
  };
  const first = look();
  return first.lock === "stale" ? look() : first;
}

function writeMark(file: string, mark: object) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(mark, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/**
 * The intent to reopen a dispatcher ended by signal SIG keeps (RISA-3416): with no stop request
 * (BY empty: no `dispatch --stop`, `--restart` or `down`), nothing deliberate sent it, so the
 * watchdog's next tick recovers it. A `--restart` keeps one too (RISA-4204): it wants a
 * successor, so one that never takes the lock (the restarter gone between its stop and its
 * start) is reopened once it has had its time (watchdog-rules.ts), and a successor that does start leaves the dispatcher live, where a kept
 * intent is ignored and dropped. Any other deliberate stop keeps none (null), and so does SIGINT:
 * a Ctrl-C in the dispatcher's own terminal is a person stopping it. Pure.
 */
export function signalIntent(sig: string, by: string, now: number) {
  if (by === "--restart")
    return { at: stamp(now), why: `stopped by --restart: its successor never took the lock`, by };
  return by || sig === "SIGINT"
    ? null
    : { at: stamp(now), why: `the dispatcher took ${sig} with no stop request` };
}

/** Keep the dispatcher's intent to reopen (recover's own file), atomically. */
export function keepIntent(main: string, intent: Intent) {
  writeMark(marksOf(main).intent, intent);
}

/**
 * Drop a kept intent to reopen: a deliberate stop outranks an earlier stray signal's intent,
 * so a dispatcher started by hand after one and then stopped on purpose stays stopped.
 */
export function dropIntent(main: string) {
  rmSync(marksOf(main).intent, { force: true });
}
