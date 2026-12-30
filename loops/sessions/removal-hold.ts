// removal-hold.ts: the hold of commands/rm.sh on the worktree it removes, `<worktree>.removing` beside the
// sessions' records (RISA-5882), so that no session opens in a folder that is going.
//
// It is of the folder, not of a session's name: an agent job, a chat or another role may open there too.
// Each side writes first and looks after, so of two at once one at least sees the other and gives way:
//   - a start claims its name with its folder (start-claim.ts), then asks removalOf;
//   - a rotation marks its record, then asks removalOf (rotate-into.sh);
//   - a removal takes its hold (holdFolder), then looks for both, and for sessions up there (lookIn).
// The hold is of rm's own process: a killed one holds nothing. What a program's service brings back under
// another pid asks nobody, so rm looks again just before the folder goes.
import { mkdirSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { processOf } from "../shared/processes.ts";
import { isHosted, liveState, rotatingNow } from "./liveness.ts";
import { liveDirRefusal, processIdOf, readRecordStrict, readRecords } from "./record.ts";
import type { SessionRecord } from "./record.ts";
import { claimFile, claimRuns, takeClaim } from "./start-claim.ts";

const HELD = ".removing";
const STARTING = ".pending";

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

/** The claims in SESSIONS whose files end in END and whose process may run, by the name before it. */
function claimsIn(sessions: string, end: string) {
  let files: string[];
  try {
    files = readdirSync(sessions).filter((f: string) => f.endsWith(end));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return []; // no records folder yet
  }
  return files.flatMap((f) => {
    const { claim } = claimFile(join(sessions, f));
    return claim && claimRuns(claim) ? [{ name: f.slice(0, -end.length), claim }] : [];
  });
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

/** How far before a process began, as ps tells it, a session may have begun: ps gives the start to the second, rounded late. */
const START_ROUNDING_MS = 2_000;

/** A session as its caller judged it: its very process (record.ts processIdOf), and the pid it runs under, which its program's service may have moved. */
export type Judged = { process: string; pid: number };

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
  const starts = claimsIn(sessions, STARTING).filter(({ name, claim }) => mine(name, claim.dir));
  const starting = starts.find(({ claim }) => claim.pid !== closer);
  if (starting) return { why: `${starting.name} is starting (pid ${starting.claim.pid})` };
  // Read after the claims: a start drops its claim only once its record is written.
  const closing = starts.map(({ name }) => name);
  if (closer && !closing.length) return { why: `its close (pid ${closer}) no longer holds its session` };
  const began = processOf(pid, Date.now())?.startedMs;
  if (began === undefined) return { why: `when process ${pid} began can't be read` };
  if (judged)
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
  const since = began - START_ROUNDING_MS;
  const up: string[] = [];
  for (const { name, record } of records) {
    const was = judged?.get(name);
    const spared = (first && !judged) || was?.process === processIdOf(record) || closing.includes(name);
    // Its record just written, it may not be in its service's list yet: that is no death.
    if (!spared && !record.ended && record.pid !== own && msOf(record.opened) > since)
      return { why: `${name} has just started (pid ${record.pid})` };
    const now = liveState(endedSince(record, since) ? { ...record, ended: undefined } : record);
    if (now.state === "dead") continue;
    if (now.state === "unknown") {
      if (sure) return { why: `whether ${name} is live can't be told (${now.cause})` };
      continue;
    }
    const is = `${name}:${processIdOf(record)}:${now.pid}`;
    const expected = known
      ? known.includes(is)
      : !judged || (!!was && is === `${name}:${was.process}:${was.pid}`);
    if (!expected) return { why: `${name} has another session since (pid ${now.pid})` };
    if (!spared && now.pid !== own && msOf(record.started) > since)
      return { why: `${name} has just started (pid ${now.pid})` };
    up.push(is);
  }
  return { up, recorded: records.length > 0 };
}

const msOf = (time: string | undefined) => Date.parse(time ?? "") || 0;

/** Whether RECORD's session, one its program's service runs, was ended since SINCE: a service that didn't list it then was asked for no stop, and may bring it back. */
const endedSince = (record: SessionRecord, since: number) => isHosted(record) && msOf(record.ended) > since;
