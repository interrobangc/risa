// start-claim.ts: the claim on a session's start, `<name>.pending` beside its record (RISA-1961), and
// what holds a name so that a start of it must start nothing.
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createWhole } from "../shared/create-whole.ts";
import { processOf, processProbe } from "../shared/processes.ts";
import type { Proc, ProcessState } from "../shared/processes.ts";
import { isSessionName } from "../shared/session-name.ts";
import { isLive, recordLive, rotatingNow } from "./liveness.ts";
import { liveDirRefusal, readRecord, sessionIdOf } from "./record.ts";

/**
 * The start claim (RISA-1961): `<name>.pending` beside the record, {pid, started}, written by
 * session.sh's wrapper as it begins and dropped once its claude's record is written (just
 * before the exec). Between the two the wrapper may stall for minutes (2026-12-03: ~8), and
 * the record alone shows no session: the claim is what tells the opener, its tab retry and the
 * keep-alive that one is starting, and a second wrapper for the name exits on it.
 */
const pendingFileOf = (dir: string, name: string) => {
  if (!isSessionName(name)) throw new Error(`not a session name: ${name}`);
  return join(dir, `${name}.pending`);
};

/** dir: the folder the session opens in, or the one held for its removal (removal-hold.ts). */
export type Claim = { pid: number; started: string; dir?: string };

/** The claim file F in one read: whether it is there, and the claim it holds, null for none that can be read; unread: why the file itself can't be. */
export function claimFile(f: string): { there: boolean; claim: Claim | null; unread?: string } {
  try {
    const c = JSON.parse(readFileSync(f, "utf8"));
    return { there: true, claim: Number.isInteger(c?.pid) && typeof c?.started === "string" ? c : null };
  } catch (e) {
    const err = e as NodeJS.ErrnoException | undefined;
    if (err?.code === "ENOENT") return { there: false, claim: null };
    console.error(`sessions: reading the claim ${f} failed: ${err?.message}`);
    return { there: true, claim: null, ...(err?.code && { unread: err.message }) };
  }
}

/** NAME's claim as written, or null. */
export const readPending = (dir: string, name: string): Claim | null =>
  claimFile(pendingFileOf(dir, name)).claim;

/** The sessions with a claim among FILES, a records' folder's. */
const claimNames = (files: string[]): string[] =>
  files
    .filter((f) => f.endsWith(".pending"))
    .map((f) => f.slice(0, -".pending".length))
    .filter((name) => isSessionName(name));

/** Each claim in DIR by its session's name, null for one that can't be read; a session with none isn't there. No folder: none. */
export function readPendings(dir: string): Map<string, Claim | null> {
  if (!existsSync(dir)) return new Map();
  return new Map(claimNames(readdirSync(dir)).map((n) => [n, readPending(dir, n)]));
}

/** The pid of a live wrapper still starting NAME (its claim's pid, started when the claim says), or null. */
export function pendingPid(
  dir: string,
  name: string,
  procOf: (pid: number, now: number) => Proc | null = processOf,
  now = Date.now(),
): number | null {
  const c = readPending(dir, name);
  return c && isLive({ pid: c.pid, started: c.started }, procOf(c.pid, now), now) ? c.pid : null;
}

/**
 * What holds NAME now, in words, so that a start of it must start nothing (RISA-3511), or null:
 * a rotation under way (rotatingNow; not asked for the ROTATION's own start), a live session
 * (one that can't be read counts as live), or a wrapper other than PID still starting one.
 */
export function startHolder(
  dir: string,
  name: string,
  { rotation = false, pid }: { rotation?: boolean; pid?: number } = {},
): string | null {
  const record = readRecord(dir, name);
  if (!rotation && rotatingNow(dir, name, record))
    return `${name} is being rotated (${record?.rotatingAt ? `since ${record.rotatingAt}, ` : ""}session ${sessionIdOf(record)}): its fresh session takes over`;
  if (recordLive(record))
    return `${name} is already live (session ${sessionIdOf(record)}, pid ${record?.pid}, started ${record?.started})`;
  const starting = pendingPid(dir, name);
  return starting !== null && starting !== pid ? `${name} is already starting (pid ${starting})` : null;
}

