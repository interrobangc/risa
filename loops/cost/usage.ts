// The usage reading: how much of the plan's 5-hour and weekly limits (and a Claude
// gateway's spend limit) is used, and when each resets, as Claude Code hands it to a
// status line; and which sessions stopped on a rate limit.
//
// The input is Claude Code's, read by the host layer (host.ts claudeInput): the status
// line's windows (the 5-hour, weekly and spend limit, each a percent and a reset, only
// while its reset hasn't passed; no per-model weekly window, and no overage flag), and a
// StopFailure's error (rate_limit, …) with no reset time of its own.
//
// The session settings files (host.ts settingsFor: orchestrators, planners, backlog
// and inbox sessions) run `usage.mjs statusline` as the status line, every 60 s as well as on
// Claude Code's own updates, and `usage.mjs stop-failure` on StopFailure. Both are found
// beside RISA_CONTEXT_HOOK. Neither ever fails: any error is swallowed (exit 0). The pid
// is RISA_SESSION_PID's when set; else, for a headless session (its record read by
// RISA_SESSION_NAME, as the context hook reads it), heartbeat.ts sessionPidFor's, and an
// input that rule doesn't take for the record's (a copy, the daemon's other session)
// writes nothing.
//
// One reading per session, written atomically (a temp file renamed in, under a short lock):
//   .loops/.usage/<session>.json  (RISA_USAGE_DIR; else .usage beside RISA_SESSIONS_DIR)
//     session, pid, at, windows: { fiveHour?, sevenDay?, spend? } (each percent, resetsAt
//     ISO or null, at: when it was read, changedAt: when its figure last changed, and for spend usedUsd, limitUsd, period),
//     stalled?: { at, error, resetsAt, pid }, account? (the Claude config folder the
//     session's claude used, when not Claude Code's default: host.ts claudeAccount)
//   A window the input leaves out keeps its last value and age; a new pid clears a stall.
//   A Codex run's reading (writeCodexReading: its companion's, from what its driver tells, sessions/codex-companion.ts)
//   has the same shape under the account `codex:<Codex home>` (codexAccount).
//   Each account's usage is its own: a reading counts only for its account's merge, and a
//   reading under another account than the last one's starts afresh (no window or stall kept).
//
// The merge (`mergeReadings`, pure): a window read more than RISA_USAGE_STALE_MIN (15)
// ago, or past its reset, doesn't count; with none left the usage is unknown. Of the rest,
// the latest reset is the current window, and within one reset the figure that changed
// last wins (changedAt; ties, or a window without one, the highest percent), so a cached
// figure restated by an idle session never outlasts a fresh drop. A stall lasts until its reset (one with
// none: STALL_NO_RESET_MS); it takes its reset from the input when that has one, else
// from the last reading (the most used window's).
//
//   node usage.mjs statusline     (stdin) write this session's reading; print a short line
//   node usage.mjs stop-failure   (stdin) on a rate_limit, mark this session stalled; on a
//                                 refused login or failed billing, its account (login-refusals.ts)
//   node usage.mjs [--json]       usage: the merged reading
//   node usage.mjs status         the line status prints
import { toolCmd } from "../config/config.ts";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { span } from "../asks/asks.ts";
import { updateRecord } from "../sessions/context.ts";
import { claudeAccount, claudeInput, codexHome } from "../config/host.ts";
import { sessionPidFor } from "../sessions/heartbeat.ts";
import { readRecord } from "../sessions/sessions.ts";
import type { CodexLimits } from "../providers/door.ts";
import { REFUSALS, noteLogin } from "./login-refusals.ts";

const MIN_MS = 60_000;
/** Two resets this close are the same window (a reading's rounding). */
const SAME_RESET_MS = MIN_MS;
/** How long a stall with no reset time lasts: the 5-hour window at most. */
export const STALL_NO_RESET_MS = 5 * 60 * MIN_MS;
const NAME_OK = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The windows: the reading's name, and the label people read. */
export const WINDOWS = [
  ["fiveHour", "5h"],
  ["sevenDay", "7d"],
  ["spend", "spend"],
] as const;

type WindowName = (typeof WINDOWS)[number][0];

/** A window of the input (claudeInput's), its reset in ms. */
type InputWindow = {
  percent: number;
  resetsAt: number | null;
  usedUsd?: number;
  limitUsd?: number;
  period?: string;
};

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
};

