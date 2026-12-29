// The word on a courier that can't be installed (RISA-5619): the watchdog tries again at each run and logs why, and
// once it has failed for LASTING_MS one report goes to the user, as phone messages wait meanwhile. Since when it
// fails is the machine's (`courier-failed.json` beside its other files), gone at the first run that doesn't fail.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { machineName } from "../config/machine-name.ts";
import { machineHome } from "../config/machine.ts";
import { PAST_STALE_MS, underLock } from "../shared/update-record.ts";
import { defaultRun, file } from "./incident.ts";
import type { Run } from "./incident.ts";

/** How long it fails before that is told: two runs of the watchdog after the first. */
export const LASTING_MS = 10 * 60_000;
/** How long the project that is to tell of it may leave it untold before another's takes that over (it may be gone). */
export const OTHERS_MS = 3 * LASTING_MS;
/** SINCE: its first failure (ms); BY: the project, by its main checkout, that tells of it, from BYAT on; TOLD: its report is filed. */
type Noted = { since: number; by: string; byAt: number };
type Failing = Noted & { told: boolean };

const noteOf = (env: NodeJS.ProcessEnv) => join(machineHome(env), "courier-failed.json");
/**
 * Holds the start (SINCE) of the last failure that was reported. Beside the note, and by that start: the one who files
 * takes seconds, and by then the note may be gone, or a later failure's, which this mark is never taken for.
 */
const toldOf = (env: NodeJS.ProcessEnv) => join(machineHome(env), "courier-told.json");

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What the file PATH, one of the two, holds; null: it isn't there. Throws where it can't be read. */
function readJson(path: string) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Whether the failure since SINCE is reported. A mark that can't be read says no: a report filed again under its key is none. */
function isTold(env: NodeJS.ProcessEnv, since: number): boolean {
  try {
    // One from before it came is of an earlier failure; one told late never takes a later one's place.
    return Number(readJson(toldOf(env)) ?? 0) >= since;
  } catch {
    // fallback: its telling is tried again, and its mark written again
    return false;
  }
}

/** The note, or null for none; throws where it can't be read. */
function readNote(env: NodeJS.ProcessEnv): Failing | null {
  if (!existsSync(noteOf(env))) return null;
  const note = readJson(noteOf(env));
  if (typeof note?.since !== "number" || typeof note.byAt !== "number" || typeof note.by !== "string")
    throw new Error("it isn't a note of a failure");
  return { since: note.since, by: note.by, byAt: note.byAt, told: isTold(env, note.since) };
}

/** Whole at once, for a reader that takes no lock. */
function writeJson(path: string, what: Noted | number) {
  const part = `${path}.${process.pid}`;
  writeFileSync(part, JSON.stringify(what));
  renameSync(part, path);
}

/**
 * FN with the note its own: each project's watchdog changes it.
 * A lock that a killed one left is waited out: a courier that runs again must clear the note, or its next failure
 * would pass for this one, told already.
 */
const withNote = <T>(env: NodeJS.ProcessEnv, fn: () => T): T => underLock(noteOf(env), fn, PAST_STALE_MS);
/** Whether E says that another watchdog had the note all the while. */
const isLocked = (e: unknown) =>
  e instanceof Error && (e.cause as NodeJS.ErrnoException | undefined)?.code === "EEXIST";

/** The failure as noted, by this run in MAIN if by none before, and whether that project TELLS of it now. */
const noteFailure = (env: NodeJS.ProcessEnv, main: string, now: number, log: (line: string) => void) =>
  withNote(env, (): { note: Failing; tells: boolean } => {
    let note: Failing | null = null;
    try {
      note = readNote(env);
    } catch (e) {
      log(`courier: the note of its failure can't be read, so it fails since now: ${why(e)}`);
    }
    if (!note) {
      writeJson(noteOf(env), { since: now, by: main, byAt: now });
      // One that can't be read back would begin the ten minutes anew at each run: it throws.
      note = readNote(env) as Failing;
    } else if (!note.told && note.by !== main && now - note.byAt >= OTHERS_MS) {
      // Of several that take it over the first has it, and tells at its next run.
      writeJson(noteOf(env), { since: note.since, by: main, byAt: now });
      return { note, tells: false };
    }
    return { note, tells: !note.told && note.by === main && now - note.since >= LASTING_MS };
  });

/** What the watchdog's run in MAIN does about its courier's answer (DID, MESSAGE). Never throws. */
export async function followCourier({
  main,
  env,
  log,
  now,
  did,
  message,
  run = defaultRun,
}: {
  did: string;
  message?: string;
  main: string;
  env: NodeJS.ProcessEnv;
  log: (line: string) => void;
  now: number;
  run?: Run;
}): Promise<void> {
  try {
    // Another project's watchdog isn't the machine config's: it knows nothing of the courier.
    if (did === "not-configured") return;
    if (did !== "failed") {
      // Its lock alone: another project's watchdog is just writing it. Asked first, as the note is there once that is gone.
      if (existsSync(`${noteOf(env)}.lock`) || existsSync(noteOf(env)))
        withNote(env, () => rmSync(noteOf(env), { force: true }));
      return;
    }
    // A report's key is its project's, so one project's watchdog tells, not each at once.
    let since: number | null = null;
    try {
      const { note, tells } = noteFailure(env, main, now, log);
      if (!tells) return;
      since = note.since;
    } catch (e) {
      if (isLocked(e)) throw e;
      // With no note nothing says how long it has failed: told at once, once a day.
      log(`courier: its failure can't be noted: ${why(e)}`);
    }
    const key = since === null ? new Date(now).toISOString().slice(0, 10) : String(since);
    const text = `Phone chat's courier can't be started on ${machineName(env)}: ${message ?? "no reason given"}. Messages from the phone wait there until it runs. The watchdog tries again every five minutes; \`risa courier status\` says how it stands.`;
    const args = ["--report", text, "--once", `courier ${machineName(env)} ${key}`];
    const id = await file(main, env, run, log, args, "courier");
    if (!id) return;
    log(`courier: its failure is reported (${id})`);
    if (since !== null && !isTold(env, since)) writeJson(toldOf(env), since);
  } catch (e) {
    log(`courier: its failure couldn't be followed: ${why(e)}`);
  }
}
