// The programs that are out: one file an account and machine, `program-outages/<account>.json` beside
// the account state file, { since, why, told? }. It is there from the first run that found the program out to
// the next one that program answers, so whoever tells of an outage tells once. A note nobody was told of
// a while after it was made is its teller's that died: the next run tells.
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { accountStatePath } from "./accounts.ts";
import { adapterFor } from "./registry.ts";
import { readRecordFile, updateRecord } from "../shared/update-record.ts";

/** How long a teller has before its note counts as told by nobody. */
const TELLING_MS = 2 * 60_000;

type Note = { since: string; why: string; told?: boolean };

const fileOf = (env: NodeJS.ProcessEnv, program: string): string | null => {
  const beside = accountStatePath(env);
  const key = adapterFor(program).account.key(env) ?? program;
  return beside && join(dirname(beside), "program-outages", `${encodeURIComponent(key)}.json`);
};

/**
 * Notes that PROGRAM is out, for WHY. Since when it is, for the one caller that must tell of it; null while an
 * earlier note stands: told, or its teller still at it.
 */
export function noteOutage(
  env: NodeJS.ProcessEnv,
  program: string,
  why: string,
  now = Date.now(),
): string | null {
  const since = new Date(now).toISOString();
  const file = fileOf(env, program);
  if (!file) return since;
  mkdirSync(dirname(file), { recursive: true });
  try {
    // Exclusive: of two runs that find it at once, one tells.
    writeFileSync(file, `${JSON.stringify({ since, why })}\n`, { flag: "wx" });
    return since;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    const stale = (note: Note | null) =>
      !note?.told && now - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= TELLING_MS;
    if (!stale(readRecordFile(file))) return null;
    // Taken over: its time is now, so a run beside this one leaves it alone. Asked again under the lock: of
    // two that both found it stale, one tells.
    let mine = false;
    const note: Note = updateRecord(file, (was: Note | null) => {
      mine = stale(was);
      return mine ? { ...was, since: was?.since ?? since, why } : was;
    });
    return mine ? note.since : null;
  }
}

/** Whoever must hear of PROGRAM's outage has. */
export function outageTold(env: NodeJS.ProcessEnv, program: string): void {
  const file = fileOf(env, program);
  if (file) updateRecord(file, (was) => ({ ...was, told: true }));
}

/** PROGRAM answers, or its outage couldn't be told: the next one is news again. */
export function clearOutage(env: NodeJS.ProcessEnv, program: string): void {
  const file = fileOf(env, program);
  if (file) rmSync(file, { force: true });
}
