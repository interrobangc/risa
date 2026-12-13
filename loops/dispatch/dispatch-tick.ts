// The dispatcher's heartbeat, read from outside (RISA-1461): the watchdog, the tender's
// `tend` and `status` judge a live lock pid by its last tick too, so a process that no
// longer ticks isn't taken for a healthy one. Read-only over the dispatcher's state file
// (.loops/.dispatch.json `lastTickAt`, epoch ms, written every tick, paused or not; an
// older release kept it under `stuck.lastTickAt`); stopPid is the one thing that acts.
//
// Env: RISA_DISPATCH_STALE (seconds, 900: fifteen 60 s ticks, room for a long one),
// RISA_DISPATCH_STOP_SECS (10: stopPid's grace between TERM and KILL, as dispatch --stop's).

import { spawnSync } from "node:child_process";

/** The stale limit's default, in seconds. */
export const STALE_S = 15 * 60;

/** The stale limit, in seconds: RISA_DISPATCH_STALE when a positive number, else STALE_S. */
export function staleLimitS(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.RISA_DISPATCH_STALE);
  return Number.isFinite(n) && n > 0 ? n : STALE_S;
}

/**
 * The last tick's age in whole seconds from the dispatcher's state object; null when it
 * has none (an older dispatcher may not write it). Pure. NOW is in ms.
 */
export function tickAgeS(state: any, now: number): number | null {
  const at = typeof state?.lastTickAt === "number" ? state.lastTickAt : state?.stuck?.lastTickAt;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  return Math.max(0, Math.floor((now - at) / 1000));
}

/** Whether a live dispatcher is stuck: its tick older than LIMIT. An unknown age never is. Pure. */
export const isStuck = (alive: boolean, ageS: number | null | undefined, limitS = STALE_S): boolean =>
  alive && typeof ageS === "number" && ageS > limitS;

/** An age in seconds as whole minutes, for a line. */
export const minutesOf = (s: number): number => Math.floor(s / 60);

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
const signalable = (pid: number): boolean => {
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

/**
 * Stop PID: TERM, then KILL after the grace if it's still there (a stuck event loop
 * never runs its TERM handler). Resolves to whether it's gone.
 */
export async function stopPid(
  pid: number,
  { env = process.env, graceMs }: { graceMs?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<boolean> {
  const grace = graceMs ?? Math.max(0.1, Number(env.RISA_DISPATCH_STOP_SECS) || 10) * 1000;
  const gone = async (ms: number): Promise<boolean> => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      if (!pidAlive(pid)) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return !pidAlive(pid);
  };
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // fallback: the TERM found no process, or one that isn't ours: pidAlive answers
    return !pidAlive(pid);
  }
  if (await gone(grace)) return true;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // fallback: gone in between
  }
  return gone(5000);
}
