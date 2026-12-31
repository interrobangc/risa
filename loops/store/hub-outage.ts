// The hub outage check and its notice (fleet-state-3-2, RISA-1460): the only code that reads
// or writes the outage state and the per-session marks beside it.
//
//   ~/.risa/hub-outage.json        { failures, since, lastCheck, raisedAt } (ISO times or null)
//   ~/.risa/hub-outage-seen/<s>    one file per session (encodeURIComponent of its name),
//                                  holding the start time of the outage it was shown
//
// check({ env, now, probe }): with no hub configured, nothing (no probe, no file). With the
// last check under SPACING_MS old, the recorded state, nothing probed. With it over STALE_MS
// old the count starts over first. Else one probe: HubDown adds a failure (the RAISE_AT-th in
// a row raises the notice); any answer, HubOld included, clears the count, the notice and the
// marks folder; any other error is no answer: the count stays. Returns { state, raised, cleared }: raised and cleared only on the call that
// changed it.
// line({ env, now }): the notice's text, or null (no hub, no file, under RAISE_AT failures,
// or a last check over STALE_MS old).
// gateLine({ env, now, session }): the line once per session per outage, else null; with no
// session the line, nothing marked. A mark that can't be read or written shows the line.
//
// downSince({ env, now }): when the shown outage began, or null.
// hubReading({ env, now }): the incident record's (dispatch/incident.ts) reading of the hub: down since when, up, or
// unknown, as after a single failed check or with none lately. Otherwise nothing reads this state to decide what
// to do: it is a notice only. Imports no package.
import { mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HubDown, HubOld } from "./hub-db.ts";
import { cacheDir, hubConfigured, hubEnv } from "./live-backend.ts";
import { hubCallNow } from "./tick-hub.ts";

/** The state file and the marks folder, in the cache folder. */
export const OUTAGE_FILE = "hub-outage.json";
export const SEEN_DIR = "hub-outage-seen";
/** At most one probe this often per machine. */
export const SPACING_MS = 45_000;
/** Failures in a row that raise the notice. */
export const RAISE_AT = 2;
/** A state whose last check is older than this is not shown, and its count starts over. */
export const STALE_MS = 15 * 60_000;
/** The probe's limit. */
export const PROBE_TIMEOUT_MS = 5_000;
/** The probe reads one project's claims; no project is named this, so it reads none. */
const PROBE_PROJECT = "-hub-outage-probe";

const EMPTY = Object.freeze({ failures: 0, since: null, lastCheck: null, raisedAt: null });

const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");

export { hubConfigured };

/** The state file's path. */
export const outageFile = (env: NodeJS.ProcessEnv = process.env) => join(cacheDir(env), OUTAGE_FILE);
/** The marks folder's path. */
export const seenDir = (env: NodeJS.ProcessEnv = process.env) => join(cacheDir(env), SEEN_DIR);

/** The recorded state; a missing or broken file is the empty state. */
function readState(env: NodeJS.ProcessEnv): {
  failures: number;
  since: string | null;
  lastCheck: string | null;
  raisedAt: string | null;
} {
  try {
    const raw = JSON.parse(readFileSync(outageFile(env), "utf8"));
    if (!raw || typeof raw !== "object") return { ...EMPTY };
    return {
      failures: Number.isInteger(raw.failures) && raw.failures > 0 ? raw.failures : 0,
      since: typeof raw.since === "string" ? raw.since : null,
      lastCheck: typeof raw.lastCheck === "string" ? raw.lastCheck : null,
      raisedAt: typeof raw.raisedAt === "string" ? raw.raisedAt : null,
    };
  } catch {
    return { ...EMPTY };
  }
}

/** Write the state whole: a temp file renamed over it. */
function writeState(env: NodeJS.ProcessEnv, state: ReturnType<typeof readState>) {
  const file = outageFile(env);
  mkdirSync(cacheDir(env), { recursive: true });
  const tmp = `${file}.${process.pid}-${Math.random().toString(36).slice(2)}`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  try {
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // fallback: the temp file is gone already; the rename's error is thrown next
    }
    throw e;
  }
}

/** How long ago STATE's last check was, in ms (no check: Infinity). */
const ageOf = (state: ReturnType<typeof readState>, now: number) => {
  const t = state.lastCheck ? Date.parse(state.lastCheck) : NaN;
  return Number.isNaN(t) ? Infinity : now - t;
};

/** The default probe: one read-only hub call, made directly, with the probe's limit. */
const defaultProbe = (env: NodeJS.ProcessEnv) => () =>
  hubCallNow("claims.list", { project: PROBE_PROJECT }, { env: hubEnv(env), timeoutMs: PROBE_TIMEOUT_MS });

