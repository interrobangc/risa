// The programs that are out: one note an account and machine, `program-outages/<account>.json` beside
// the account state file, { since, why, told? }. It is there from the first run that found the program out to
// the next one that program answers, so whoever tells of an outage tells once. A note nobody was told of
// a while after it was made is its teller's that died: the next run tells. Where that folder can't be
// written, or there is no account state, the note goes in the caller's own folder (BESIDE), and a note in
// either counts. A `<account>.told` beside a note says what the note itself couldn't be made to.
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { accountStatePath } from "./accounts.ts";
import { adapterFor } from "./registry.ts";
import { readRecordFile, updateRecord } from "../shared/update-record.ts";

/** How long a teller has before its note counts as told by nobody. */
const TELLING_MS = 2 * 60_000;

type Note = { since: string; why: string; told?: boolean };

/** Where PROGRAM's note may be, the first to be written first. */
function filesOf(env: NodeJS.ProcessEnv, program: string, beside: string): string[] {
  const state = accountStatePath(env);
  const name = `${encodeURIComponent(adapterFor(program).account.key(env) ?? program)}.json`;
  return [...(state ? [join(dirname(state), "program-outages")] : []), beside].map((d) => join(d, name));
}

const toldFile = (file: string) => file.replace(/\.json$/, ".told");

/** Whether NOTE, FILE's, still has to be told: nobody was, and its teller has had its time. */
const stale = (file: string, note: Note | null, now: number) =>
  !note?.told &&
  !existsSync(toldFile(file)) &&
  now - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= TELLING_MS;

/** Makes FILE the note of an outage for WHY, or takes over a stale one: whether this run is the one that did. */
function claim(file: string, why: string, now: number): boolean {
  const since = new Date(now).toISOString();
  mkdirSync(dirname(file), { recursive: true });
  try {
    // Exclusive: of two runs that find it at once, one tells.
    writeFileSync(file, `${JSON.stringify({ since, why })}\n`, { flag: "wx" });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    // Taken over: its time is now, so a run beside this one leaves it alone. Asked under the lock: of two
    // that both found it stale, one tells.
    let mine = false;
    updateRecord(file, (was: Note | null) => {
      mine = stale(file, was, now);
      return mine ? { ...was, since: was?.since ?? since, why } : was;
    });
    return mine;
  }
}

/** Notes that PROGRAM is out, for WHY. Whether that is news: false while an earlier note stands. Throws when no folder takes the note. */
export function noteOutage(
  env: NodeJS.ProcessEnv,
  program: string,
  why: string,
  { beside, now = Date.now() }: { beside: string; now?: number },
): boolean {
  const files = filesOf(env, program, beside);
  if (files.some((f) => existsSync(f) && !stale(f, readRecordFile(f), now))) return false;
  let failed: unknown;
  for (const file of files)
    try {
      return claim(file, why, now);
    } catch (e) {
      failed = e;
    }
  throw failed;
}

/** Whoever must hear of PROGRAM's outage has. */
export function outageTold(env: NodeJS.ProcessEnv, program: string, beside: string): void {
  for (const file of filesOf(env, program, beside).filter((f) => existsSync(f)))
    try {
      updateRecord(file, (was) => ({ ...was, told: true }));
    } catch {
      // fallback: its lock is held, or the disk is full: an empty file needs neither
      writeFileSync(toldFile(file), "");
    }
}

/** PROGRAM answers, or its outage couldn't be told: the next one is news again. */
export function clearOutage(env: NodeJS.ProcessEnv, program: string, beside: string): void {
  let failed: unknown;
  for (const file of filesOf(env, program, beside).reverse())
    try {
      rmSync(file, { force: true });
      rmSync(toldFile(file), { force: true });
    } catch (e) {
      // The first folder is a file, say: it holds no note.
      if ((e as NodeJS.ErrnoException).code !== "ENOTDIR") failed = e;
    }
  if (failed) throw failed;
}
