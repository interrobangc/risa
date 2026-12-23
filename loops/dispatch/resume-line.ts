// The dispatcher's log line for a resume, and when the last one was (cut from sessions/coordinator.ts).
// Light: lock-holder.ts for the log's place, and Node built-ins.
import { readFileSync } from "node:fs";
import { pathsOf } from "./lock-holder.ts";

/**
 * The dispatcher's log line for a pause the hub no longer holds (dispatch/dispatch-pause.ts writes
 * it).
 */
export const HUB_RESUMED = "resumed (the hub's pause is lifted)";

/**
 * The time (ms) of the last resume in the dispatcher log at LOG: `<stamp> resumed` (written on
 * `dispatch --resume`), or the line of a tick that found the hub's pause lifted
 * (HUB_RESUMED), first in its entry or indented under it, at the
 * entry's stamp; null with none or no log. Reads only.
 */
export function lastResume(log: string): number | null {
  let text: string;
  try {
    text = readFileSync(log, "utf8");
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err.code !== "ENOENT") console.error(`coordinator: ${log} wasn't read: ${err.message}`);
    return null; // no log: no resume
  }
  let at: number | null = null;
  let entry = NaN; // the stamp of the entry a line is in
  for (const line of text.split("\n")) {
    const [, stamp, said] = /^(\S*) +(.*)$/.exec(line) ?? [];
    if (stamp) entry = Date.parse(stamp);
    const resumed = said === HUB_RESUMED || (stamp && said === "resumed");
    if (resumed && !Number.isNaN(entry)) at = entry;
  }
  return at;
}

/** `lastResume` of the dispatcher whose main checkout is MAIN. */
export const lastResumeHere = (main: string): number | null => lastResume(pathsOf(main).log);
