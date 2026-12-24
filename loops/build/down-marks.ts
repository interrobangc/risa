// What `down` and `recover` leave under a checkout's .loops/, each with its one reader here:
//   .down.json       the down record: what `down` stopped, for recover to bring back
//   .stay-down.json  `down --stay`: { at, why }; nothing comes back until a recover by hand
//   .recover.lock    a running recover's pid
// A writer is handed the file's path, which down.sh gives it. Nothing here reads the project's config.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Unreadable, pidIn, readMark } from "../shared/read-mark.ts";

const downPath = (main: string) => join(main, ".loops", ".down.json");
const stayDownPath = (main: string) => join(main, ".loops", ".stay-down.json");
const recoverLockPath = (main: string) => join(main, ".loops", ".recover.lock");

function replace(path: string, value: object) {
  writeFileSync(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

/** MAIN's down record and its path; one that is there and doesn't read is null, `error` saying why. */
export function readDownRecord(main: string): {
  path: string;
  record: Record<string, any> | null;
  error?: string;
} {
  const path = downPath(main);
  if (!existsSync(path)) return { path, record: null };
  try {
    const record = JSON.parse(readFileSync(path, "utf8"));
    if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error("not a JSON object");
    return { path, record };
  } catch (e) {
    return { path, record: null, error: `${path}: ${(e as Error).message}` };
  }
}

/** Write the down record at PATH, atomically. */
export const writeDownRecord = (path: string, record: object) => replace(path, record);

/** MAIN's stay-down mark, or null. */
export const readStayDown = (main: string, say?: Unreadable): { at?: string; why?: string } | null =>
  readMark(stayDownPath(main), say);

/** Whether MAIN has a stay-down mark, readable or not. */
export const stayDownMark = (main: string) => existsSync(stayDownPath(main));

/** Write the stay-down mark at PATH, atomically. */
export const writeStayDown = (path: string, why: string, at = new Date().toISOString()) =>
  replace(path, { at, why });

/** Whether a recover runs in MAIN, by ALIVE, and the pid its lock holds. */
export function readRecoverLock(
  main: string,
  alive: (pid: number | null) => boolean,
): { running: boolean; pid: number | null } {
  const pid = pidIn(recoverLockPath(main));
  return { running: alive(pid), pid };
}
