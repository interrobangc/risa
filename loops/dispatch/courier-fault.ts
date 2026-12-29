// The word on a courier that can't be installed (RISA-5619): the watchdog tries again at each run and logs why, and
// once it has failed for LASTING_MS one report goes to the user, as phone messages wait meanwhile. Since when it
// fails is the machine's (`courier-failed.json` beside its other files), gone at the first run that doesn't fail.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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
/** ID: this failure's own; SINCE: its first run (ms); BY: the project, by its main checkout, that tells of it, from BYAT on. */
type Noted = { id: string; since: number; by: string; byAt: number };
/** TOLD: its report is filed. */
type Failing = Noted & { told: boolean };

const noteOf = (env: NodeJS.ProcessEnv) => join(machineHome(env), "courier-failed.json");
/**
 * There once the failure ID is reported. A file of its own, by that id: who files takes seconds, and by then the note
 * may be gone or a later failure's, which this mark is never taken for, whatever the clock says.
 */
const TOLD = "courier-told.";
/** Whether ID is one a failure is given (randomUUID): the one rule for a note's and a mark's. */
const isId = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
const toldOf = (env: NodeJS.ProcessEnv, id: string) => join(machineHome(env), `${TOLD}${id}`);

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The note, or null for none; throws where it can't be read. */
function readNote(env: NodeJS.ProcessEnv): Failing | null {
  let text: string;
  try {
    text = readFileSync(noteOf(env), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const { id, since, by, byAt } = JSON.parse(text) ?? {};
  const isNote = typeof since === "number" && typeof byAt === "number" && typeof by === "string";
  if (!isNote || !isId(id)) throw new Error("it isn't a note of a failure");
  return { id, since, by, byAt, told: !!statSync(toldOf(env, id), { throwIfNoEntry: false }) };
}

/** Whole at once, for a reader that takes no lock. */
function writeNote(env: NodeJS.ProcessEnv, { id, since, by, byAt }: Noted) {
  const part = `${noteOf(env)}.${process.pid}`;
  writeFileSync(part, JSON.stringify({ id, since, by, byAt }));
  renameSync(part, noteOf(env));
}

/** The failure is over: its note goes, with every mark. */
function clear(env: NodeJS.ProcessEnv) {
  rmSync(noteOf(env), { force: true });
  for (const f of readdirSync(machineHome(env)))
    if (f.startsWith(TOLD) && isId(f.slice(TOLD.length))) rmSync(join(machineHome(env), f), { force: true });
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
      writeNote(env, { id: randomUUID(), since: now, by: main, byAt: now });
      // One that can't be read back would begin the ten minutes anew at each run: it throws.
      note = readNote(env) as Failing;
    } else if (!note.told && note.by !== main && now - note.byAt >= OTHERS_MS) {
      // Of several that take it over the first has it, and tells at its next run.
      writeNote(env, { ...note, by: main, byAt: now });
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
      if (existsSync(`${noteOf(env)}.lock`) || existsSync(noteOf(env))) withNote(env, () => clear(env));
      return;
    }
    // A report's key is its project's, so one project's watchdog tells, not each at once.
    let failure: string | null = null;
    try {
      const { note, tells } = noteFailure(env, main, now, log);
      if (!tells) return;
      failure = note.id;
    } catch (e) {
      if (isLocked(e)) throw e;
      // With no note nothing says how long it has failed: told at once, once a day.
      log(`courier: its failure can't be noted: ${why(e)}`);
    }
    const key = failure ?? new Date(now).toISOString().slice(0, 10);
    const text = `Phone chat's courier can't be started on ${machineName(env)}: ${message ?? "no reason given"}. Messages from the phone wait there until it runs. The watchdog tries again every five minutes; \`risa courier status\` says how it stands.`;
    const args = ["--report", text, "--once", `courier ${machineName(env)} ${key}`];
    const id = await file(main, env, run, log, args, "courier");
    if (!id) return;
    log(`courier: its failure is reported (${id})`);
    if (failure !== null) writeFileSync(toldOf(env, failure), "");
  } catch (e) {
    log(`courier: its failure couldn't be followed: ${why(e)}`);
  }
}
