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
import { launchOut, readRecord, recordLive, runningLanes } from "../sessions/door.ts";
import { processOf, processProbe } from "../shared/processes.ts";
import { withLock } from "../shared/lock.ts";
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
const fileOf = (folder: string, sessions: string, prefix = PREFIX) =>
  join(folder, `${prefix}${createHash("sha256").update(sessions).digest("hex").slice(0, 16)}${SUFFIX}`);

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

/**
 * Whether PLACE is held: its dispatcher runs (one that can't be read does), and its session isn't counted by its own
 * record. By the clock as it is asked: a process's start is reckoned from it, and an older one makes it another's.
 */
function held({ dir, name, pid, started, at }: Place): boolean {
  if (Date.now() - at >= PLACE_MOST_MS) return false;
  const p = processProbe(pid);
  if (p.state === "gone") return false;
  if (p.state === "running" && Math.abs(p.proc.startedMs - started) > SAME_START_MS) return false;
  const record = readRecord(dir, name);
  return !(record && (launchOut(record, Date.now()) || recordLive(record)));
}

/** What the machine's other projects, SESSIONS being this one's records, wrote under PREFIX. Throws when one can't be read. */
function othersFiles<T>(env: NodeJS.ProcessEnv, sessions: string, prefix: string): T[] {
  const folder = folderOf(env);
  if (!folder) return [];
  const own = fileOf(folder, sessions, prefix);
  const files = readdirSync(folder)
    .filter((f: string) => f.startsWith(prefix) && f.endsWith(SUFFIX))
    .map((f: string) => join(folder, f))
    .filter((f: string) => f !== own);
  return files.flatMap((file: string) => {
    try {
      return [JSON.parse(readFileSync(file, "utf8")) as T];
    } catch (e) {
      // Taken away since the folder was read.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  });
}

/**
 * How many starts of the machine's other projects, SESSIONS being this one's records, hold a place. Throws when it
 * can't be told.
 */
const placesOut = (env: NodeJS.ProcessEnv, sessions: string): number =>
  othersFiles<Place>(env, sessions, PREFIX).filter(held).length;

/**
 * The lanes taken on MACHINE as session NAME of the project whose records are in SESSIONS asks for one: those the
 * records show, by COUNT, and the starts that have none yet. The starts first: each writes its record and then gives
 * its place back, so the other way round one could be seen in neither.
 */
export function lanesTaken(
  env: NodeJS.ProcessEnv,
  machine: Parameters<typeof runningLanes>[0],
  { sessions, name }: { sessions: string; name: string },
  count = runningLanes,
): number {
  const places = placesOut(env, sessions);
  return places + count(machine, { but: { dir: sessions, name } });
}

const BEHIND = ".lane-behind.";
/** A mark older than this holds nothing: its dispatcher writes it anew each tick, a worktree's setup and a removal in it. */
const BEHIND_MOST_MS = PLACE_MOST_MS + 30 * 60_000;

/**
 * Tells this machine's other projects that ACCOUNTS have a lane of this one's (SESSIONS: its records) that its claim
 * doesn't show yet, so the hub counts one too few there (RISA-6261); none takes the mark away.
 */
export function markBehind(env: NodeJS.ProcessEnv, sessions: string, accounts: string[]) {
  const folder = folderOf(env);
  if (!folder) return;
  const file = fileOf(folder, sessions, BEHIND);
  if (!accounts.length) return rmSync(file, { force: true });
  writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify({ accounts, at: Date.now() }));
  renameSync(`${file}.${process.pid}.tmp`, file);
}

/** The accounts this project itself has marked so, SESSIONS being its records; none with no mark. */
export function behindHere(env: NodeJS.ProcessEnv, sessions: string): string[] {
  const folder = folderOf(env);
  if (!folder) return [];
  try {
    return (JSON.parse(readFileSync(fileOf(folder, sessions, BEHIND), "utf8")) as { accounts: string[] })
      .accounts;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** The accounts this machine's projects but the one with its records in SESSIONS marked so. Throws when it can't be told. */
export function behindBeside(env: NodeJS.ProcessEnv, sessions: string): string[] {
  const marks = othersFiles<{ accounts: string[]; at: number }>(env, sessions, BEHIND);
  return marks.filter(({ at }) => Date.now() - at < BEHIND_MOST_MS).flatMap(({ accounts }) => accounts);
}

/**
 * ACT under the lock this machine's projects share for their accounts' lanes: a lane's move to another account, its
 * claim with it, and a claim's own write are one at a time, so neither counts without the other (RISA-6165).
 */
export function underAccounts<T>(env: NodeJS.ProcessEnv, act: () => T): T {
  const folder = folderOf(env);
  return folder ? withLock(join(folder, ".lane-account.lock"), act, { what: "the accounts' lanes" }) : act();
}