/**
 * Claims NAME's start for wrapper PID: {ok: true}, or {held: pid} when another live wrapper
 * holds the claim, or when NAME's record is live with a session started since PID began (both
 * wrappers stalled before the claim, and the other got through first). A dead claim is taken over.
 * ALONE (RISA-3511) also refuses while NAME has any other holder (startHolder, its words as
 * `why`), whenever it started: `rotation` is the rotation's own start, `start` any other.
 * BEGUN (RISA-1973) is PID's begin in ms as the wrapper read it itself (session.sh's start_t0),
 * used in place of ps's second-precision start when given.
 * ENDING is the session a close holds the name to end (rotate.sh): it is no start that got through first,
 * however lately it began.
 * STATEOF tells a holder that is gone from one ps couldn't read: only the first's claim is taken over.
 * AT is the folder the session opens in, for a removal of that folder to find the start by.
 */
export function claimPending(
  dir: string,
  name: string,
  pid: number,
  procOf: (pid: number, now: number) => Proc | null = processOf,
  now = Date.now(),
  alone: "start" | "rotation" | undefined = undefined,
  begun: number | undefined = undefined,
  ending: number | undefined = undefined,
  stateOf: (pid: number, now: number) => ProcessState = processProbe,
  at: string | undefined = undefined,
): { ok: true } | { held: number; why?: string } {
  const refusal = liveDirRefusal(dir);
  if (refusal) throw new Error(refusal);
  mkdirSync(dir, { recursive: true });
  const own = begun === undefined ? procOf(pid, now) : null;
  const startedMs = begun ?? (own ? own.startedMs : now);
  const got = takeClaim(pendingFileOf(dir, name), { pid, startedMs, dir: at }, { procOf, stateOf }, now);
  if ("held" in got) return got;
  const why = alone ? startHolder(dir, name, { rotation: alone === "rotation", pid }) : null;
  if (why) {
    releasePending(dir, name, pid);
    return { held: readRecord(dir, name)?.pid ?? 0, why };
  }
  // Checked with the claim held: a wrapper that ran ahead writes its record before it drops its
  // claim, so once this one holds the claim, a session that started meanwhile is on record.
  const r = readRecord(dir, name);
  // With BEGUN, startedMs is PID's begin to the ms, and session.sh writes the record's `started`
  // to the ms (RISA-1973): a record later than it began after PID, even under a second apart.
  // Without it (a start by hand, other callers), ps gives PID's start to the second, rounded late
  // (startedMs is never before it), and a record's `started` may be cut to the second (never
  // after it): a record later than startedMs surely began after PID, and a session already
  // running when PID began never reads so, but two begun under about 2 s apart can both pass.
  if (
    r?.pid &&
    r.pid !== pid &&
    r.pid !== ending &&
    isLive(r, procOf(r.pid, now), now) &&
    Date.parse(r.started ?? "") > startedMs
  ) {
    releasePending(dir, name, pid);
    return { held: r.pid };
  }
  return got;
}

/**
 * Drops GUARD when it still holds TEXT (the claim judged dead; a fresh guard names another, live
 * wrapper): moved aside first (atomic), so of two wrappers dropping one dead guard only one gets
 * it; a fresh guard taken aside by mistake (another wrapper dropped the dead one and took a new
 * one in between) is linked back.
 */
function dropStaleGuard(guard: string, text: string, pid: number): void {
  const aside = `${guard}.${pid}.stale`;
  try {
    renameSync(guard, aside);
  } catch {
    // fallback: gone: another wrapper dropped it
    return;
  }
  try {
    if (readFileSync(aside, "utf8") !== text) linkSync(aside, guard);
  } catch {
    // fallback: a newer guard is in place already
  } finally {
    unlinkSync(aside);
  }
}

