// The usage reading: how much of the plan's 5-hour and weekly limits (and a Claude
// gateway's spend limit) is used, and when each resets, as Claude Code hands it to a
// status line; and which sessions stopped on a rate limit.
//
// The input is Claude Code's, read by the host layer (providers/door.ts hookInput): the status
// line's windows (the 5-hour, weekly and spend limit, each a percent and a reset, only
// while its reset hasn't passed; no per-model weekly window, and no overage flag), and a
// StopFailure's error (rate_limit, …) with no reset time of its own.
//
// A session's settings run `loops/cost/usage.mjs statusline` as its status line and `stop-failure` on
// StopFailure; the front they start (loops/commands/usage-front.ts) reads the input and hands in the
// session's pid (PidOf). runStatusLine and runStopFailure do the rest.
//
// One reading per session, written atomically (a temp file renamed in, under a short lock):
//   .loops/.usage/<session>.json  (RISA_USAGE_DIR; else .usage beside RISA_SESSIONS_DIR)
//     session, pid, at, windows: { fiveHour?, sevenDay?, spend? } (each percent, resetsAt
//     ISO or null, at: when it was read, changedAt: when its figure last changed, and for spend usedUsd, limitUsd, period),
//     stalled?: { at, error, resetsAt, pid }, modelStall? (the same and model, the one whose own limit it is:
//     apart, so an older release never takes it for the account's; `stalled` with a `model` once read), account? (the Claude config folder the
//     session's claude used, when not Claude Code's default: envAccount)
//   A window the input leaves out keeps its last value and age; a new pid clears a stall.
//   A Codex run's reading (writeReading: its companion's, from what its driver tells)
//   has the same shape under the account `codex:<Codex home>` (its `account.key`).
//   Each account's usage is its own: a reading counts only for its account's merge, and a
//   reading under another account than the last one's starts afresh (no window or stall kept
//   as its own); what the session knew of the account it left stays beside it until it resets:
//     left?: [{ account? , windows, stalled? }], one per account (RISA-4771)
//
// The merge (`mergeReadings`, pure): a window read more than RISA_USAGE_STALE_MIN (15)
// ago, or past its reset, doesn't count; with none left the usage is unknown. Of the rest,
// the latest reset is the current window, and within one reset the figure that changed
// last wins (changedAt; ties, or a window without one, the highest percent), so a cached
// figure restated by an idle session never outlasts a fresh drop. A stall lasts until its reset (one with
// none: STALL_NO_RESET_MS); it takes its reset from the input when that has one, else
// from the last reading (the most used window's).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { updateRecord } from "../shared/update-record.ts";
import { REFUSALS, accountsProgram, hookInput, modelFamily, noteLogin } from "../providers/door.ts";
import type { InputWindow, UsageLimits } from "../providers/door.ts";
import { finite } from "../shared/finite.ts";
import { timeOf } from "../shared/time-of.ts";
import { WINDOWS, ownLine } from "./limits-text.ts";

/** Loaded on the call: only a model's own limit needs it, and the hub's child loads this module. */
const resetTextModule = (): typeof import("./reset-text.ts") =>
  createRequire(import.meta.url)("./reset-text.ts");

const MIN_MS = 60_000;
/** Two resets this close are the same window (a reading's rounding). */
const SAME_RESET_MS = MIN_MS;
/** How long a stall with no reset time lasts: the 5-hour window at most. */
export const STALL_NO_RESET_MS = 5 * 60 * MIN_MS;
const NAME_OK = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

type WindowName = (typeof WINDOWS)[number][0];

/** A window as a reading file holds it (times as ISO strings). */
type StoredWindow = {
  percent?: number;
  resetsAt?: string | null;
  at?: string | null;
  changedAt?: string | null;
  usedUsd?: number;
  limitUsd?: number;
  period?: string;
};

type Stall = {
  at?: string | number | null;
  error?: string;
  resetsAt?: string | number | null;
  pid?: number | null;
  /** The model family whose own limit it is ("fable"); without one, the account's. */
  model?: string;
};

