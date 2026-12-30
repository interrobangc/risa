// start-claim.ts: the claim on a session's start, `<name>.pending` beside its record (RISA-1961), and
// what holds a name so that a start of it must start nothing.
import {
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
import { isLive, liveState, recordLive, rotatingNow } from "./liveness.ts";
import { liveDirRefusal, processIdOf, readRecord, readRecordStrict, sessionIdOf } from "./record.ts";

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

type Claim = { pid: number; started: string };

/** NAME's claim file in one read: whether it is there, and the claim it holds, null for none that can be read. */
function claimFile(dir: string, name: string): { there: boolean; claim: Claim | null } {
  try {
    const c = JSON.parse(readFileSync(pendingFileOf(dir, name), "utf8"));
    return { there: true, claim: Number.isInteger(c?.pid) && typeof c?.started === "string" ? c : null };
  } catch (e) {
    const err = e as NodeJS.ErrnoException | undefined;
    if (err?.code === "ENOENT") return { there: false, claim: null };
    console.error(`sessions: reading ${name}'s start claim failed: ${err?.message}`);
    return { there: true, claim: null };
  }
}

/** NAME's claim as written, or null. */
export const readPending = (dir: string, name: string): Claim | null => claimFile(dir, name).claim;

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
): { ok: true } | { held: number; why?: string } {
  const refusal = liveDirRefusal(dir);
  if (refusal) throw new Error(refusal);
  mkdirSync(dir, { recursive: true });
  const own = begun === undefined ? procOf(pid, now) : null;
  const startedMs = begun ?? (own ? own.startedMs : now);
  const got = takeClaim(dir, name, pid, startedMs, { procOf, stateOf }, now);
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

/**
 * Takes NAME's claim file for PID (claimPending's): {ok: true}, or {held: pid} for another live
 * wrapper's. FROM: the live process that hands its own claim over to PID, or null.
 */
function takeClaim(
  dir: string,
  name: string,
  pid: number,
  startedMs: number,
  {
    procOf,
    stateOf,
  }: {
    procOf: (pid: number, now: number) => Proc | null;
    stateOf: (pid: number, now: number) => ProcessState;
  },
  now: number,
  from: number | null = null,
): { ok: true } | { held: number } {
  const f = pendingFileOf(dir, name);
  const body = `${JSON.stringify({ pid, started: new Date(startedMs).toISOString() })}\n`;
  // A dead claim is replaced only under a guard (`<name>.pending.takeover`, made atomically):
  // of two wrappers that both found it dead, the guard's holder re-reads and replaces it, and
  // the other waits and reads the new claim, so neither deletes a claim the other just wrote.
  const guard = `${f}.takeover`;
  // One that procOf doesn't find is asked about once more: a read that failed says nothing of it (RISA-5723).
  const mayRun = (c: Claim) => {
    if (isLive(c, procOf(c.pid, now), now)) return true;
    const p = stateOf(c.pid, now);
    return p.state === "unknown" || (p.state === "running" && isLive(c, p.proc, now));
  };
  const holderOf = (c: Claim | null) => (c && mayRun(c) ? c.pid : null);
  const holderNow = () => holderOf(readPending(dir, name));
  for (let tries = 0; tries < 100; tries++) {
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
        const { there, claim } = claimFile(dir, name);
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
  throw new Error(`couldn't take ${name}'s start claim: ${guard} stays held`);
}

/** How far before a process began, as ps tells it, a session may have begun: ps gives the start to the second, rounded late, and a record's may be cut to the second. */
const START_ROUNDING_MS = 2_000;

/** A session as its caller judged it: its very process (record.ts processIdOf), and the pid it runs under, which its program's service may have moved. */
export type Judged = { process: string; pid: number };

/** Why NAME's session isn't the one JUDGED (null: none was live), or whether it is up. */
function stillJudged(dir: string, name: string, judged: Judged | null): { why: string } | { live: boolean } {
  let record: ReturnType<typeof readRecordStrict>;
  try {
    record = readRecordStrict(dir, name);
  } catch (e) {
    return { why: `${name}'s record can't be read (${e instanceof Error ? e.message : String(e)})` };
  }
  if (rotatingNow(dir, name, record)) return { why: `${name} is being rotated` };
  const now = liveState(record);
  if (now.state === "dead") return { live: false };
  if (now.state === "unknown") return { why: `whether ${name} is live can't be told (${now.cause})` };
  return record && judged && processIdOf(record) === judged.process && now.pid === judged.pid
    ? { live: true }
    : { why: `${name} has another session since (pid ${now.pid})` };
}

/**
 * NAME's start held by PID, the process that removes its worktree, so that no session opens there till PID lets go
 * (letGoStart) or ends (RISA-5882): whether the session JUDGED is up, or why it isn't held.
 *
 * - A session on its way up refuses it, and one that came up since PID began, or as it did.
 * - JUDGED: NAME's session as the caller found it, null for none. Any other live one refuses then, however long it
 *   has been up, and so does a rotation, whose fresh session is to come. Left out: one that is up is no bar.
 * - OWN: the pid of the session that asked for the removal itself, no bar however lately it began.
 * - FROM: PID's caller, which holds the start itself and hands it over; what may be up is its to judge.
 */
export function holdStart(
  dir: string,
  name: string,
  pid: number,
  { from, judged, own: self }: { from?: number; judged?: Judged | null; own?: number } = {},
): { why: string } | { live: boolean } {
  const now = Date.now();
  // A claim is good while its holder's start is known: one written without it would be taken for a dead one's.
  const own = processOf(pid, now);
  if (!own) return { why: `${name}'s start can't be held: when process ${pid} began can't be read` };
  const begun = own.startedMs - START_ROUNDING_MS;
  const got = from
    ? takeClaim(dir, name, pid, own.startedMs, { procOf: processOf, stateOf: processProbe }, now, from)
    : claimPending(dir, name, pid, processOf, now, undefined, begun, self ?? judged?.pid);
  if ("held" in got)
    return { why: `${name} is starting, has just started, or is being removed (pid ${got.held})` };
  if (judged === undefined) return { live: false };
  const is = stillJudged(dir, name, judged);
  if ("why" in is) letGoStart(dir, name, pid, from);
  return is;
}

/** Lets go of NAME's start, which PID held (holdStart): back to TO, who handed it over, while that runs. */
export function letGoStart(dir: string, name: string, pid: number, to?: number): void {
  const now = Date.now();
  const back = to ? processOf(to, now) : null;
  if (to && back && readPending(dir, name)?.pid === pid)
    takeClaim(dir, name, to, back.startedMs, { procOf: processOf, stateOf: processProbe }, now, pid);
  else releasePending(dir, name, pid);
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
  return files
    .filter((f) => f.endsWith(".pending"))
    .map((f) => f.slice(0, -".pending".length))
    .filter((name) => !recorded.has(name) && isSessionName(name) && pendingPid(dir, name) !== null);
}
