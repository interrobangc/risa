// The small files that mark a checkout's state under .loops/, read: a JSON object, or a pid.
import { readFileSync } from "node:fs";

/** Told of a file that is there and doesn't read as an object. */
export type Unreadable = (file: string, why: string) => void;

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

/** The pid a lock file holds, or null: no file, or no pid in it. */
export function pidIn(file: string): number | null {
  try {
    return Number(readFileSync(file, "utf8").trim()) || null;
  } catch {
    // fallback: no lock file, or one that can't be read: no pid to name
    return null;
  }
}