/** One session's reading file; every field optional, as the file is unvalidated. */
export type Reading = {
  session?: string;
  pid?: number | null;
  at?: string | null;
  windows?: Partial<Record<WindowName, StoredWindow>>;
  stalled?: Stall;
  account?: string;
  left?: Left[];
};

/** What a session last knew of an account it left: the windows not yet reset, and a rate-limit stall that holds. */
export type Left = Pick<Reading, "account" | "windows" | "stalled">;

/** A merged window, its times in ms. */
export type Window = {
  percent: number;
  resetsAt: number | null;
  at: number;
  changedAt?: string;
  usedUsd?: number;
  limitUsd?: number;
  period?: string;
};

type MergedStall = { session: string; at: number | null; error: string; resetsAt: number | null };

/** The readings merged (mergeReadings). */
export type Merged = {
  known: boolean;
  at: number | null;
  sessions: number;
  fiveHour: Window | null;
  sevenDay: Window | null;
  spend: Window | null;
  overage: boolean;
  spendLimit: boolean;
  /** The sessions stopped on the account's limit. */
  stalled: MergedStall[];
  /** Those stopped on one model's own limit, which holds only them: the account goes on (RISA-5303). */
  modelStalled: (MergedStall & { model: string })[];
  resetsAt: number | null;
};

/** How old a window's reading may be and still count. */
export const staleMsOf = (env = process.env) => {
  const n = Number(env.RISA_USAGE_STALE_MIN);
  return (env.RISA_USAGE_STALE_MIN && Number.isFinite(n) && n > 0 ? n : 15) * MIN_MS;
};

/**
 * The status line's input, parsed: the windows it has (resets in ms), the session id.
 * Null for anything that isn't a JSON object. Missing or malformed windows are left out. Pure.
 * INPUT: the raw text or the parsed value.
 */