/** Whether C's process runs, or can't be told: a read that failed says nothing of it, so it is asked about once more (RISA-5723). */
export function claimRuns(
  c: Claim,
  now = Date.now(),
  procOf: (pid: number, now: number) => Proc | null = processOf,
  stateOf: (pid: number, now: number) => ProcessState = processProbe,
): boolean {
  if (isLive(c, procOf(c.pid, now), now)) return true;
  const p = stateOf(c.pid, now);
  return p.state === "unknown" || (p.state === "running" && isLive(c, p.proc, now));
}

/**
 * Takes the claim file F for PID: {ok: true}, or {held: pid} for another live process's.
 * FROM: the live process that hands its own claim over to PID; with none of its there, held: 0.
 */
export function takeClaim(
  f: string,
  { pid, startedMs, dir }: { pid: number; startedMs: number; dir?: string },
  {
    procOf = processOf,
    stateOf = processProbe,
  }: {
    procOf?: (pid: number, now: number) => Proc | null;
    stateOf?: (pid: number, now: number) => ProcessState;
  } = {},
  now = Date.now(),
  from: number | null = null,
): { ok: true } | { held: number } {
  const body = `${JSON.stringify({ pid, started: new Date(startedMs).toISOString(), dir })}\n`;
  // A dead claim is replaced only under a guard (`<name>.pending.takeover`, made atomically):
  // of two wrappers that both found it dead, the guard's holder re-reads and replaces it, and
  // the other waits and reads the new claim, so neither deletes a claim the other just wrote.
  const guard = `${f}.takeover`;
  const mayRun = (c: Claim) => claimRuns(c, now, procOf, stateOf);
  const holderOf = (c: Claim | null) => (c && mayRun(c) ? c.pid : null);
  const holderNow = () => holderOf(claimFile(f).claim);
  for (let tries = 0; tries < 100; tries++) {
    if (from !== null && ![from, pid].includes(holderNow() ?? 0)) return { held: holderNow() ?? 0 };
    try {
      createWhole(f, body);
      return { ok: true };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const other = holderNow();
    if (other === pid) return { ok: true };
    if (other !== null && other !== from) return { held: other };
    let guarded = false;
    try {
      createWhole(guard, body);
      guarded = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if (guarded) {
      try {
        const { there, claim } = claimFile(f);
        // Let go since: another may make the file at any moment, so only the exclusive create above takes it.
        if (!there) continue;
        const again = holderOf(claim);
        if (again !== null && again !== pid && again !== from) return { held: again };
        const tmp = `${f}.${pid}.tmp`;
        writeFileSync(tmp, body);
        renameSync(tmp, f);
        return { ok: true };
      } finally {
        unlinkSync(guard);
      }
    }
    // Another wrapper holds the guard: wait for its claim. A guard whose holder is gone is dropped.
    let holder: Claim | null = null;
    let text = "";
    try {
      text = readFileSync(guard, "utf8");
      holder = JSON.parse(text);
    } catch {
      // fallback: gone, or not yet written
    }
    if (holder && !mayRun(holder)) dropStaleGuard(guard, text, pid);
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  const other = holderNow();
  if (other !== null && other !== pid) return { held: other };
  throw new Error(`couldn't take the claim ${f}: ${guard} stays held`);
}

/** Drops NAME's claim while PID holds it; true when it did. */
export function releasePending(dir: string, name: string, pid: number): boolean {
  if (readPending(dir, name)?.pid !== pid) return false;
  try {
    unlinkSync(pendingFileOf(dir, name));
    return true;
  } catch (e) {
    const err = e as NodeJS.ErrnoException | undefined;
    if (err?.code !== "ENOENT")
      console.error(`sessions: dropping ${name}'s start claim failed: ${err?.message}`);
    return false;
  }
}

/**
 * The names in DIR with a live start claim (pendingPid) and no record among RECORDED: a first
 * session.sh still on its way to claude (RISA-1961).
 */
export function startingNames(dir: string, recorded: Set<string>): string[] {
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch (e) {
    // fallback: no sessions folder yet, no start claims
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`warning: facts: listing the start claims failed: ${(e as Error).message}`);
    return [];
  }
  return claimNames(files).filter((name) => !recorded.has(name) && pendingPid(dir, name) !== null);
}
