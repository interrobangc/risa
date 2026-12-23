// What another project's dispatcher on this machine says of itself, for the offers' verdict (scheduling's
// dispatcherVerdict, RISA-5063): its lock, its process and its state file, read here because they are
// dispatch's own. Stays until dispatch's round.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DispatcherFacts } from "../scheduling/door.ts";

/** Whether `kill(pid, 0)` finds PID (EPERM: it does, someone else's). */
const signalable = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/**
 * Whether PID is alive: signalable, not a zombie or exiting (`ps` stat `Z…` or holding
 * `E`; an empty or failed `ps` says not dying), and still signalable after the `ps` (a
 * zombie reaped in between reads as gone, RISA-3715). A copy of dispatch-tick.ts's
 * `pidAlive`, kept in step with it by sessions/tend-pid.test.mjs (RISA-2518).
 */
const pidAlive = (pid: number) => {
  if (!signalable(pid)) return false;
  const r = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 });
  const stat = r.status === 0 && typeof r.stdout === "string" ? r.stdout.trim() : "";
  if (stat.startsWith("Z") || stat.includes("E")) return false;
  return signalable(pid);
};

/**
 * The dispatcher of the repo whose main checkout is MAIN: the pid in its `.loops/.dispatch.lock` and whether it
 * is alive, and the pause and the drain's state in its `.loops/.dispatch.json`, read of a live one only.
 */
export function dispatcherHere(
  main: string,
  { alive = pidAlive }: { alive?: (pid: number) => boolean } = {},
): DispatcherFacts {
  const loops = join(main, ".loops");
  let pid: number | null = null;
  try {
    const n = Number(readFileSync(join(loops, ".dispatch.lock"), "utf8").trim());
    if (Number.isInteger(n) && n > 0) pid = n;
  } catch {
    // fallback: no lock, no dispatcher
  }
  if (pid === null || !alive(pid)) return { pid, alive: false, paused: false, drain: null };
  let state: Record<string, any> = {};
  try {
    state = JSON.parse(readFileSync(join(loops, ".dispatch.json"), "utf8")) ?? {};
  } catch {
    // fallback: no state file, never paused
  }
  return { pid, alive: true, paused: Boolean(state.paused), drain: state.drain?.state ?? null };
}