export function parseInput(input: unknown) {
  const o = hookInput(input);
  return o && { sessionId: o.sessionId, windows: o.windows, modelFamily: o.modelFamily };
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** Whether CURRENT (a stored reading, or null) was read under ACCOUNT (null: the default). */
const sameAccount = (current: Reading | null | undefined, account: string | null) =>
  (current?.account ?? null) === (account ?? null);

/**
 * What the reading after CURRENT keeps of the accounts its session left, when it is written under
 * ACCOUNT: CURRENT's own `left`, and CURRENT itself when it was another account's, or when LEAVING
 * (a mark of the dispatcher's, a swap's, is about to replace its stall); only windows whose
 * reset is ahead at NOW and a rate-limit stall of the account's own that holds (one model's says nothing of it). An entry stays when the session comes back
 * to its account, whose first input may have no window yet. Pure.
 */
function leftAfter(
  current: Reading | null | undefined,
  account: string | null,
  now: number,
  leaving = false,
): Left[] {
  if (!current || typeof current !== "object") return [];
  const known: Left[] = Array.isArray(current.left) ? current.left : [];
  const byAccount = new Map<string | null, Left>();
  for (const l of sameAccount(current, account) && !leaving ? known : [...known, current]) {
    const key = l?.account ?? null;
    const before = byAccount.get(key);
    const windows = Object.fromEntries(
      Object.entries({ ...before?.windows, ...l?.windows }).filter(
        ([, w]) => (timeOf(w?.resetsAt) ?? 0) > now,
      ),
    );
    const stalled = [l?.stalled, before?.stalled].find(
      (s) => s?.error === "rate_limit" && !s.model && stallHolds(s, now),
    );
    byAccount.set(key, { ...(key ? { account: key } : {}), windows, ...(stalled ? { stalled } : {}) });
  }
  return [...byAccount.values()].filter((l) => l.stalled || Object.keys(l.windows ?? {}).length);
}

/** Whether resets A and B (ms, null for none) are one window's, a reading's rounding apart. Pure. */
export const sameReset = (a: number | null, b: number | null) =>
  a === null || b === null ? a === b : Math.abs(a - b) <= SAME_RESET_MS;

/**
 * Whether input window W restates stored window WAS: the same percent and the same reset
 * (within SAME_RESET_MS, a reading's rounding). Pure.
 */
function sameFigure(was: StoredWindow | undefined, w: InputWindow) {
  if (!was || typeof was !== "object" || finite(was.percent) !== w.percent) return false;
  return sameReset(was.resetsAt == null ? null : timeOf(was.resetsAt), w.resetsAt);
}

/**
 * This session's next reading: the input's windows read now, the others kept as they were;
 * each window's changedAt is when its percent or reset last differed from the stored one
 * (a new window: now), kept while the input restates it (RISA-1480: an idle session's status
 * line restates its cached figure with a fresh `at`, and nothing else in the input tells
 * a restated figure from a fresh one, so `at` alone can't say which is current);
 * a stall kept only while the pid is the same, and one model's while the session is on it; ACCOUNT (envAccount's) kept when set. A
 * current reading under another account keeps only its `left` (leftAfter): its windows were that account's. Pure.
 * CURRENT: the session's last reading, or null.
 */
export function nextReading(
  current: Reading | null | undefined,
  parsed: Pick<NonNullable<ReturnType<typeof parseInput>>, "windows"> & { modelFamily?: string | null },
  {
    session,
    pid,
    now,
    account = null,
  }: { session: string; pid: number | null; now: number; account?: string | null },
) {
  const left = leftAfter(current, account, now);
  if (!sameAccount(current, account)) current = null;
  const windows: NonNullable<Reading["windows"]> = {
    ...(current?.windows && typeof current.windows === "object" ? current.windows : {}),
  };
  for (const [name, w] of Object.entries(parsed.windows) as [WindowName, InputWindow][]) {
    const was = windows[name];
    const changedAt = sameFigure(was, w) ? was?.changedAt : iso(now);
    const next: StoredWindow = { ...w, resetsAt: iso(w.resetsAt), at: iso(now) };
    if (changedAt) next.changedAt = changedAt;
    windows[name] = next;
  }
  const next: Reading = { session, pid, at: iso(now), windows };
  if (account) next.account = account;
  if (left.length) next.left = left;
  const stalled = current?.stalled;
  // A session moved to another model is past its old model's limit; one on a model not known here isn't surely moved.
  const past = stalled?.model && parsed.modelFamily && parsed.modelFamily !== stalled.model;
  if (stalled && (stalled.pid ?? null) === pid && !past) next.stalled = stalled;
  return next;
}

/**
 * The reset a stall takes when its input has none: the most used current window's (the one
 * that stopped it), from the readings however old, while it is still ahead; of the window ONLY when named
 * (a model's own limit is a weekly one). Null without one. Pure.
 */
export function resetFromReadings(readings: readonly (Reading | null)[], now: number, only?: WindowName) {
  let best: { percent: number; resetsAt: number } | null = null;
  for (const r of readings)
    for (const [name] of WINDOWS) {
      if (only && name !== only) continue;
      const w = r?.windows?.[name];
      const resetsAt = timeOf(w?.resetsAt);
      const percent = finite(w?.percent);
      if (resetsAt === null || percent === null || resetsAt <= now) continue;
      if (!best || percent > best.percent || (percent === best.percent && resetsAt > best.resetsAt))
        best = { percent, resetsAt };
    }
  return best?.resetsAt ?? null;
}

/**
 * A reset time in a StopFailure input, when it carries one: a resets_at field, or an
 * epoch or ISO time in error_details. Only a time ahead counts. Pure.
 */
export function resetFromInput(input: unknown, now: number) {
  const o = hookInput(input);
  const found = (o?.resets ?? []).map(timeOf);
  const details = o?.errorDetails ?? "";
  for (const m of details.matchAll(/\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)/g))
    found.push(timeOf(m[0]));
  for (const m of details.matchAll(/\b\d{10}\b/g)) found.push(timeOf(Number(m[0])));
  return found.find((t) => t !== null && t > now) ?? null;
}

/**
 * The session's reading with a stall marked: a StopFailure on a rate limit, or the
 * dispatcher stopping it (`error` says which). Pure.
 * CURRENT: the session's last reading, or null.
 */
