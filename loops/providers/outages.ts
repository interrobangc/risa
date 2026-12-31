// The programs that are out, and the models whose runs fail for a reason no adapter knows. The first: one file an account and machine, `program-outages/<account>.json` beside
// the account state file, { since, why, by?, told? }. It is there from the first run that found the program out to
// the next one that program answers, so whoever tells of an outage tells once. A note nobody was told of
// a while after it was made is its teller's that died: the next run tells.
import { existsSync, linkSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { accountStatePath } from "./accounts.ts";
import { adapterFor } from "./registry.ts";
import { readRecordFile, updateRecord } from "../shared/update-record.ts";

/** How long a teller has before its note counts as told by nobody. */
const TELLING_MS = 2 * 60_000;

/** An outage to tell of: when it began, and the project that noted it first. */
type OutageNews = { since: string; by?: string };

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
 * null while an earlier note stands. One whose teller died, in a note that can't be changed now, is news to each
 * run, under its own start still. BY is the caller's project, and the news names the one that first noted it, whose
 * report may be filed already. Throws where there is no note and none can be made.
 */
export function noteOutage(
  env: NodeJS.ProcessEnv,
  program: string,
  why: string,
  { now = Date.now(), by }: { now?: number; by?: string } = {},
): OutageNews | null {
  const file = fileOf(env, program);
  if (!file) throw new Error("no machine folder to note it in");
  const since = new Date(now).toISOString();
  // Read before anything is written: a note that stands counts in a folder nothing can be written to as well.
  let note = readRecordFile(file);
  if (!note) {
    mkdirSync(dirname(file), { recursive: true });
    // Exclusive: of two runs that find it at once, one tells.
    if (made(file, `${JSON.stringify({ since, why, by })}\n`)) return { since, by };
    note = readRecordFile(file);
  }
  // One removed meanwhile is an outage that is over: nobody's to tell.
  const left = (was: any) =>
    !was?.told && now - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? now) >= TELLING_MS;
  if (!left(note)) return null;
  let news: OutageNews | null = null;
  try {
    updateRecord(file, (was) => {
      // Judged again under the lock: another run may have taken it over, or it may be over.
      if (!left(was)) return undefined;
      news = { since: was?.since ?? since, by: was?.by ?? by };
      return { ...was, ...news, why };
    });
  } catch (e) {
    // Its start still names it, so what was filed of it isn't filed anew.
    if (!note?.since) throw e;
    console.error(`${file} couldn't be taken over: ${e instanceof Error ? e.message : e}`);
    return { since: note.since, by: note.by ?? by };
  }
  return news;
}

/**
 * Whoever must hear of PROGRAM's outage that began at SINCE has: whether this call is what noted it. One that is
 * over, or a later one, is left alone.
 */
export function outageTold(env: NodeJS.ProcessEnv, program: string, since: string): boolean {
  const file = fileOf(env, program);
  if (!file || readRecordFile(file)?.since !== since) return false;
  let noted = false;
  updateRecord(file, (was) => {
    if (was?.since !== since || was.told) return undefined;
    noted = true;
    return { ...was, told: true };
  });
  return noted;
}

/** PROGRAM answers: its next outage is news again. Under the note's lock, so no teller's write brings it back. */
export function clearOutage(env: NodeJS.ProcessEnv, program: string): void {
  const file = fileOf(env, program);
  if (file && existsSync(file)) updateRecord(file, () => void rmSync(file, { force: true }));
}

/** The runs of one model that must fail in a row, for a reason no adapter knows, before anybody is told. */
export const FAILS_TOLD = 3;

/** The note of MODEL's failed runs on PROGRAM, beside the outages': { since, times, why, told? }. */
const failsOf = (env: NodeJS.ProcessEnv, program: string, model: string): string | null => {
  const outage = fileOf(env, program);
  return (
    outage &&
    join(dirname(outage), `${encodeURIComponent(`${outageKey(env, program)} ${model}`)}.failed.json`)
  );
};

/**
 * Counts a run of MODEL on PROGRAM that failed for WHY, which no adapter knows as an outage (RISA-5459). How many
 * have failed since SINCE with no answer between, once that is FAILS_TOLD and nobody was told; else null. Runs that
 * fail at once may each get it, with the one SINCE to name it by. Throws where it can't be noted.
 */
export function noteFailure(
  env: NodeJS.ProcessEnv,
  program: string,
  model: string,
  why: string,
  now = Date.now(),
): { since: string; times: number } | null {
  const file = failsOf(env, program, model);
  if (!file) throw new Error("no machine folder to note it in");
  const note = updateRecord(file, (was) => ({
    ...was,
    since: was?.since ?? new Date(now).toISOString(),
    times: (was?.times ?? 0) + 1,
    why,
  }));
  return note.times >= FAILS_TOLD && !note.told ? { since: note.since, times: note.times } : null;
}

/** Whoever must hear of MODEL's failures since SINCE has. */
export function failureTold(env: NodeJS.ProcessEnv, program: string, model: string, since: string): void {
  const file = failsOf(env, program, model);
  if (file && existsSync(file))
    updateRecord(file, (was) => (was?.since === since ? { ...was, told: true } : undefined));
}

/** MODEL answers on PROGRAM: its failures are counted anew. */
export function clearFailures(env: NodeJS.ProcessEnv, program: string, model: string): void {
  const file = failsOf(env, program, model);
  if (file && existsSync(file)) updateRecord(file, () => void rmSync(file, { force: true }));
}