/** One session's reading file; every field optional, as the file is unvalidated. */
type Reading = {
  session?: string;
  pid?: number | null;
  at?: string | null;
  windows?: Partial<Record<WindowName, StoredWindow>>;
  stalled?: Stall;
  account?: string;
};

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

type Merged = {
  known: boolean;
  at: number | null;
  sessions: number;
  fiveHour: Window | null;
  sevenDay: Window | null;
  spend: Window | null;
  overage: boolean;
  spendLimit: boolean;
  stalled: { session: string; at: number | null; error: string; resetsAt: number | null }[];
  resetsAt: number | null;
};

/** How old a window's reading may be and still count. */
export const staleMsOf = (env = process.env) => {
  const n = Number(env.RISA_USAGE_STALE_MIN);
  return (env.RISA_USAGE_STALE_MIN && Number.isFinite(n) && n > 0 ? n : 15) * MIN_MS;
};

/** A time as ms: Unix seconds, ms (past 1e12), a numeric string or an ISO string; else null. */
export function timeOf(v: unknown): number | null {
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) v = Number(v);
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? (v > 1e12 ? v : v * 1000) : null;
  if (typeof v === "string") {
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

const finite = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

/**
 * One window of the input (claudeInput's): percent and reset (ms or null), or null without a percent.
 */
function windowOf(
  w:
    | { percent?: unknown; resetsAt?: unknown; usedUsd?: unknown; limitUsd?: unknown; period?: unknown }
    | null
    | undefined,
  name: WindowName,
): InputWindow | null {
  if (!w || typeof w !== "object") return null;
  const percent = finite(w.percent);
  if (percent === null) return null;
  const out: InputWindow = { percent: Math.max(0, percent), resetsAt: timeOf(w.resetsAt) };
  if (name === "spend") {
    const used = finite(w.usedUsd);
    const limit = finite(w.limitUsd);
    if (used !== null) out.usedUsd = used;
    if (limit !== null) out.limitUsd = limit;
    if (typeof w.period === "string") out.period = w.period;
  }
  return out;
}

/**
 * The status line's input, parsed: the windows it has (resets in ms), the session id.
 * Null for anything that isn't a JSON object. Missing or malformed windows are left out. Pure.
 * INPUT: the raw text or the parsed value.
 */
export function parseInput(input: unknown) {
  const o = claudeInput(input);
  if (!o) return null;
  const windows: Partial<Record<WindowName, InputWindow>> = {};
  for (const [name] of WINDOWS) {
    const w = windowOf(o.windows[name], name);
    if (w) windows[name] = w;
  }
  return { sessionId: o.sessionId, windows };
}

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** Whether CURRENT (a stored reading, or null) was read under ACCOUNT (null: the default). */
const sameAccount = (current: Reading | null | undefined, account: string | null) =>
  (current?.account ?? null) === (account ?? null);

/**
 * Whether input window W restates stored window WAS: the same percent and the same reset
 * (within SAME_RESET_MS, a reading's rounding). Pure.
 */
function sameFigure(was: StoredWindow | undefined, w: InputWindow) {
  if (!was || typeof was !== "object" || finite(was.percent) !== w.percent) return false;
  const before = was.resetsAt == null ? null : timeOf(was.resetsAt);
  if (before === null || w.resetsAt === null) return before === w.resetsAt;
  return Math.abs(before - w.resetsAt) <= SAME_RESET_MS;
}

/**
 * This session's next reading: the input's windows read now, the others kept as they were;
 * each window's changedAt is when its percent or reset last differed from the stored one
 * (a new window: now), kept while the input restates it (RISA-1480: an idle session's status
 * line restates its cached figure with a fresh `at`, and nothing else in the input tells
 * a restated figure from a fresh one, so `at` alone can't say which is current);
 * a stall kept only while the pid is the same; ACCOUNT (claudeAccount's) kept when set. A
 * current reading under another account keeps nothing: its windows were that account's. Pure.
 * CURRENT: the session's last reading, or null.
 */
export function nextReading(
  current: Reading | null | undefined,
  parsed: NonNullable<ReturnType<typeof parseInput>>,
  {
    session,
    pid,
    now,
    account = null,
  }: { session: string; pid: number | null; now: number; account?: string | null },
) {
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
  if (current?.stalled && (current.stalled.pid ?? null) === pid) next.stalled = current.stalled;
  return next;
}

/**
 * The reset a stall takes when its input has none: the most used current window's (the one
 * that stopped it), from the readings however old, while it is still ahead. Null without one. Pure.
 */
export function resetFromReadings(readings: readonly (Reading | null)[], now: number) {
  let best: { percent: number; resetsAt: number } | null = null;
  for (const r of readings)
    for (const [name] of WINDOWS) {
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
  const o = claudeInput(input);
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
  }: { error: string; resetsAt: number | null; session: string; pid: number | null; now: number },
): Reading {
  return {
    ...(current && typeof current === "object" ? current : { windows: {} }),
    session,
    stalled: { at: iso(now), error, resetsAt: iso(resetsAt), pid },
  };
}

/** Whether a stall still holds at NOW. Pure. */
export function stallHolds(stalled: Stall | null | undefined, now: number) {
  if (!stalled) return false;
  const reset = timeOf(stalled.resetsAt);
  if (reset !== null) return reset > now;
  const at = timeOf(stalled.at);
  return at !== null && now - at < STALL_NO_RESET_MS;
}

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
  const stalled = readings
    .filter((r): r is Reading & { stalled: Stall } => stallHolds(r?.stalled, now))
    .map((r) => ({
      session: String(r.session ?? "?"),
      at: timeOf(r.stalled.at),
      error: String(r.stalled.error ?? "rate_limit"),
      resetsAt: timeOf(r.stalled.resetsAt),
    }))
    .sort((a, b) => a.session.localeCompare(b.session));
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
    resetsAt: stallReset.length ? Math.max(...stallReset) : (most?.resetsAt ?? null),
  };
}

