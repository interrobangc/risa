// The place a plain start takes on this machine before its session has a record (RISA-6164). A start's worktree is made
// first, which may take half an hour, and only then is its record written with its launch marked out, which counts as a
// lane (sessions' runningLanes). Till then another project's start would find the last lane free. So the claim step
// puts one file a project beside the machine config, under the lock the machine's lanes are counted under, and the
// start step takes it away. A project's dispatcher makes one start at a time, so one file is enough. One whose
// dispatcher is gone, or that is older than any start, holds nothing.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { machineConfigPath } from "../config/machine.ts";
import { launchOut, readRecord, recordLive } from "../sessions/door.ts";
import { processOf, processProbe } from "../shared/processes.ts";
import { SETUP_TIMEOUT_MS } from "./cadence.ts";

/** What a start holds: its session's name and records' folder, the dispatcher's process and its start, and when it was taken. */
type Place = { dir: string; name: string; pid: number; started: number; at: number };

const PREFIX = ".lane-place.";
const SUFFIX = ".json";
/** Past this a place is none: the longest worktree setup, and its launch. */
const PLACE_MOST_MS = SETUP_TIMEOUT_MS + 10 * 60_000;
/** How far two reads of one process's start may differ. */
const SAME_START_MS = 2_000;

const folderOf = (env: NodeJS.ProcessEnv) => {
  const file = machineConfigPath(env);
  return file ? dirname(file) : null;
};
const fileOf = (folder: string, sessions: string) =>
  join(folder, `${PREFIX}${createHash("sha256").update(sessions).digest("hex").slice(0, 16)}${SUFFIX}`);

/** Takes a place for session NAME of the project whose records are in SESSIONS. Called under the machine's lanes' lock. */
export function takePlace(env: NodeJS.ProcessEnv, sessions: string, name: string) {
  const folder = folderOf(env);
  if (!folder) return;
  const file = fileOf(folder, sessions);
  const { pid } = process;
  const place: Place = {
    dir: sessions,
    name,
    pid,
    started: processOf(pid)?.startedMs ?? Date.now() - process.uptime() * 1000,
    at: Date.now(),
  };
  writeFileSync(`${file}.${pid}.tmp`, JSON.stringify(place));
  renameSync(`${file}.${pid}.tmp`, file);
}

/**
 * Gives back the place of the project whose records are in SESSIONS; none is no fault. Never throws, so a start's own
 * failure is the one that is seen: a place left is given back by the next tick, or goes by its age.
 */
export function givePlace(env: NodeJS.ProcessEnv, sessions: string) {
  try {
    const folder = folderOf(env);
    if (folder) rmSync(fileOf(folder, sessions), { force: true });
  } catch (e) {
    console.error(`lanes: the place of ${sessions} wasn't given back: ${(e as Error).message}`);
  }
}

/** Whether PLACE is held at NOW: its dispatcher runs (one that can't be read does), and its session isn't counted by its own record. */
function held({ dir, name, pid, started, at }: Place, now: number): boolean {
  if (now - at >= PLACE_MOST_MS) return false;
  const p = processProbe(pid, now);
  if (p.state === "gone") return false;
  if (p.state === "running" && Math.abs(p.proc.startedMs - started) > SAME_START_MS) return false;
  const record = readRecord(dir, name);
  return !(record && (launchOut(record, now) || recordLive(record, { now })));
}

/** How many starts of the machine's other projects, SESSIONS being this one's records, hold a place at NOW. Throws when it can't be told. */
export function placesOut(env: NodeJS.ProcessEnv, sessions: string, now: number): number {
  const folder = folderOf(env);
  if (!folder) return 0;
  const own = fileOf(folder, sessions);
  const files = readdirSync(folder)
    .filter((f: string) => f.startsWith(PREFIX) && f.endsWith(SUFFIX))
    .map((f: string) => join(folder, f))
    .filter((f: string) => f !== own);
  return files.filter((file: string) => {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (e) {
      // Given back since the folder was read.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw e;
    }
    return held(JSON.parse(text) as Place, now);
  }).length;
}
