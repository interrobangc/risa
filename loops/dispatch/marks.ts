// What a stop, a recover and the watchdog leave beside the dispatcher's state, under a checkout's .loops/, each
// with its one reader here:
//   .stay-down.json        `down --stay`: { at, why }; nothing comes back until a recover by hand
//   .down.json             the down record: what `down` stopped, for recover to bring back
//   .dispatch-intent.json  the kept intent to reopen the dispatcher: { at, why }
//   .recover.lock          a running recover's pid
//   .watchdog.json         the watchdog's own state (watchdog-rules.ts WatchdogState)
// and the dispatcher's lock as the watchdog, the incident and the inventory judge it: no lock, a stale one and
// a zombie's stay apart (`lockHolder` in lock-holder.ts answers null for the first two and for a zombie).
// recover.sh and down.sh write the first four too. Nothing here reads the project's config.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathsOf } from "./lock-holder.ts";

/** Told of a file that is there and doesn't read as an object. */
export type Unreadable = (file: string, why: string) => void;

const marksOf = (main: string) => {
  const loops = join(main, ".loops");
  return {
    stayDown: join(loops, ".stay-down.json"),
    down: join(loops, ".down.json"),
    intent: join(loops, ".dispatch-intent.json"),
    recover: join(loops, ".recover.lock"),
    watchdog: join(loops, ".watchdog.json"),
  };
};

/** A time as the marks and the logs write it. */
export const stamp = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");

/** FILE's JSON object, or null: missing, unreadable (SAY is told) or not an object. */
export function readMark(file: string, say: Unreadable = () => {}): Record<string, any> | null {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch (e) {
    // fallback: no such mark
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") say(file, e instanceof Error ? e.message : String(e));
    return null;
  }
}

/** MAIN's stay-down mark, or null. */
export const readStayDown = (main: string, say?: Unreadable): { at?: string; why?: string } | null =>
  readMark(marksOf(main).stayDown, say);

/** Whether MAIN has a stay-down mark, readable or not. */
export const stayDownMark = (main: string) => existsSync(marksOf(main).stayDown);

/** MAIN's kept intent to reopen its dispatcher, or null. */
export const readIntent = (main: string, say?: Unreadable): { at?: string; why?: string } | null =>
  readMark(marksOf(main).intent, say);

/** The watchdog's own state in MAIN, typed by the caller (watchdog-rules.ts WatchdogState), or null. */
export const readWatchdogState = <T extends object>(main: string, say?: Unreadable) =>
  readMark(marksOf(main).watchdog, say) as T | null;

/** Write the watchdog's own state in MAIN, atomically. */
export const writeWatchdogState = (main: string, state: object) => writeMark(marksOf(main).watchdog, state);

/** MAIN's down record and its path; one that is there and doesn't read is null, `error` saying why. */
export function readDownRecord(main: string): {
  path: string;
  record: Record<string, any> | null;
  error?: string;
} {
  const path = marksOf(main).down;
  if (!existsSync(path)) return { path, record: null };
  try {
    const record = JSON.parse(readFileSync(path, "utf8"));
    if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error("not a JSON object");
    return { path, record };
  } catch (e) {
    return { path, record: null, error: `${path}: ${(e as Error).message}` };
  }
}

/** Is process PID alive? (EPERM means it is, just not ours; a zombie counts, as recover.sh's own check has it.) */
export function pidAlive(pid: number | null | undefined) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The pid a lock file holds, or null: no file, or no pid in it. */
const pidIn = (file: string) => {
  try {
    return Number(readFileSync(file, "utf8").trim()) || null;
  } catch {
    // fallback: no lock file, or one that can't be read: no pid to name
    return null;
  }
};

/** Whether a recover runs in MAIN, and the pid its lock holds. */
export function readRecoverLock(main: string): { running: boolean; pid: number | null } {
  const pid = pidIn(marksOf(main).recover);
  return { running: pidAlive(pid), pid };
}

/** The dispatcher's lock in MAIN: none, live, or stale (its pid is gone, or it names none), and its pid. */
export function readDispatchLock(main: string): { lock: "none" | "live" | "stale"; pid: number | null } {
  const file = pathsOf(main).lock;
  if (!existsSync(file)) return { lock: "none", pid: null };
  const pid = pidIn(file);
  return { lock: pidAlive(pid) ? "live" : "stale", pid };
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
 * start) is reopened, and a successor that does start leaves the dispatcher live, where a kept
 * intent is ignored and dropped. Any other deliberate stop keeps none (null), and so does SIGINT:
 * a Ctrl-C in the dispatcher's own terminal is a person stopping it. Pure.
 */
export function signalIntent(sig: string, by: string, now: number) {
  if (by === "--restart")
    return { at: stamp(now), why: `stopped by --restart: its successor never took the lock` };
  return by || sig === "SIGINT"
    ? null
    : { at: stamp(now), why: `the dispatcher took ${sig} with no stop request` };
}

/** Keep the dispatcher's intent to reopen (recover's own file), atomically. */
export function keepIntent(main: string, intent: { at: string; why: string }) {
  writeMark(marksOf(main).intent, intent);
}

/**
 * Drop a kept intent to reopen: a deliberate stop outranks an earlier stray signal's intent,
 * so a dispatcher started by hand after one and then stopped on purpose stays stopped.
 */
export function dropIntent(main: string) {
  rmSync(marksOf(main).intent, { force: true });
}
