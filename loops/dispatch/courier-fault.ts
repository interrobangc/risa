// The word on a courier that can't be installed (RISA-5619): the watchdog tries again at each run and logs why, and
// once it has failed for LASTING_MS one report goes to the user, as phone messages wait meanwhile. Since when it
// fails is the machine's (`courier-failed.json` beside its other files), gone at the first run that doesn't fail.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { machineName } from "../config/machine-name.ts";
import { machineHome } from "../config/machine.ts";
import { defaultRun, file } from "./incident.ts";
import type { Run } from "./incident.ts";

/** How long it fails before that is told: two runs of the watchdog after the first. */
export const LASTING_MS = 10 * 60_000;
/** How long the project that is to tell of it may leave it untold before another's takes that over (it may be gone). */
export const OTHERS_MS = 3 * LASTING_MS;
/** SINCE: its first failure (ms); BY: the project, by its main checkout, that tells of it, from BYAT on; TOLD: the report is filed. */
type Failing = { since: number; by: string; byAt: number; told: boolean };

const noteOf = (env: NodeJS.ProcessEnv) => join(machineHome(env), "courier-failed.json");

/** The note, null for none or one that can't be read, which is made anew. */
function readNote(env: NodeJS.ProcessEnv): Failing | null {
  try {
    const note = JSON.parse(readFileSync(noteOf(env), "utf8"));
    return typeof note?.since === "number" && typeof note.byAt === "number"
      ? { since: note.since, by: note.by, byAt: note.byAt, told: note.told === true }
      : null;
  } catch {
    // fallback: no note, or a torn one: it fails since now
    return null;
  }
}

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
    if (did !== "failed") return rmSync(noteOf(env), { force: true });
    const known = readNote(env);
    const note = known ?? { since: now, by: main, byAt: now, told: false };
    const keep = (n: Failing) => {
      mkdirSync(dirname(noteOf(env)), { recursive: true });
      // Whole at once: another project's watchdog may read it now.
      const part = `${noteOf(env)}.${process.pid}`;
      writeFileSync(part, JSON.stringify(n));
      renameSync(part, noteOf(env));
    };
    // A report's key is its project's, so one project's watchdog tells, not each at once.
    let lasting = note.by === main && now - note.since >= LASTING_MS;
    let key = String(note.since);
    try {
      if (!known) keep(note);
      // Of several that take it over at once the last to write has it, and tells at its next run.
      else if (!note.told && note.by !== main && now - note.byAt >= OTHERS_MS)
        return keep({ ...note, by: main, byAt: now });
    } catch (e) {
      // With no note nothing says how long it has failed: told at once, once a day.
      log(`courier: its failure can't be noted: ${e instanceof Error ? e.message : e}`);
      lasting = true;
      key = new Date(now).toISOString().slice(0, 10);
    }
    if (note.told || !lasting) return;
    const text = `Phone chat's courier can't be started on ${machineName(env)}: ${message ?? "no reason given"}. Messages from the phone wait there until it runs. The watchdog tries again every five minutes; \`risa courier status\` says how it stands.`;
    const args = ["--report", text, "--once", `courier ${machineName(env)} ${key}`];
    const id = await file(main, env, run, log, args, "courier");
    if (!id) return;
    log(`courier: its failure is reported (${id})`);
    if (key === String(note.since)) keep({ ...note, told: true });
  } catch (e) {
    log(`courier: its failure couldn't be followed: ${e instanceof Error ? e.message : e}`);
  }
}
