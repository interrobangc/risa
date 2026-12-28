// Whether the session a wait is for is still live, asked on each pass of `messages --wait` (messaging's
// waitForMessages) for as long as it waits.
import type { Who } from "../messaging/door.ts";
import { processProbe } from "../shared/processes.ts";
import { isHeadless, readRecordStrict, sessionsDirOf } from "./record.ts";
import type { LiveOpts } from "./liveness.ts";
import { liveState, steadyState } from "./liveness.ts";

/**
 * How long, in ms from its start, a named wait with no session record goes on for one to appear
 * (waitedSessionLive; RISA_WAIT_RECORD_SEC overrides, in seconds): a session's first wait may
 * begin before its record is written (RISA-3063, RISA-3321). Time, not passes: every mailbox
 * change runs a pass, so a busy mailbox spent a pass count in seconds (RISA-3073).
 */
export const RECORD_WAIT_MS = 300_000;

/**
 * How long a wait goes on for a session read as dead while the process it last read still runs
 * (RISA_WAIT_HUSK_SEC overrides, in seconds): the shared reader takes a headless session's
 * running pid with no row in Claude Code's daemon for a husk (RISA-3458), but the daemon's rows
 * flap: on 2026-12-17 at 18:35Z the coordinator's wait stopped as "ended" while the session ran,
 * read live again a minute later (RISA-4352). Five minutes: the outage the card rides out.
 */
export const HUSK_MS = 300_000;

/** waitedSessionLive's check: whether the session is live, and the session it fixed (`who()`). */
export type LiveCheck = (() => boolean) & { who: () => Who | null };

/**
 * The live test of the session a wait is for (RISA-2744): null without WHO (no session
 * name); else a check, run on each pass, that WHO's record in MAIN's records folder is still
 * the one it started as and live by the reading `risa status` uses (liveness.ts isLive: not
 * ended, its pid running since its start). The record is keyed on WHO's name: with no
 * `started`, the record's own as first read (at the wait's start, else the first pass whose
 * read succeeds), so a caller with no `started` still stops with its session (RISA-2788);
 * with no record at that read the wait goes on for one to appear (a session's first wait may
 * begin before its record is written: RISA-3063, RISA-3321), up to RECORD_WAIT_MS from its start
 * (by NOW; DEPS.recordMs; RISA_WAIT_RECORD_SEC in ENV), and adopts it unless its launchId is
 * another launch's than ENV's RISA_SESSION_ID (a later session of the name, RISA-2824), which
 * ends the wait, as the bound passed does. Only a record missing, ended,
 * replaced or whose pid ps confirms gone ends it, except a headless record's: Claude Code's
 * daemon resumes its sessions under new pids (a daemon restart), so with its pid gone the
 * daemon's row for it (its adapter's `state`) is asked, and a running pid there keeps the
 * wait going, that pid then probed on each pass (its start fixed) and the daemon asked again
 * once it goes (RISA-3321), all by the shared reader (liveness.ts liveState, RISA-3329). A record that can't be read, or a ps or daemon call that fails
 * (processProbe's `unknown`), keeps the wait going and says so on stderr once per distinct
 * cause (RISA-2803). A headless session read dead while the process it last read still runs (the
 * reader's husk: no daemon row) keeps the wait going too, saying so once, until it has read so
 * for HUSK_MS (DEPS.huskMs; RISA_WAIT_HUSK_SEC in ENV): the daemon's rows flap (RISA-4352).
 * Reads the pid only for a record not marked ended; never acts on any process.
 * The check's `who()` is the session it fixed, `{ session, started }`, once its record is read
 * with a `started` (else null): a wait whose caller had no record at its start keys its shown
 * stamps on it then, never on any reader's `deliveredAt` (RISA-3185).
 */
