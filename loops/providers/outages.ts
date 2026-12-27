// The programs that are out: one file an account and machine, `program-outages/<account>.json` beside
// the account state file, { since, why, told? }. It is there from the first run that found the program out to
// the next one that program answers, so whoever tells of an outage tells once. A note nobody was told of
// a while after it was made is its teller's that died: the next run tells.
import { linkSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { accountStatePath } from "./accounts.ts";
import { adapterFor } from "./registry.ts";
import { readRecordFile, updateRecord } from "../shared/update-record.ts";

/** How long a teller has before its note counts as told by nobody. */
const TELLING_MS = 2 * 60_000;

/** What names PROGRAM's outage under ENV: its account, else the program. */
export const outageKey = (env: NodeJS.ProcessEnv, program: string): string =>
  adapterFor(program).account.key(env) ?? program;

const fileOf = (env: NodeJS.ProcessEnv, program: string): string | null => {
  const beside = accountStatePath(env);
  return (
    beside && join(dirname(beside), "program-outages", `${encodeURIComponent(outageKey(env, program))}.json`)
  );
};

/** Makes FILE with TEXT, whole or not at all: false when it is there. */
function made(file: string, text: string): boolean {
  const tmp = `${file}.${process.pid}.new`;
  try {
    writeFileSync(tmp, text);
    linkSync(tmp, file);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return false;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * Notes that PROGRAM is out, for WHY. News, with when the outage began, for the one run that is to tell of it;
 * null while an earlier note stands. Throws where it can't be noted.
 */
export function noteOutage(
  env: NodeJS.ProcessEnv,
  program: string,
  why: string,
  now = Date.now(),
): { since: string } | null {
  const file = fileOf(env, program);
  if (!file) throw new Error("no machine folder to note it in");
  mkdirSync(dirname(file), { recursive: true });
  const since = new Date(now).toISOString();
  // Exclusive: of two runs that find it at once, one tells.
  if (made(file, `${JSON.stringify({ since, why })}\n`)) return { since };
  // One removed meanwhile is an outage that is over: nobody's to tell.
  const left = (note: any) =>
    !note?.told && now - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? now) >= TELLING_MS;
  if (!left(readRecordFile(file))) return null;
  let news: { since: string } | null = null;
  updateRecord(file, (was) => {
    // Judged again under the lock: another run may have taken it over, or it may be over.
    if (was && !left(was)) return was;
    news = { since: was?.since ?? since };
    return { ...was, ...news, why };
  });
  return news;
}

/** Whoever must hear of PROGRAM's outage that began at SINCE has; one that is over, or a later one, is left alone. */
export function outageTold(env: NodeJS.ProcessEnv, program: string, since: string): void {
  const file = fileOf(env, program);
  if (!file || readRecordFile(file)?.since !== since) return;
  updateRecord(file, (was) => (was?.since === since ? { ...was, told: true } : was));
}

/** PROGRAM answers: its next outage is news again. */
export function clearOutage(env: NodeJS.ProcessEnv, program: string): void {
  const file = fileOf(env, program);
  if (file) rmSync(file, { force: true });
}
