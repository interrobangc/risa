// The dispatcher's heartbeat, read from outside (RISA-1461): the watchdog, the tender's
// `tend` and `status` judge a live lock pid by its last tick too, so a process that no
// longer ticks isn't taken for a healthy one. Read-only over the dispatcher's state file
// (.loops/.dispatch.json `lastTickAt`, epoch ms, written every tick, paused or not; an
// older release kept it under `stuck.lastTickAt`); stopPid is the one thing that acts.
//
// Env: RISA_DISPATCH_STALE (seconds, 900: fifteen 60 s ticks, room for a long one),
// RISA_DISPATCH_STOP_SECS (10: stopPid's grace between TERM and KILL, as dispatch --stop's).

/** The stale limit's default, in seconds. */
export const STALE_S = 15 * 60;

/** The stale limit, in seconds: RISA_DISPATCH_STALE when a positive number, else STALE_S. */
export function staleLimitS(env = process.env) {
  const n = Number(env.RISA_DISPATCH_STALE);
  return Number.isFinite(n) && n > 0 ? n : STALE_S;
}

/**
 * The last tick's age in whole seconds from the dispatcher's state object; null when it
 * has none (an older dispatcher may not write it). Pure.
 * @param {any} state @param {number} now ms
 */
export function tickAgeS(state, now) {
  const at = typeof state?.lastTickAt === "number" ? state.lastTickAt : state?.stuck?.lastTickAt;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  return Math.max(0, Math.floor((now - at) / 1000));
}

/** Whether a live dispatcher is stuck: its tick older than LIMIT. An unknown age never is. Pure. */
export const isStuck = (
  /** @type {boolean} */ alive,
  /** @type {number | null | undefined} */ ageS,
  limitS = STALE_S,
) => alive && typeof ageS === "number" && ageS > limitS;

/** An age in seconds as whole minutes, for a line. */
export const minutesOf = (/** @type {number} */ s) => Math.floor(s / 60);

const alive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};

/**
 * Stop PID: TERM, then KILL after the grace if it's still there (a stuck event loop
 * never runs its TERM handler). Resolves to whether it's gone.
 * @param {number} pid @param {{ graceMs?: number, env?: NodeJS.ProcessEnv }} [opts]
 */
export async function stopPid(pid, { env = process.env, graceMs } = {}) {
  const grace = graceMs ?? Math.max(0.1, Number(env.RISA_DISPATCH_STOP_SECS) || 10) * 1000;
  const gone = async (/** @type {number} */ ms) => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      if (!alive(pid)) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return !alive(pid);
  };
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return !alive(pid);
  }
  if (await gone(grace)) return true;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    /* gone in between */
  }
  return gone(5000);
}