export function waitedSessionLive(
  main: string,
  env: NodeJS.ProcessEnv,
  who: { session: string; started?: string | null } | null,
  deps: {
    read?: typeof readRecordStrict;
    probe?: typeof processProbe;
    warn?: (line: string) => void;
    now?: () => number;
    daemon?: LiveOpts["daemon"];
    huskMs?: number;
    recordMs?: number;
  } = {},
): LiveCheck | null {
  if (!who?.session) return null;
  /** ENV's KEY, in seconds, as ms; FALLBACK when unset or no such number. */
  const msOf = (key: string, fallback: number): number => {
    const sec = Number(env[key] || NaN);
    return Number.isFinite(sec) && sec >= 0 ? sec * 1000 : fallback;
  };
  const {
    read = readRecordStrict,
    probe = processProbe,
    warn = (l: string) => console.error(l),
    now: clock = Date.now,
    daemon,
    huskMs = msOf("RISA_WAIT_HUSK_SEC", HUSK_MS),
    recordMs = msOf("RISA_WAIT_RECORD_SEC", RECORD_WAIT_MS),
  } = deps;
  let moved: { pid: number; startedMs: number } | null = null;
  /** When the session was first read dead while its last pid still ran; null while it reads live. */
  let huskSince: number | null = null;
  const sessions = env.RISA_SESSIONS_DIR || sessionsDirOf(main);
  const launchId = env.RISA_SESSION_ID || "";
  // Each pass asks: the program's service only once in a while for a pid that runs (RISA-5646).
  const stateOf = steadyState(clock);
  const said = new Set<string>();
  const note = (cause: string) => {
    if (said.has(cause)) return;
    said.add(cause);
    warn(`messages: can't tell whether session ${who.session} is live (${cause}): its wait goes on`);
  };
  /** null: the read failed */
  const readIt = (): { record: any } | null => {
    try {
      return { record: read(sessions, who.session) };
    } catch (e) {
      note(`its record can't be read: ${(e as Error)?.message ?? e}`);
      return null;
    }
  };
  // The record the wait is for, by its `started` (null: a record with none), fixed by the first
  // read that finds one. None yet: one may still be written, so the wait goes on until the
  // deadline, then adopts what appears, unless another launch wrote it (RISA-2824).
  let started: string | null | undefined = who.started || undefined;
  let none = false;
  let pending = false;
  const deadline = clock() + recordMs;
  /** Fixes `started` from GOT where it isn't yet; returns the record now read, or null. */
  const fix = (got: { record: any } | null): any => {
    if (!got) return null;
    if (started !== undefined) return got.record;
    if (got.record) {
      const other = launchId && got.record.launchId && got.record.launchId !== launchId;
      if (pending && other) none = true;
      else started = got.record.started ?? null;
      return got.record;
    }
    pending = true;
    if (clock() >= deadline) none = true;
    return null;
  };
  if (started === undefined) fix(readIt());
  const check: LiveCheck = Object.assign(() => step(), {
    // The session the wait is for, once its record is fixed with a `started` (RISA-3185).
    who: () => (typeof started === "string" ? { session: who.session, started } : null),
  });
  const step = (): boolean => {
    if (none) return false;
    const got = readIt();
    if (!got) return true;
    const record = fix(got);
    if (none) return false;
    // No record yet, and the deadline not passed.
    if (started === undefined) return true;
    if (!record) return false;
    if (record.ended || !record.pid || (record.started ?? null) !== started) return false;
    // The shared reader (liveness.ts liveState, RISA-3329, by steadyState): a headless session the daemon
    // resumed runs on under a new pid (RISA-3321), read from then on by that pid and start.
    const read = moved
      ? { ...record, pid: moved.pid, started: new Date(moved.startedMs).toISOString() }
      : record;
    const opts = { now: Date.now(), startless: !moved, probe, daemon };
    let s = stateOf(read, opts);
    // The grace is spent: only what the program says now ends the wait.
    if (s.state === "dead" && huskSince !== null && clock() - huskSince >= huskMs) s = liveState(read, opts);
    if (s.state === "unknown") {
      note(s.cause);
      return true;
    }
    if (s.state === "dead") {
      // A headless session whose process still runs: the daemon's row may only have flapped (HUSK_MS).
      if (!isHeadless(record) || probe(read.pid, Date.now()).state !== "running") return false;
      huskSince ??= clock();
      if (clock() - huskSince >= huskMs) return false;
      note(`Claude Code lists no session for its running pid ${read.pid}`);
      return true;
    }
    huskSince = null;
    moved = s.pid !== record.pid ? { pid: s.pid, startedMs: s.startedMs } : null;
    return true;
  };
  return check;
}