export function stalledReading(
  current: Reading | null | undefined,
  {
    error,
    resetsAt,
    session,
    pid,
    now,
    model = null,
  }: {
    error: string;
    resetsAt: number | null;
    session: string;
    pid: number | null;
    now: number;
    model?: string | null;
  },
): Reading {
  return {
    ...(current && typeof current === "object" ? current : { windows: {} }),
    session,
    stalled: { at: iso(now), error, resetsAt: iso(resetsAt), pid, ...(model ? { model } : {}) },
  };
}

/** When a stall holds no longer: its reset, else STALL_NO_RESET_MS after it was met; null when neither is known. Pure. */
export function stallEnd(stalled: Pick<Stall, "at" | "resetsAt"> | null | undefined): number | null {
  const reset = timeOf(stalled?.resetsAt);
  if (reset !== null) return reset;
  const at = timeOf(stalled?.at);
  return at === null ? null : at + STALL_NO_RESET_MS;
}

/** Whether a stall still holds at NOW. Pure. */
export const stallHolds = (stalled: Stall | null | undefined, now: number) =>
  (stallEnd(stalled) ?? -Infinity) > now;

/**
 * The readings merged. Pure.
 * READINGS: every session's. In the result, known: a current reading of some window; overage:
 * a plan window at 100% or more (extra usage, if it's on, is being spent); resetsAt: when the
 * binding limit resets (a stall's latest, else the most used window's).
 */
export function mergeReadings(
  readings: readonly (Reading | null)[],
  { now, staleMs }: { now: number; staleMs: number },
): Merged {
  const merged: Record<WindowName, Window | null> = { fiveHour: null, sevenDay: null, spend: null };
  let newest = null;
  const sessions = new Set();
  for (const [name] of WINDOWS) {
    let best: Window | null = null;
    for (const r of readings) {
      const w = r?.windows?.[name];
      if (!w || typeof w !== "object") continue;
      const at = timeOf(w.at);
      const percent = finite(w.percent);
      const resetsAt = w.resetsAt == null ? null : timeOf(w.resetsAt);
      if (at === null || percent === null || now - at > staleMs || at - now > staleMs) continue;
      if (resetsAt !== null && resetsAt <= now) continue;
      sessions.add(r?.session);
      if (newest === null || at > newest) newest = at;
      const cand = { ...w, percent, resetsAt, at } as Window;
      if (!best) best = cand;
      else if (
        resetsAt !== null &&
        best.resetsAt !== null &&
        Math.abs(resetsAt - best.resetsAt) <= SAME_RESET_MS
      ) {
        // One window, one total order so the winner doesn't hang on the order the files are
        // read (RISA-1636): the figure that changed last is the current one (a session
        // restating a cached figure keeps its old changedAt, so a plan change's drop wins,
        // RISA-1480); then, usage only growing within a window, the higher percent; then the
        // later at. A reading without changedAt (an older file) counts as changed at 0: it
        // can't say when its figure moved, so any dated figure outranks it, and among
        // undated ones the higher percent wins as before.
        const changed: number = timeOf(w.changedAt) ?? 0;
        const bestChanged: number = timeOf(best.changedAt) ?? 0;
        const wins: boolean =
          changed !== bestChanged
            ? changed > bestChanged
            : percent !== best.percent
              ? percent > best.percent
              : at > best.at;
        const latestReset = Math.max(resetsAt, best.resetsAt);
        best = { ...(wins ? cand : best), resetsAt: latestReset };
      } else if ((resetsAt ?? -1) > (best.resetsAt ?? -1)) best = cand;
      else if (resetsAt === null && best.resetsAt === null && at > best.at) best = cand;
    }
    merged[name] = best;
  }
  const holding = readings
    .filter((r): r is Reading & { stalled: Stall } => stallHolds(r?.stalled, now))
    .map((r) => ({
      session: String(r.session ?? "?"),
      at: timeOf(r.stalled.at),
      error: String(r.stalled.error ?? "rate_limit"),
      resetsAt: timeOf(r.stalled.resetsAt),
      model: r.stalled.model,
    }))
    .sort((a, b) => a.session.localeCompare(b.session));
  const stalled = holding.flatMap(({ model, ...s }) => (model ? [] : [s]));
  const modelStalled = holding.flatMap(({ model, ...s }) => (model ? [{ ...s, model }] : []));
  const plan = [merged.fiveHour, merged.sevenDay].filter((w) => w !== null);
  const stallReset = stalled.map((s) => s.resetsAt).filter((t) => t !== null);
  const most = [...plan, ...(merged.spend ? [merged.spend] : [])]
    .filter((w) => w.resetsAt !== null)
    .sort((a, b) => b.percent - a.percent || (b.resetsAt ?? 0) - (a.resetsAt ?? 0))[0];
  return {
    known: plan.length > 0 || merged.spend !== null,
    at: newest,
    sessions: sessions.size,
    fiveHour: merged.fiveHour,
    sevenDay: merged.sevenDay,
    spend: merged.spend,
    overage: plan.some((w) => w.percent >= 100),
    spendLimit: merged.spend !== null,
    stalled,
    modelStalled,
    resetsAt: stallReset.length ? Math.max(...stallReset) : (most?.resetsAt ?? null),
  };
}

