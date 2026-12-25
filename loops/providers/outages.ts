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

const fileOf = (env: NodeJS.ProcessEnv, program: string): string | null => {
  const beside = accountStatePath(env);
  const key = adapterFor(program).account.key(env) ?? program;
  return beside && join(dirname(beside), "program-outages", `${encodeURIComponent(key)}.json`);
};

/** Notes that PROGRAM is out, for WHY. Whether that is news: false while an earlier note stands. */
export function noteOutage(env: NodeJS.ProcessEnv, program: string, why: string, now = Date.now()): boolean {
  const file = fileOf(env, program);
  if (!file) return true;
  mkdirSync(dirname(file), { recursive: true });
  try {
    // Exclusive: of two runs that find it at once, one tells.
    writeFileSync(file, `${JSON.stringify({ since: new Date(now).toISOString(), why })}\n`, { flag: "wx" });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    if (readRecordFile(file)?.told || now - statSync(file).mtimeMs < TELLING_MS) return false;
    // Taken over: its time is now, so a run beside this one leaves it alone.
    updateRecord(file, (was) => ({ ...was, why }));
    return true;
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
