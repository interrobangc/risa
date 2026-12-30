// removal-hold.ts: the hold of commands/rm.sh on the worktree it removes, `<worktree>.removing` beside the
// sessions' records (RISA-5882), so that no session opens in a folder that is going.
//
// It is of the folder, not of a session's name: an agent job, a chat or another role may open there too.
// Each side writes first and looks after, so of two at once one at least sees the other and gives way:
//   - a start claims its name with its folder (start-claim.ts), then asks removalOf;
//   - its launch, which outlives it, claims and asks the same for itself (whileLaunching);
//   - a rotation marks its record, then asks removalOf (rotate-into.sh);
//   - a removal takes its hold (holdFolder), then looks for both, and for sessions up there (lookIn).
// The hold is of rm's own process: a killed one holds nothing. What a program's service brings back under
// another pid asks nobody, so rm looks again just before the folder goes.
import { mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { findUnhosted } from "../providers/door.ts";
import { START_ROUNDING_MS, processOf, processTable } from "../shared/processes.ts";
import { isHosted, liveState, rotatingNow } from "./liveness.ts";
import {
  isThere,
  launchFolder,
  liveDirRefusal,
  processIdOf,
  readRecord,
  readRecordStrict,
  readRecords,
  writeRecord,
} from "./record.ts";
import type { SessionRecord } from "./record.ts";
import { claimFile, claimRuns, takeClaim } from "./start-claim.ts";

const HELD = ".removing";
const STARTING = ".pending";
/** The launch itself, in a process of its own: it goes on when the start it is of dies (RISA-5990). */
const LAUNCHING = ".launching";
/** Which launch a claim's file is of, after the session's name: its process and that one's start. */
const LAUNCH = /\.\d+-\d+$/;

/** DIR resolved; one that is gone by its parent. */
function resolved(dir: string): string {
  try {
    return realpathSync(dir);
  } catch (e) {
    if (!["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
    // Gone, or never there.
    const parent = dirname(dir);
    return parent === dir ? dir : join(resolved(parent), basename(dir));
  }
}
const within = (dir: string, folder: string) => dir === folder || dir.startsWith(folder + sep);

/** The claims in SESSIONS whose files end in END, by the name before it, and whether the process of each may run. ONLY: that session's alone, no other's file read. */
function allClaims(sessions: string, end: string, only?: string) {
  const nameOf = (f: string) => {
    const name = f.slice(0, -end.length);
    return end === LAUNCHING ? name.replace(LAUNCH, "") : name;
  };
  let files: string[];
  try {
    files = readdirSync(sessions).filter(
      (f: string) => f.endsWith(end) && (only === undefined || nameOf(f) === only),
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return []; // no records folder yet
  }
  return files.flatMap((f) => {
    const { claim, unread } = claimFile(join(sessions, f));
    // No word of what it holds is no word that it holds nothing.
    if (unread) throw new Error(`the claim ${f} can't be read (${unread})`);
    return claim ? [{ name: nameOf(f), file: join(sessions, f), claim, runs: claimRuns(claim) }] : [];
  });
}
/** Those whose process may run. */
const claimsIn = (sessions: string, end: string) => allClaims(sessions, end).filter(({ runs }) => runs);

/**
 * The session of one of NAMES that runs with no record of its process, its start cut off before that was written
 * (RISA-5990), in words, or null. Only of a program with no service: any other's is found by its folder.
 */
function unrecorded(sessions: string, folder: string, names: string[], own?: number): string | null {
  if (!names.length) return null;
  const table = processTable();
  for (const name of names) {
    const found = findUnhosted({ name, cwd: folder, files: launchFolder(sessions), homes: [], table });
    if (found.state === "unknown") return `${name} may run with no record (${found.cause})`;
    if (found.state !== "live" || found.pid === own) continue;
    // The very process: a former session's pid may be this one's by now.
    const record = readRecord(sessions, name);
    const apart = msOf(record?.started) - msOf(String(found.fields.started ?? ""));
    if (found.pid !== record?.pid || Math.abs(apart) > START_ROUNDING_MS)
      return `${name} runs with no record of it, its start cut off (pid ${found.pid})`;
  }
  return null;
}

/** The removal under way of the worktree DIR is in, in words, or null. */
export function removalOf(sessions: string, dir: string): string | null {
  const at = resolved(dir);
  const hit = claimsIn(sessions, HELD).find(({ claim }) => claim.dir && within(at, claim.dir));
  return hit ? `the worktree ${hit.name} is being removed (pid ${hit.claim.pid})` : null;
}

/** Holds the worktree FOLDER for the removal PID runs: its hold's file, for PID to drop, or why it can't. FROM: the removal that hands its hold over, and must hold it. */
export function holdFolder(
  sessions: string,
  folder: string,
  pid: number,
  from?: number,
): { file: string } | { why: string } {
  const refusal = liveDirRefusal(sessions);
  if (refusal) throw new Error(refusal);
  const name = basename(folder);
  const own = processOf(pid, Date.now());
  // A hold is good while its holder's start is known: one written without it would be taken for a dead one's.
  if (!own) return { why: `${name} can't be held: when process ${pid} began can't be read` };
  mkdirSync(sessions, { recursive: true });
  const file = join(sessions, `${name}${HELD}`);
  const got = takeClaim(
    file,
    { pid, startedMs: own.startedMs, dir: resolved(folder) },
    {},
    Date.now(),
    from ?? null,
  );
  if ("ok" in got) return { file };
  return {
    why: got.held
      ? `${name} is being removed already (pid ${got.held})`
      : `${name} is no longer held by the removal that asked (pid ${from})`,
  };
}

/**
 * removalOf for NAME's start in DIR, whose claim is held; ROTATES: the name of the session the caller's rotation has
 * ended (RISA_ROTATES, rotate-into.sh), whose fresh one this is. A rotation marks its record, finds no removal, and only
 * then ends its session: a removal that holds the worktree since then finds the mark, or this claim, and gives way,
 * however long it takes. So its fresh session goes on past that hold, and is never lost to it (RISA-5882).
 */
export const removalBars = (sessions: string, name: string, dir: string, rotates?: string): string | null =>
  rotates === name && rotatingNow(sessions, name, readRecord(sessions, name))
    ? null
    : removalOf(sessions, dir);

/**
 * RUN, the launch of NAME in DIR by this process, claimed while it runs: its start's own claim goes with the start,
 * which may die while this goes on (RISA-5990). Refused where a removal holds DIR: that finds the claim, or this the
 * hold. The claim's file outlives this process, as the one word there is of the session's name until its record is
 * written (launchRecorded), which may fail: a removal looks for a session by it. So each launch has a file of its
 * own, and none ever writes over another's (RISA-6028): a refused one, which started nothing, takes back its own.
 */
export function whileLaunching<T>(sessions: string, name: string, dir: string, run: () => T): T {
  mkdirSync(sessions, { recursive: true });
  const startedMs = Math.round(Date.now() - process.uptime() * 1000);
  const file = join(sessions, `${name}.${process.pid}-${startedMs}${LAUNCHING}`);
  takeClaim(file, { pid: process.pid, startedMs, dir });
  // Each writes first and looks after, so of two launches at once neither misses the other.
  const others = allClaims(sessions, LAUNCHING, name).filter((c) => c.file !== file);
  const other = others.find(({ runs, claim }) => runs && claim.pid !== process.pid);
  const why = other
    ? `${name} is already being launched (pid ${other.claim.pid})`
    : removalBars(sessions, name, dir, process.env.RISA_ROTATES);
  if (why) {
    rmSync(file, { force: true });
    throw new Error(why);
  }
  // This one's claim says all that a dead launch's of the same folder did: so failed ones don't pile up.
  for (const { file: former, claim } of others) if (isOf(claim, dir)) rmSync(former, { force: true });
  return run();
}

/** Whether CLAIM names the folder DIR; one that names none is of no known folder. */
const isOf = (claim: { dir?: string }, dir: string) => !!claim.dir && resolved(claim.dir) === resolved(dir);

/**
 * NAME's record is written, its folder DIR as that write gave it: its launch's claim goes, and each of the name whose
 * folder has gone. A former one's in another folder stays, as the record says nothing of a session there; and all
 * stay where the record names no folder.
 */
export function launchRecorded(sessions: string, name: string, dir: unknown): void {
  if (typeof dir !== "string" || !dir) return;
  for (const { file, claim } of allClaims(sessions, LAUNCHING, name))
    if (isOf(claim, dir) || (claim.dir && !isThere(claim.dir))) rmSync(file, { force: true });
}

/**
 * A session as its caller judged it: its very process (record.ts processIdOf), the pid it runs under, which its
 * program's service may have moved, and when it was last opened (openedMs): a live one given a new prompt keeps
 * its process, and is another's to judge anew.
 */
export type Judged = { process: string; pid: number; opened: number };

/** When RECORD's session was last opened, ms; 0: its record doesn't say. */
export const openedMs = (record: SessionRecord) => msOf(record.opened);

export type Look = {
  folder: string;
  /** Sessions that are the worktree's by name, whatever folder their record gives. */
  names?: string[];
  /** The removal's pid: a session that opened since it began bars it. */
  began: number;
  /** The look right after the hold, before it is known who asked: one that has just started is the next look's to judge, but where the caller JUDGED. */
  first?: boolean;
  /** The pid of the session that asked for the removal itself. */
  own?: number;
  /** The process that closes one of NAMES, and holds its start while the removal runs (rotate.sh). */
  closer?: number;
  /** The sessions its caller found idle: any other live one bars it. Left out: one up since before is no bar. */
  judged?: Map<string, Judged | null> | null;
  /** Whether one that can't be told live or dead bars it: a finish's, which has nobody to ask. */
  sure?: boolean;
  /** The processes an earlier look found up (its `up`): any other live one bars it. */
  known?: string[];
};

/**
 * What stands in FOLDER, held for its removal: why it is kept, or the sessions up there, each `<name>:<process>:<pid>`,
 * and whether any record is of it, so that a later look may find what this one didn't.
 */
export function lookIn(
  sessions: string,
  { folder, names = [], began: pid, first, own, closer, judged, sure, known }: Look,
): { why: string } | { up: string[]; recorded: boolean } {
  const at = resolved(folder);
  const mine = (name: string, dir: unknown) =>
    names.includes(name) || (typeof dir === "string" && !!dir && within(resolved(dir), at));
  const ours = (end: string) => allClaims(sessions, end).filter(({ name, claim }) => mine(name, claim.dir));
  const claims = ours(STARTING);
  const launches = ours(LAUNCHING);
  const starts = claims.filter(({ runs }) => runs);
  const starting = starts.find(({ claim }) => claim.pid !== closer) ?? launches.find(({ runs }) => runs);
  if (starting) return { why: `${starting.name} is starting (pid ${starting.claim.pid})` };
  // Read after the claims: a start drops its claim only once its record is written.
  const closing = starts.map(({ name }) => name);
  if (closer && !closing.length) return { why: `its close (pid ${closer}) no longer holds its session` };
  const began = processOf(pid, Date.now())?.startedMs;
  if (began === undefined) return { why: `when process ${pid} began can't be read` };
  if (judged || sure)
    for (const name of names)
      try {
        readRecordStrict(sessions, name);
      } catch (e) {
        return { why: `${name}'s record can't be read (${e instanceof Error ? e.message : String(e)})` };
      }
  const records = readRecords(sessions).filter(({ name, record }) => mine(name, record?.dir));
  // All asked first: a program's service may take seconds to answer below, and a rotation gives up meanwhile.
  const rotating = records.find(({ name, record }) => rotatingNow(sessions, name, record));
  if (rotating) return { why: `${rotating.name} is being rotated` };
  // By a claim its dead start left, too: that may be all there is of it.
  const called = new Set([
    ...names,
    ...[...claims, ...launches].map((c) => c.name),
    ...records.map((r) => r.name),
  ]);
  const lost = unrecorded(sessions, at, [...called], own);
  if (lost) return { why: lost };
  const since = began - START_ROUNDING_MS;
  const up: string[] = [];
  for (const { name, record } of records) {
    const was = judged?.get(name);
    const same = !!was && was.process === processIdOf(record) && was.opened === openedMs(record);
    const spared = (first && !judged) || same || closing.includes(name);
    // Its record just written, it may not be in its service's list yet: that is no death.
    if (!spared && !record.ended && record.pid !== own && openedMs(record) > since)
      return { why: `${name} has just started (pid ${record.pid})` };
    const now = liveState(endedSince(record, since) ? { ...record, ended: undefined } : record);
    if (now.state === "dead") continue;
    if (now.state === "unknown") {
      if (sure) return { why: `whether ${name} is live can't be told (${now.cause})` };
      continue;
    }
    const is = `${name}:${processIdOf(record)}:${now.pid}`;
    const expected = known ? known.includes(is) : !judged || (same && now.pid === was.pid);
    if (!expected) return { why: `${name} has another session since (pid ${now.pid})` };
    if (!spared && now.pid !== own && msOf(record.started) > since)
      return { why: `${name} has just started (pid ${now.pid})` };
    up.push(is);
  }
  return { up, recorded: records.length > 0 };
}

const msOf = (time: string | undefined) => Date.parse(time ?? "") || 0;

/** Whether RECORD's session, one its program's service runs, was ended since SINCE, by anyone: a service that didn't list it then was asked for no stop, and may bring it back. */
const endedSince = (record: SessionRecord, since: number) => isHosted(record) && msOf(record.ended) > since;

/**
 * Records in SESSIONS the ends of the judged ENDED, each `<name>:<process>`, once their removal's last look found none
 * back; the name of one that is another process's by now, or null. Not before: a program's service may have dropped one for a moment only, and a session that goes on under an ended
 * record is stood down as another's leftover (stand-down.ts).
 */
export function recordEnds(sessions: string, ended: string[]): string | null {
  for (const one of ended) {
    const [name = "", process] = one.split(":");
    const theirs = (r: SessionRecord | null) => !r || processIdOf(r) === process;
    const open = (r: SessionRecord | null) => !!r && !r.ended && theirs(r);
    try {
      if (open(readRecord(sessions, name)))
        writeRecord(sessions, name, { ended: new Date().toISOString() }, { when: open });
      if (!theirs(readRecord(sessions, name))) return name;
    } catch (e) {
      // It has ended all the same: the removal goes on.
      console.error(`warning: couldn't record ${name}'s end: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return null;
}
