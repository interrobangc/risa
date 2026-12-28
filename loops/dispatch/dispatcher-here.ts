// The dispatcher of a checkout on this machine, as one value: whether one runs, what it last said of itself and
// what it is set to. The one reader of its lock and state file for whoever asks from outside: scheduling's offers
// are handed it (dispatcherVerdict, RISA-5063), the tender plans over it. Reads only, and light: lock-holder.ts,
// the heartbeat and Node built-ins.
import { readFileSync } from "node:fs";
import { isStuck, staleLimitS, startOf, tickAgeS } from "./dispatch-tick.ts";
import { pathsOf, pidAlive, storedCap } from "./lock-holder.ts";
import type { DispatchState } from "./state.ts";

/**
 * `pid`: the one its lock names, alive or not (the lock goes on a clean stop, so a gone one died, RISA-1030);
 * null with no lock or no pid in it. `paused` and `drain` are a live one's only. The rest is what the state
 * says, whoever wrote it last: `tickAge` its last tick's age in seconds (null: unknown), `stale` whether it is
 * alive past the stale limit, `stopped` its stop mark, `stuck` the sessions it holds stuck. `cap`: the
 * stored --cap, null with none, read when it is asked for.
 */
/** What a project's dispatcher here says of itself: its lock's pid (null: none), whether that runs, the pause and the drain's state. */
export type DispatcherFacts = {
  pid: number | null;
  alive: boolean;
  paused: boolean;
  drain: string | null;
};

export type DispatcherHere = DispatcherFacts & {
  /** When it last started (startOf). */
  start: string | null;
  tickAge: number | null;
  stale: boolean;
  cap: number | null;
  stopped: NonNullable<DispatchState["stopped"]> | null;
  stuck: NonNullable<NonNullable<DispatchState["stuck"]>["sessions"]>;
};

type Given = {
  alive?: (pid: number) => boolean;
  now?: number;
  env?: NodeJS.ProcessEnv;
  /** Told of a lock, state or cap file that is there and can't be read; without it such a file reads as none. */
  unread?: (file: string, e: Error) => void;
};

/** The dispatcher of the repo whose main checkout is MAIN. */
export function dispatcherHere(
  main: string,
  { alive = pidAlive, now = Date.now(), env = process.env, unread }: Given = {},
): DispatcherHere {
  const p = pathsOf(main, env);
  let state: DispatchState = {};
  try {
    const v = JSON.parse(readFileSync(p.state, "utf8"));
    if (v && typeof v === "object") state = v;
  } catch (e) {
    // fallback: no state file yet: nothing said
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") unread?.(p.state, e as Error);
  }
  const pid = lockPid(p.lock, (e) => unread?.(p.lock, e));
  const live = pid !== null && alive(pid);
  const tickAge = tickAgeS(state, now, pid);
  return {
    pid,
    alive: live,
    paused: live && Boolean(state.paused),
    drain: (live && state.drain?.state) || null,
    start: startOf(state),
    tickAge,
    stale: isStuck(live, tickAge, staleLimitS(env)),
    // Read when asked for: most takers never do, and one that doesn't is told nothing of it.
    get cap() {
      return storedCap(p.cap, (e) => unread?.(p.cap, e));
    },
    stopped: state.stopped ?? null,
    stuck: state.stuck?.sessions ?? {},
  };
}

/** The pid LOCK names, alive or not; null with no lock, no pid in it, or one that can't be read, which UNREAD is told. */
function lockPid(lock: string, unread: (e: Error) => void) {
  try {
    const n = Number(readFileSync(lock, "utf8").trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch (e) {
    // fallback: no lock, no dispatcher
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") unread(e as Error);
    return null;
  }
}
