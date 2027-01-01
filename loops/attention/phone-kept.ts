// What this machine keeps of the phone outside the hub, in ~/.risa/phone.json:
//   rang      the alarms sent from here while the hub couldn't be told, each until it is filed there or over
//   check     the last daily check of the sender, and whether its failure was told
//   unranked  the projects whose questions couldn't be ranked at the last ticks, and whether that was told
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withLock } from "../shared/lock.ts";
import { cacheDir } from "../store/live-backend.ts";
import type { PhoneNotice } from "./hub-phone.ts";

export type PhoneKept = {
  rang?: PhoneNotice[];
  check?: { at: string; told: boolean };
  unranked?: Record<string, { ticks: number; told: boolean }>;
};

/** Past the age at which a crashed writer's lock is taken over (shared/lock.ts). */
const LOCK_WAIT_MS = 45_000;

const fileOf = (env: NodeJS.ProcessEnv) => join(cacheDir(env), "phone.json");

/** What is kept; nothing for a missing file. One that doesn't read is SAID and counts as nothing, as an alarm must ring. */
export function phoneKept(env: NodeJS.ProcessEnv, say: (line: string) => void = console.error): PhoneKept {
  try {
    const kept = JSON.parse(readFileSync(fileOf(env), "utf8"));
    return kept && typeof kept === "object" && !Array.isArray(kept) ? kept : {};
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      say(`phone: ${fileOf(env)} doesn't read, so it counts as empty: ${(e as Error).message}`);
    return {};
  }
}

/** Changes what is kept by CHANGE, over the file as it is now, one process at a time: a change lost may be an alarm that rang. */
export function keepPhone(env: NodeJS.ProcessEnv, change: (kept: PhoneKept) => void) {
  const file = fileOf(env);
  const write = () => {
    const kept = phoneKept(env);
    const before = JSON.stringify(kept);
    change(kept);
    if (JSON.stringify(kept) === before) return;
    const temp = `${file}.${process.pid}`;
    writeFileSync(temp, `${JSON.stringify(kept, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, file);
  };
  mkdirSync(dirname(file), { recursive: true });
  withLock(`${file}.lock`, write, { what: "the phone's record", waitMs: LOCK_WAIT_MS });
}
