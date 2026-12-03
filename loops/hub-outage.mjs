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
// marks folder. Returns { state, raised, cleared }: raised and cleared only on the call that
// changed it.
// line({ env, now }): the notice's text, or null (no hub, no file, under RAISE_AT failures,
// or a last check over STALE_MS old).
// gateLine({ env, now, session }): the line once per session per outage, else null; with no
// session the line, nothing marked. A mark that can't be read or written shows the line.
//
// Nothing reads this state to decide what to do: it is a notice only. Imports no package.
import { mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HubDown } from "./hub-db.mjs";
import { hubCall } from "./hub.mjs";
import { cacheDir, hubEnv } from "./live-backend.mjs";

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

const iso = (/** @type {number} */ t) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");

/** Whether a hub is configured: RISA_HUB_URL, else the machine's hub.url. */
export const hubConfigured = (env = process.env) => Boolean(hubEnv(env).RISA_HUB_URL);

/** The state file's path. @param {NodeJS.ProcessEnv} [env] */
export const outageFile = (env = process.env) => join(cacheDir(env), OUTAGE_FILE);
/** The marks folder's path. @param {NodeJS.ProcessEnv} [env] */
export const seenDir = (env = process.env) => join(cacheDir(env), SEEN_DIR);

/**
 * The recorded state; a missing or broken file is the empty state.
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ failures: number, since: string | null, lastCheck: string | null, raisedAt: string | null }}
 */
function readState(env) {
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
function writeState(env, state) {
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
      /* gone already */
    }
    throw e;
  }
}

/** How long ago STATE's last check was, in ms (no check: Infinity). */
const ageOf = (state, now) => {
  const t = state.lastCheck ? Date.parse(state.lastCheck) : NaN;
  return Number.isNaN(t) ? Infinity : now - t;
};

/** The default probe: one read-only hub call, made directly, with the probe's limit. */
const defaultProbe = (env) => () =>
  hubCall("claims.list", { project: PROBE_PROJECT }, { env: hubEnv(env), timeoutMs: PROBE_TIMEOUT_MS });

/** Whether E is a failure to reach the hub. */
const isDown = (e) => e instanceof HubDown || /** @type {any} */ (e)?.name === "HubDown";

/**
 * Probe the hub at most once per SPACING_MS and record the result.
 * @param {{ env?: NodeJS.ProcessEnv, now?: number, probe?: () => any }} [opts]
 * @returns {{ state: ReturnType<typeof readState> | null, raised: boolean, cleared: boolean }}
 */
export function check({ env = process.env, now = Date.now(), probe } = {}) {
  if (!hubConfigured(env)) return { state: null, raised: false, cleared: false };
  let state = readState(env);
  const age = ageOf(state, now);
  if (age >= 0 && age < SPACING_MS) return { state, raised: false, cleared: false };
  if (age > STALE_MS) state = { ...EMPTY };
  let down = false;
  try {
    (probe ?? defaultProbe(env))();
  } catch (e) {
    down = isDown(e);
  }
  const at = iso(now);
  let raised = false;
  let cleared = false;
  if (down) {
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
function shown(env, now) {
  if (!hubConfigured(env)) return null;
  const state = readState(env);
  if (state.failures < RAISE_AT || !state.since) return null;
  if (ageOf(state, now) > STALE_MS) return null;
  return {
    text: `HUB DOWN since ${state.since}: starts and landings wait; what is sent to the hub queues on this machine until it is back (risa db status)`,
    since: state.since,
  };
}

/**
 * The notice's text, or null.
 * @param {{ env?: NodeJS.ProcessEnv, now?: number }} [opts]
 * @returns {string | null}
 */
export function line({ env = process.env, now = Date.now() } = {}) {
  return shown(env, now)?.text ?? null;
}

/**
 * The notice's text once per SESSION per outage, else null; with no session, the text.
 * @param {{ env?: NodeJS.ProcessEnv, now?: number, session?: string | null }} [opts]
 * @returns {string | null}
 */
export function gateLine({ env = process.env, now = Date.now(), session = null } = {}) {
  const s = shown(env, now);
  if (!s) return null;
  if (!session) return s.text;
  const file = join(seenDir(env), encodeURIComponent(session));
  try {
    if (readFileSync(file, "utf8").trim() === s.since) return null;
  } catch {
    /* no mark, or none readable: shown */
  }
  try {
    mkdirSync(seenDir(env), { recursive: true });
    writeFileSync(file, `${s.since}\n`);
  } catch {
    /* unmarked: shown again next time */
  }
  return s.text;
}
