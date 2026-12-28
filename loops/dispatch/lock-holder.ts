// The dispatcher's lock as read from outside, light (RISA-4173): its paths under .loops/,
// the state file's read and atomic write, whether a pid is alive, the lock's holder, and
// stopping that holder. It imports only Node built-ins, so a module that only reads or
// stops the dispatcher (autostart-service.ts) doesn't reach the dispatcher itself through state.ts,
// which re-exports these with the state's type. pidAlive and pidDying live here, and
// dispatch-tick.ts re-exports them.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { keepAsked } from "./restart-left.ts";

/** The dispatcher's paths but the landing folder and the wave's files (state.ts adds them through their doors, which aren't light). */
export function pathsOf(main: string, env = process.env) {
  const loops = join(main, ".loops");
  return {
    main,
    loops,
    lock: join(loops, ".dispatch.lock"),
    state: join(loops, ".dispatch.json"),
    log: join(loops, ".dispatch.log"),
    sessions: env.RISA_SESSIONS_DIR || join(loops, ".sessions"),
    asks: env.RISA_ASKS_DIR || join(loops, ".asks"),
    requests: env.RISA_REQUESTS_DIR || join(loops, ".requests"),
    notices: env.RISA_NOTICES_DIR || join(loops, ".notices"),
    cap: join(loops, ".prd-cap"),
    allow: join(loops, ".drain-allow"),
    usage: env.RISA_USAGE_DIR || join(dirname(env.RISA_SESSIONS_DIR || join(loops, ".sessions")), ".usage"),
  };
}

const stateUnread = (file: string) => (e: Error) => console.error(`state: ${file} unreadable: ${e.message}`);

/**
 * The state file's object, typed by the caller (state.ts readState: DispatchState); {} when there is none.
 * UNREAD is told of a file that is there and can't be read, which reads as {} too.
 */
export function readStateFile<T extends object>(file: string, unread = stateUnread(file)): T {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    // fallback: no state file yet (written by rename, so never half read)
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") unread(e as Error);
    return {} as T;
  }
}

/** Re-reads the state, applies FN, writes it atomically: a --pause written mid-tick survives. */
export function updateStateFile<T extends object>(
  file: string,
  fn: (s: T) => void,
  unread = stateUnread(file),
) {
  const s = readStateFile<T>(file, unread);
  fn(s);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(tmp, file);
  return s;
}

/** The highest --cap: the slots (lib.sh, 1-19). */
export const MAX_CAP = 19;

/**
 * The stored --cap (.loops/.prd-cap, lib.sh reads it too), or null when none or not 1-MAX_CAP; UNREAD is told
 * of a file that is there and can't be read.
 */
export function storedCap(
  file: string,
  unread = (e: Error) => console.error(`state: ${file} unreadable: ${e.message}`),
) {
  let text;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch (e) {
    // fallback: no stored cap
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") unread(e as Error);
    return null;
  }
  const n = /^[1-9][0-9]?$/.test(text) ? Number(text) : 0;
  return n >= 1 && n <= MAX_CAP ? n : null;
}

/**
 * Whether PID's process is gone in all but name: its `ps` stat a zombie (`Z…`) or
 * exiting (holds `E`, macOS), as rotate-into.sh's alive() reads `Z` (RISA-2295).
 * `kill(pid, 0)` still succeeds for those. An empty or failed `ps` says no.
 */
export function pidDying(pid: number): boolean {
  const r = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 });
  const stat = r.status === 0 && typeof r.stdout === "string" ? r.stdout.trim() : "";
  return stat.startsWith("Z") || stat.includes("E");
}

/** Whether `kill(pid, 0)` finds PID (EPERM: it does, someone else's). */
export const signalable = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * Whether PID is alive: `kill(pid, 0)` succeeds (or EPERM), it isn't a zombie or exiting,
 * and `kill(pid, 0)` still succeeds after the `ps`: a zombie reaped between the two
 * leaves `ps` finding nothing, which pidDying reads as no (RISA-3715).
 */
export const pidAlive = (pid: number): boolean => signalable(pid) && !pidDying(pid) && signalable(pid);

/** Whether PID is alive; a zombie or exiting process isn't (pidAlive, RISA-2295). */
export const alive = (pid: number) => !!pid && pidAlive(pid);

/** The running dispatcher's pid, or null (no lock, or its pid is gone). */
export function lockHolder(lock: string) {
  try {
    const pid = Number(readFileSync(lock, "utf8").trim());
    return alive(pid) ? pid : null;
  } catch (e) {
    // fallback: no lock
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`state: the lock ${lock} unreadable: ${(e as Error).message}`);
    return null;
  }
}

/**
 * Sends HOLDER TERM and waits RISA_DISPATCH_STOP_SECS (else SECS) for it to free the lock:
 * true once it has. It releases the lock on its way out (a zombie still answers kill 0).
 * BY (--stop, --restart) goes in the state first, for the stop mark's why (RISA-1037), with a --restart's ID.
 * MOOT, asked meanwhile, ends the wait early: the TERM has nothing left to stop.
 */
export async function stopHolder(
  { lock, state }: { lock: string; state: string },
  holder: number,
  by: string,
  secs = 10,
  { id, moot = () => false }: { id?: string; moot?: () => boolean } = {},
) {
  const asked = { pid: holder, by, ...(id ? { id } : {}) };
  // In its own file, and in the state, where an older release's dispatcher reads it. With neither the TERM still
  // stops it; its mark just won't say who sent it.
  const keeps = [
    () => keepAsked(dirname(state), asked),
    () => updateStateFile<{ stopRequest?: typeof asked | null }>(state, (s) => void (s.stopRequest = asked)),
  ];
  for (const keep of keeps)
    try {
      keep();
    } catch (e) {
      console.error(`state: the stop request failed to save: ${(e as Error).message}`);
    }
  try {
    process.kill(holder, "SIGTERM");
  } catch (e) {
    // One that ended by itself meanwhile is stopped.
    if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
  }
  const held = () => lockHolder(lock) === holder;
  // By the clock: each look runs a ps, slow on a busy machine.
  const end = Date.now() + Math.max(0.1, Number(process.env.RISA_DISPATCH_STOP_SECS || secs)) * 1000;
  while (Date.now() < end && held() && !moot()) await new Promise((r) => setTimeout(r, 100));
  return !held();
}