// ---- formatting

/**
 * "14:05", or "Fri 09:00" when not on NOW's day, in TIMEZONE (default: local).
 */
export function clock(ms: number, now: number, timeZone?: string) {
  const opts = { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
  const time = new Intl.DateTimeFormat("en-GB", opts).format(ms);
  const day = (t: number) => new Intl.DateTimeFormat("en-GB", { timeZone, dateStyle: "short" }).format(t);
  if (day(ms) === day(now)) return time;
  return `${new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short" }).format(ms)} ${time}`;
}

/** "resets 14:05, in 2h" or "reset unknown". */
const resetNote = (ms: number | null, now: number, tz: string | undefined) =>
  ms === null ? "reset unknown" : `resets ${clock(ms, now, tz)}, in ${span(ms - now)}`;

const pct = (p: number) => `${Math.round(p)}%`;

/** The stalled sessions in a phrase, or "". */
function stalledNote(u: Merged, now: number, tz: string | undefined) {
  if (!u.stalled.length) return "";
  const names = u.stalled.map((s) => s.session).join(", ");
  const reset = u.stalled.map((s) => s.resetsAt).filter((t) => t !== null);
  const when = reset.length ? `, ${resetNote(Math.max(...reset), now, tz)}` : "";
  return `stopped on a limit: ${names}${when}`;
}

/**
 * `status`'s line: each window's use and reset, or unknown. Pure.
 */
export function statusLine(
  u: Merged,
  { now, staleMs, timeZone }: { now: number; staleMs: number; timeZone?: string },
) {
  const parts = [];
  if (!u.known) parts.push(`unknown (no reading in the last ${span(staleMs)})`);
  for (const [name, label] of WINDOWS) {
    const w = u[name];
    if (w) parts.push(`${label} ${pct(w.percent)} (${resetNote(w.resetsAt, now, timeZone)})`);
  }
  if (u.known && u.at !== null) parts.push(`read ${span(now - u.at)} ago`);
  let line = `USAGE: ${parts.join(" · ")}`;
  if (u.overage) line += "; over the plan limit (extra usage)";
  const stalled = stalledNote(u, now, timeZone);
  if (stalled) line += `; ${stalled}`;
  return `${line} (${toolCmd.prd} usage)`;
}

/**
 * `usage`: the merged reading in lines. Pure.
 */
export function report(
  u: Merged,
  { now, staleMs, timeZone }: { now: number; staleMs: number; timeZone?: string },
) {
  const lines = [];
  if (!u.known)
    lines.push(
      `Usage: unknown: no current reading (none in the last ${span(staleMs)}; a status line writes one per session)`,
    );
  else
    lines.push(
      `Usage, read ${u.at === null ? "?" : `${span(now - u.at)} ago`} from ${u.sessions} session${u.sessions === 1 ? "" : "s"}:`,
    );
  const labels = { fiveHour: "5-hour", sevenDay: "weekly", spend: "spend limit" };
  for (const [name] of WINDOWS) {
    const w = u[name];
    if (!w) continue;
    const usd =
      w.usedUsd !== undefined && w.limitUsd !== undefined
        ? ` ($${w.usedUsd.toFixed(2)} of $${w.limitUsd.toFixed(2)}${w.period ? `, ${w.period}` : ""})`
        : "";
    lines.push(
      `  ${labels[name].padEnd(11)} ${pct(w.percent).padStart(4)}${usd}  ${resetNote(w.resetsAt, now, timeZone)}`,
    );
  }
  if (u.overage) lines.push("Over the plan limit: anything more is extra usage, if it's on.");
  for (const s of u.stalled)
    lines.push(
      `Stopped on a limit: ${s.session}${s.at === null ? "" : ` ${span(now - s.at)} ago`} (${s.error}), ${resetNote(s.resetsAt, now, timeZone)}`,
    );
  if (u.spendLimit)
    lines.push(
      "A spend limit is set: only turning extra usage off in the account fully guarantees nothing is spent past the plan.",
    );
  return `${lines.join("\n")}\n`;
}

/** The status line's own text: this input's windows, or "". Pure. */
export function ownLine(parsed: NonNullable<ReturnType<typeof parseInput>>) {
  return WINDOWS.flatMap(([name, label]) => {
    const w = parsed.windows[name];
    return w ? [`${label} ${pct(w.percent)}`] : [];
  }).join(" · ");
}

// ---- the store

/** The readings folder. */
export function usageDirOf(env = process.env) {
  if (env.RISA_USAGE_DIR) return env.RISA_USAGE_DIR;
  if (env.RISA_SESSIONS_DIR) return join(dirname(env.RISA_SESSIONS_DIR), ".usage");
  return null;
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
  for (const f of names) {
    if (!f.endsWith(".json")) continue;
    try {
      const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (r && typeof r === "object") out.push({ ...r, session: r.session ?? f.slice(0, -5) });
    } catch {
      /* half-gone or not ours: skip it */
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
    account = claudeAccount(env),
  }: { now?: number; env?: NodeJS.ProcessEnv; account?: string | null } = {},
) {
  const mine = (dir ? readReadings(dir) : []).filter((r) => (r.account ?? null) === account);
  return mergeReadings(mine, { now, staleMs: staleMsOf(env) });
}

/** The account a Codex run's readings are under: `codex:` and ENV's Codex home. */
export function codexAccount(env: NodeJS.ProcessEnv = process.env) {
  return `codex:${codexHome(env)}`;
}

/** Whether ACCOUNT (a reading's `account`) is a Codex run's (codexAccount's form), never a Claude one's. */
export function isCodexAccount(account: unknown): account is string {
  return typeof account === "string" && account.startsWith("codex:");
}

/**
 * Write Codex run SESSION's reading from LIMITS (as the Codex adapter gives them) in DIR, as the
 * status line writes a Claude session's (changedAt kept while a figure is restated), under
 * codexAccount(ENV). Nothing written (null) when LIMITS has no window. Throws on a bad
 * name or an unwritable folder.
 */
export function writeCodexReading(
  dir: string,
  {
    session,
    pid = null,
    limits,
    now = Date.now(),
    env = process.env,
  }: { session: string; pid?: number | null; limits: CodexLimits; now?: number; env?: NodeJS.ProcessEnv },
) {
  if (!NAME_OK.test(session)) throw new Error(`usage: a bad session name ${session}`);
  const windows: Partial<Record<WindowName, InputWindow>> = {};
  for (const name of ["fiveHour", "sevenDay"] as const) {
    const w = windowOf(limits[name], name);
    if (w) windows[name] = w;
  }
  if (!Object.keys(windows).length) return null;
  const account = codexAccount(env);
  return updateRecord(join(dir, `${session}.json`), (current: Reading | null) =>
    nextReading(current, { sessionId: null, windows }, { session, pid, now, account }),
  );
}

/**
 * Mark SESSION stalled (the dispatcher's stop, or a StopFailure). RESETS_AT null takes the
 * last reading's, of ACCOUNT's readings. A current reading under another account than
 * ACCOUNT is dropped, not kept beside the stall. Throws on a bad name or an unwritable folder.
 * OPTS' account: the session's (null: the default).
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
  }: {
    error?: string;
    resetsAt?: number | null;
    pid?: number | null;
    now?: number;
    account?: string | null;
  } = {},
) {
  if (!NAME_OK.test(session)) throw new Error(`usage: a bad session name ${session}`);
  const reset =
    resetsAt ??
    resetFromReadings(
      readReadings(dir).filter((r) => sameAccount(r, account)),
      now,
    );
  return updateRecord(join(dir, `${session}.json`), (current: Reading | null) => {
    const mine = sameAccount(current, account) ? current : null;
    const next = stalledReading(mine, { error, resetsAt: reset, session, pid, now });
    if (account) next.account = account;
    return next;
  });
}

/** Clear SESSION's stall (a resume). */
export function clearStalled(dir: string, session: string) {
  if (!NAME_OK.test(session)) throw new Error(`usage: a bad session name ${session}`);
  return updateRecord(join(dir, `${session}.json`), (current: Reading | null) => {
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
 * The session's pid: RISA_SESSION_PID's; else a headless record's by sessionPidFor (false:
 * the input isn't that session's, write nothing); else null (unknown, as ever).
 */
const pidOf = (env: NodeJS.ProcessEnv, session: string, input: unknown): number | null | false => {
  const n = Number(env.RISA_SESSION_PID);
  if (env.RISA_SESSION_PID) return Number.isInteger(n) && n > 0 ? n : null;
  const record: (NonNullable<ReturnType<typeof readRecord>> & { headless?: boolean | string }) | null =
    env.RISA_SESSIONS_DIR ? readRecord(env.RISA_SESSIONS_DIR, session) : null;
  if (record?.headless !== true && record?.headless !== "true") return null;
  return sessionPidFor(env, record, input) ?? false;
};

/**
 * The status line: write this session's reading, return its text. Throws on anything
 * unwritable (the caller swallows it); bad input writes nothing.
 */
export function runStatusLine(raw: string, env: NodeJS.ProcessEnv = process.env, now: number = Date.now()) {
  const parsed = parseInput(raw);
  if (!parsed) return "";
  const dir = usageDirOf(env);
  const session = sessionOf(env, parsed.sessionId);
  const pid = dir && session ? pidOf(env, session, raw) : false;
  if (dir && session && pid !== false) {
    updateRecord(join(dir, `${session}.json`), (current: Reading | null) =>
      nextReading(current, parsed, { session, pid, now, account: claudeAccount(env) }),
    );
  }
  return ownLine(parsed);
}

/**
 * The StopFailure hook: on a rate limit, mark this session stalled; on a refused login or failed
 * billing, note it for the session's account (login-refusals.ts). Returns whether it did either.
 */
export function runStopFailure(raw: string, env: NodeJS.ProcessEnv = process.env, now: number = Date.now()) {
  const input = claudeInput(raw);
  const error = input?.error ?? "";
  const refused = REFUSALS.includes(error);
  if (!input || (error !== "rate_limit" && !refused)) return false;
  const dir = usageDirOf(env);
  const session = sessionOf(env, input.sessionId);
  if (!session || (!dir && !refused)) return false;
  const pid = pidOf(env, session, raw);
  if (pid === false) return false;
  if (refused) return noteLogin(env, claudeAccount(env), { refusedAt: now, error }) !== null;
  if (!dir) return false;
  markStalled(dir, session, {
    error: "rate_limit",
    resetsAt: resetFromInput(raw, now),
    pid,
    now,
    account: claudeAccount(env),
  });
  return true;
}

const readStdin = () => {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
};

/** The command line: the hooks', status's and `usage`'s. */
export function main(args: string[]): void {
  const [cmd = "", ...rest] = args;
  const now = Date.now();
  if (cmd === "statusline" || cmd === "stop-failure") {
    // A status line or hook: never fails, never says anything a session depends on.
    try {
      const raw = readStdin();
      if (cmd === "statusline") {
        const line = runStatusLine(raw, process.env, now);
        if (line) process.stdout.write(`${line}\n`);
      } else runStopFailure(raw, process.env, now);
    } catch {
      /* watching never hurts the work */
    }
    process.exit(0);
  }
  const staleMs = staleMsOf();
  const u = readUsage(usageDirOf(), { now });
  if (cmd === "status") process.stdout.write(`${statusLine(u, { now, staleMs })}\n`);
  else if (cmd === "--json" || rest.includes("--json"))
    process.stdout.write(`${JSON.stringify(u, null, 2)}\n`);
  else if (cmd === "") process.stdout.write(report(u, { now, staleMs }));
  else {
    console.error(
      `usage: ${toolCmd.prd} usage [--json]   (usage.mjs statusline|stop-failure|status: the hooks' and status's)`,
    );
    process.exit(2);
  }
}

if (isMain(import.meta.url)) main(process.argv.slice(2));