/** Whether E is a failure to reach the hub. */
const isDown = (e: unknown) => e instanceof HubDown || (e as any)?.name === "HubDown";
/** Whether E is the hub's answer that it is too old: an answer all the same. */
const isOld = (e: unknown) => e instanceof HubOld || (e as any)?.name === "HubOld";

/** Probe the hub at most once per SPACING_MS and record the result. */
export function check({
  env = process.env,
  now = Date.now(),
  probe,
}: { env?: NodeJS.ProcessEnv; now?: number; probe?: () => any } = {}): {
  state: ReturnType<typeof readState> | null;
  raised: boolean;
  cleared: boolean;
} {
  if (!hubConfigured(env)) return { state: null, raised: false, cleared: false };
  let state = readState(env);
  const age = ageOf(state, now);
  if (age >= 0 && age < SPACING_MS) return { state, raised: false, cleared: false };
  if (age > STALE_MS) state = { ...EMPTY };
  let result: "answer" | "down" | "other" = "answer";
  try {
    (probe ?? defaultProbe(env))();
  } catch (e) {
    result = isDown(e) ? "down" : isOld(e) ? "answer" : "other";
  }
  const at = iso(now);
  let raised = false;
  let cleared = false;
  if (result === "other") {
    // No answer and no failure to reach the hub (a crashed probe child): the count stays.
    state = { ...state, lastCheck: at };
  } else if (result === "down") {
    const failures = state.failures + 1;
    const since = state.failures > 0 && state.since ? state.since : at;
    let raisedAt = state.raisedAt;
    if (failures >= RAISE_AT && !raisedAt) {
      raisedAt = at;
      raised = true;
    }
    state = { failures, since, lastCheck: at, raisedAt };
  } else {
    cleared = Boolean(state.raisedAt);
    state = { ...EMPTY, lastCheck: at };
    rmSync(seenDir(env), { recursive: true, force: true });
  }
  writeState(env, state);
  return { state, raised, cleared };
}

/** The shown outage, { text, since }, or null. */
function shown(env: NodeJS.ProcessEnv, now: number) {
  if (!hubConfigured(env)) return null;
  const state = readState(env);
  if (state.failures < RAISE_AT || !state.since) return null;
  if (ageOf(state, now) > STALE_MS) return null;
  return {
    text: `HUB DOWN since ${state.since}: starts and landings wait; what is sent to the hub queues on this machine until it is back (risa db status)`,
    since: state.since,
  };
}

/** When the shown outage began (ms), or null: the incident record's hub reading (RISA-4351). */
export function downSince({
  env = process.env,
  now = Date.now(),
}: { env?: NodeJS.ProcessEnv; now?: number } = {}): number | null {
  const s = shown(env, now);
  const t = s ? Date.parse(s.since) : NaN;
  return Number.isNaN(t) ? null : t;
}

/** The notice's text, or null. */
export function line({
  env = process.env,
  now = Date.now(),
}: { env?: NodeJS.ProcessEnv; now?: number } = {}): string | null {
  return shown(env, now)?.text ?? null;
}

/** The notice's text once per SESSION per outage, else null; with no session, the text. */
export function gateLine({
  env = process.env,
  now = Date.now(),
  session = null,
}: { env?: NodeJS.ProcessEnv; now?: number; session?: string | null } = {}): string | null {
  const s = shown(env, now);
  if (!s) return null;
  if (!session) return s.text;
  const file = join(seenDir(env), encodeURIComponent(session));
  try {
    if (readFileSync(file, "utf8").trim() === s.since) return null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(`hub-outage: couldn't read the seen mark: ${(e as Error).message}`);
    } else {
      // fallback: no mark yet, not shown yet
    }
  }
  try {
    mkdirSync(seenDir(env), { recursive: true });
    writeFileSync(file, `${s.since}\n`);
  } catch (e) {
    console.error(`hub-outage: couldn't write the seen mark: ${(e as Error).message}`);
  }
  return s.text;
}

/** The hub as last checked. With none configured there is none to be down: up. */
export function hubReading({
  env = process.env,
  now = Date.now(),
}: { env?: NodeJS.ProcessEnv; now?: number } = {}):
  { state: "up" | "unknown" } | { state: "down"; since: number } {
  if (!hubConfigured(env)) return { state: "up" };
  const since = downSince({ env, now });
  if (since !== null) return { state: "down", since };
  const last = readState(env);
  return { state: last.failures === 0 && ageOf(last, now) <= STALE_MS ? "up" : "unknown" };
}