/**
 * One model's own limit, spent on an account: its family, when it is taken to hold no longer, and its reset, null
 * where none was read (UNTIL is then only when a session is tried again). AT: when a session first met it, of those
 * it still holds; null when unknown.
 */
export type ModelLimit = { model: string; until: number; resetsAt: number | null; at: number | null };

/**
 * Whether MODEL's own limit is spent on the account USAGE is of, by the stall there that lasts longest; null: none
 * was met there, or MODEL is of no family known here. Pure.
 */
export function modelLimit(
  usage: Pick<Merged, "modelStalled"> | null | undefined,
  model: string | null | undefined,
): ModelLimit | null {
  const family = modelFamily(model);
  if (family === null) return null;
  const stalls = (usage?.modelStalled ?? []).filter((s) => s.model === family);
  const times = stalls.flatMap((s) => (s.at === null ? [] : [s.at]));
  const at = times.length ? Math.min(...times) : null;
  const ends = stalls.flatMap((s) => {
    const until = stallEnd(s);
    return until === null ? [] : [{ model: family, until, resetsAt: s.resetsAt, at }];
  });
  return ends.sort((a, b) => b.until - a.until)[0] ?? null;
}

// ---- the store

/** The readings folder. */
export function usageDirOf(env = process.env) {
  if (env.RISA_USAGE_DIR) return env.RISA_USAGE_DIR;
  if (env.RISA_SESSIONS_DIR) return join(dirname(env.RISA_SESSIONS_DIR), ".usage");
  return null;
}

/** Each folder's readings as last read: a file's text, with what its stat said then; no text when it couldn't be read. */
type Kept = Map<string, { stamp: string; text: string | null }>;
const kept = new Map<string, Kept>();

/**
 * The text of each of NAMES in DIR, opened only when its stat has changed since this process last
 * read it: a dispatcher reads the folder several times a tick, and nearly every file is an ended
 * session's (RISA-5559). Every write renames a new file in (updateRecord), so one is never taken for
 * the file it replaced, however soon it comes. A name that is gone is left out, and forgotten; one
 * that can't be read is left out, tried again at each read, and said once until it changes.
 */
function readingTexts(dir: string, names: string[]): [name: string, text: string][] {
  const before = kept.get(dir);
  const now: Kept = new Map();
  const out: [string, string][] = [];
  for (const name of names) {
    const file = join(dir, name);
    const last = before?.get(name);
    let stamp = "";
    try {
      const s = statSync(file, { bigint: true });
      stamp = `${s.ino} ${s.size} ${s.mtimeNs} ${s.ctimeNs}`;
      const same = last?.stamp === stamp ? last.text : null;
      const text = same ?? readFileSync(file, "utf8");
      now.set(name, { stamp, text });
      out.push([name, text]);
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException;
      if (code === "ENOENT") continue;
      // No stat, no stamp: its failure's code stands for one.
      stamp ||= String(code);
      now.set(name, { stamp, text: null });
      if (last?.stamp !== stamp) console.error(`usage: reading ${file} failed: ${message}`);
    }
  }
  kept.set(dir, now);
  return out;
}

