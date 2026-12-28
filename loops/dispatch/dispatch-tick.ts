// The dispatcher's heartbeat, read from outside (RISA-1461): the watchdog, the tender's
// `tend` and `status` judge a live lock pid by its last tick too, so a process that no
// longer ticks isn't taken for a healthy one. Read-only over the dispatcher's state file
// (.loops/.dispatch.json `lastTickAt`, epoch ms, written every tick, paused or not; an
// older release kept it under `stuck.lastTickAt`); stopPid is the one thing that acts.
// A tick waiting on a command it bounds (`busy`, step-memory.ts beatRuns) is alive until that
// command's limit, and each one's end is a heartbeat, so several slow launches in one tick
// never read as stuck (RISA-4618); one past its limit, or a tick waiting on nothing, does. One
// started since (the state's `started`, or an older release's `code`) is judged from its start: the last tick is an
// earlier one's (RISA-5522).
//
// Env: RISA_DISPATCH_STALE (seconds, 900: fifteen 60 s ticks, room for a long one),
// RISA_DISPATCH_STOP_SECS (10: stopPid's grace between TERM and KILL, as dispatch --stop's).

import { pidAlive, readStateFile } from "./lock-holder.ts";

/** The stale limit's default, in seconds. */
export const STALE_S = 15 * 60;

/** The stale limit, in seconds: RISA_DISPATCH_STALE when a positive number, else STALE_S. */
export function staleLimitS(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.RISA_DISPATCH_STALE);
  return Number.isFinite(n) && n > 0 ? n : STALE_S;
}

/**
 * The last tick's age in whole seconds from the dispatcher's state object, or its start's where that is later or it
 * has had no tick, 0 while a command
 * it waits on is inside its limit; null when it has none (an older dispatcher may not write
 * it). PID: the dispatcher asked about; null too while the state still names another as the last to start, as it
 * is about to say so itself. Pure. NOW is in ms.
 */
export function tickAgeS(state: any, now: number, pid: number | null = null): number | null {
  const starts = [state?.started, state?.code].filter((s) => typeof s?.pid === "number");
  const own = pid === null ? starts : starts.filter((s) => s.pid === pid);
  if (starts.length && !own.length) return null;
  const started = own.map((s) => Date.parse(s.at)).filter((t) => !Number.isNaN(t));
  const at = typeof state?.lastTickAt === "number" ? state.lastTickAt : state?.stuck?.lastTickAt;
  const known = [at, ...started].filter((t) => typeof t === "number" && Number.isFinite(t));
  if (!known.length) return null;
  const until = typeof state?.busy?.until === "number" ? [state.busy.until] : [];
  return Math.max(0, Math.floor((now - Math.max(...known, ...until)) / 1000));
}

type Starts = { started?: { at?: string }; code?: { at?: string } };
/** When the dispatcher STATE names last started (an older release's: its `code`), or null. Pure. */
export const startOf = (state: Starts | null | undefined): string | null =>
  state?.started?.at ?? state?.code?.at ?? null;

/** Whether a live dispatcher is stuck: its tick older than LIMIT. An unknown age never is. Pure. */
export const isStuck = (alive: boolean, ageS: number | null | undefined, limitS = STALE_S): boolean =>
  alive && typeof ageS === "number" && ageS > limitS;

/** An age in seconds as whole minutes, for a line. */
export const minutesOf = (s: number): number => Math.floor(s / 60);

// pidDying and pidAlive moved to lock-holder.ts (light, RISA-4173); re-exported for their importers.
export { pidAlive, pidDying } from "./lock-holder.ts";

/**
 * Stop PID: TERM, then KILL after the grace if it's still there (a stuck event loop
 * never runs its TERM handler). Resolves to whether it's gone. STATE, the dispatcher's
 * state file, and SEEN, its start (startOf) when it was found stuck: one that started again
 * under the same pid since is gone too, and never signalled, as its new start may be landing
 * (a --restart left to it, RISA-5585).
 */
export async function stopPid(
  pid: number,
  {
    env = process.env,
    graceMs,
    state,
    seen,
  }: { graceMs?: number; env?: NodeJS.ProcessEnv; state?: string; seen?: string | null } = {},
): Promise<boolean> {
  const grace = graceMs ?? Math.max(0.1, Number(env.RISA_DISPATCH_STOP_SECS) || 10) * 1000;
  // Whose start stands now can't be told: nothing is sent, as it may be another's.
  let unread = false;
  const start = () => {
    unread = false;
    const said = (e: Error) => {
      unread = true;
      console.error(`state: ${state} unreadable: ${e.message}`);
    };
    return state ? startOf(readStateFile<Starts>(state, said)) : null;
  };
  const was = seen === undefined ? start() : seen;
  const ended = () => {
    if (!pidAlive(pid)) return true;
    const now = start();
    return !unread && now !== null && now !== was;
  };
  const gone = async (ms: number): Promise<boolean> => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      if (ended()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return ended();
  };
  if (ended()) return true;
  if (unread) return false;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // fallback: the TERM found no process, or one that isn't ours: pidAlive answers
    return !pidAlive(pid);
  }
  if (await gone(grace)) return true;
  if (unread) return false;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // fallback: gone in between
  }
  return gone(5000);
}