/** A reading as its file has it: one model's stall apart from the account's. */
type Filed = Reading & { modelStall?: Stall };

/** FILED as read: its one stall under `stalled`; the account's, when an older release wrote one beside a model's. */
function fromFile(filed: Filed): Reading {
  const { modelStall, ...reading } = filed;
  return modelStall && !reading.stalled ? { ...reading, stalled: modelStall } : reading;
}

/** READING as its file has it. */
function toFile(reading: Reading): Filed {
  if (!reading.stalled?.model) return reading;
  const { stalled, ...rest } = reading;
  return { ...rest, modelStall: stalled };
}

/** SESSION's reading in DIR changed by CHANGE, under its file's lock; what it now is. */
function updateReading(dir: string, session: string, change: (current: Reading | null) => Reading): Reading {
  return fromFile(
    updateRecord(join(dir, `${session}.json`), (filed: Filed | null) =>
      toFile(change(filed && typeof filed === "object" ? fromFile(filed) : null)),
    ),
  );
}

/** Every session's reading; unreadable files are left out. */
export function readReadings(dir: string) {
  const out: (Reading & { session: string })[] = [];
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  const files = names.filter((f: string) => f.endsWith(".json"));
  for (const [f, text] of readingTexts(dir, files)) {
    try {
      const r = JSON.parse(text);
      if (r && typeof r === "object") out.push({ ...fromFile(r), session: r.session ?? f.slice(0, -5) });
    } catch {
      // fallback: half-gone or not ours: skip it
    }
  }
  return out;
}

/**
 * The merged reading from DIR, of ACCOUNT's readings only (a Claude config folder, null
 * for Claude Code's default; by default the one ENV's claude uses).
 */
export function readUsage(
  dir: string | null,
  {
    now = Date.now(),
    env = process.env,
    account = envAccount(env),
  }: { now?: number; env?: NodeJS.ProcessEnv; account?: string | null } = {},
) {
  const mine = (dir ? readReadings(dir) : []).filter((r) => (r.account ?? null) === account);
  return mergeReadings(mine, { now, staleMs: staleMsOf(env) });
}

/** The account ENV names, of those a machine lists: its folder, null for the default one. */
export const envAccount = (env: NodeJS.ProcessEnv): string | null => accountsProgram().account.key(env);

/**
 * Write SESSION's reading from LIMITS (as its program gives them) in DIR, as the status line writes one
 * (changedAt kept while a figure is restated), under ACCOUNT (its program's `account.key`). Nothing written (null) when LIMITS has no window. Throws on a bad
 * name or an unwritable folder.
 */
export function writeReading(
  dir: string,
  {
    session,
    pid = null,
    limits,
    account,
    now = Date.now(),
  }: { session: string; pid?: number | null; limits: UsageLimits; account: string | null; now?: number },
) {
  if (!NAME_OK.test(session)) throw new Error(`usage: a bad session name ${session}`);
  const windows: Partial<Record<WindowName, InputWindow>> = {};
  for (const name of ["fiveHour", "sevenDay"] as const) {
    const w = limits[name];
    const percent = finite(w?.percent);
    if (w && percent !== null)
      windows[name] = { percent: Math.max(0, percent), resetsAt: timeOf(w.resetsAt) };
  }
  if (!Object.keys(windows).length) return null;
  return updateReading(dir, session, (current: Reading | null) =>
    nextReading(current, { windows }, { session, pid, now, account }),
  );
}

/**
 * Mark SESSION stalled (the dispatcher's stop, or a StopFailure). RESETS_AT null takes the
 * last reading's, of ACCOUNT's readings. A current reading under another account than
 * ACCOUNT is kept only as one it left (leftAfter). Throws on a bad name or an unwritable folder.
 * OPTS' account: the session's (null: the default); model: the family whose own limit it met (null: the account's).
 */
export function markStalled(
  dir: string,
  session: string,
  {
    error = "rate_limit",
    resetsAt = null,
    pid = null,
    now = Date.now(),
    account = null,
    model = null,
  }: {
    error?: string;
    resetsAt?: number | null;
    pid?: number | null;
    now?: number;
    account?: string | null;
    model?: string | null;
  } = {},
) {
  if (!NAME_OK.test(session)) throw new Error(`usage: a bad session name ${session}`);
  const reset =
    resetsAt ??
    resetFromReadings(
      readReadings(dir).filter((r) => sameAccount(r, account)),
      now,
      model ? "sevenDay" : undefined,
    );
  return updateReading(dir, session, (current: Reading | null) => {
    const mine = sameAccount(current, account) ? current : null;
    const next = stalledReading(mine, { error, resetsAt: reset, session, pid, now, model });
    if (account) next.account = account;
    const left = leftAfter(current, account, now, error !== "rate_limit");
    if (left.length) next.left = left;
    else delete next.left;
    return next;
  });
}

/** Clear SESSION's stall (a resume). */
export function clearStalled(dir: string, session: string) {
  if (!NAME_OK.test(session)) throw new Error(`usage: a bad session name ${session}`);
  return updateReading(dir, session, (current: Reading | null) => {
    const { stalled: _, ...rest } =
      current && typeof current === "object" ? current : { session, windows: {} };
    return rest;
  });
}

/** The session this hook runs for: session.sh's name, else Claude Code's id. */
const sessionOf = (env: NodeJS.ProcessEnv, id: string | null) => {
  const name = env.RISA_SESSION_NAME || id || "";
  return NAME_OK.test(name) ? name : null;
};

/**
 * A session's pid, the caller's to find: SESSION as named here and RAW, the hook's input. Null when
 * it is unknown; false when the input isn't that session's, so nothing is written.
 */
export type PidOf = (session: string, raw: string) => number | null | false;

/** What a hook's run is handed: the pid's finder, the env and the clock. */
type HookOpts = { pidOf: PidOf; env?: NodeJS.ProcessEnv; now?: number };

/**
 * The status line: write this session's reading, return its text. Throws on anything
 * unwritable (the caller swallows it); bad input writes nothing.
 */
export function runStatusLine(raw: string, { pidOf, env = process.env, now = Date.now() }: HookOpts) {
  const parsed = parseInput(raw);
  if (!parsed) return "";
  const dir = usageDirOf(env);
  const session = sessionOf(env, parsed.sessionId);
  const pid = dir && session ? pidOf(session, raw) : false;
  if (dir && session && pid !== false) {
    updateReading(dir, session, (current: Reading | null) =>
      nextReading(current, parsed, { session, pid, now, account: envAccount(env) }),
    );
  }
  return ownLine(parsed);
}

/**
 * The StopFailure hook: on a rate limit, mark this session stalled; on a refused login or failed
 * billing, note it for the session's account (login-refusals.ts). Returns whether it did either.
 */
export function runStopFailure(raw: string, { pidOf, env = process.env, now = Date.now() }: HookOpts) {
  const input = hookInput(raw);
  const error = input?.error ?? "";
  const refused = REFUSALS.includes(error);
  if (!input || (error !== "rate_limit" && !refused)) return false;
  const dir = usageDirOf(env);
  const session = sessionOf(env, input.sessionId);
  if (!session || (!dir && !refused)) return false;
  const pid = pidOf(session, raw);
  if (pid === false) return false;
  if (refused) return noteLogin(env, envAccount(env), { refusedAt: now, error }) !== null;
  if (!dir) return false;
  markStalled(dir, session, {
    error: "rate_limit",
    // A model's own limit resets when its message says, before any other time (RISA-5622).
    resetsAt:
      (input.limitModel ? resetTextModule().resetInText(input.limitResets, now) : null) ??
      resetFromInput(raw, now),
    pid,
    now,
    account: envAccount(env),
    model: input.limitModel,
  });
  return true;
}
