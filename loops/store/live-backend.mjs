// The switch (fleet-state, RISA-1325): which backend holds each kind of fleet state, git
// (the inbox store's files, as before) or the hub's database, and the claims' degraded mode.
//
//   fleet-live.json (in the inbox store): { v: 1, kinds: ["claims"] }
//
// liveBackend(store, kind) reads the marker from the store's last fetched copy (no fetch):
// absent, unreadable or not naming KIND is "git"; naming it is "hub". `risa db cutover`
// writes it (markerText); FIRST_MARKER_RELEASE is the first release that reads it, so a
// cutover waits until every project pins one at least that new.
//
// On "hub" the claims go through hubCall (loops/store/hub.mjs), each call through viaHub, which
// keeps a small state file under this machine's ~/.risa: one line is logged per change
// between reachable and not, and for QUIET_MS after a HubDown a call answers degraded
// without running the hub call, so a dispatcher tick doesn't wait on a dead hub each time.
// A good claims list is saved there too (saveClaims); a degraded read returns this
// machine's own claims from it (cachedOwnClaims). The folder is injectable (`dir`).
// The messages' outbox (loops/asks/outbox.mjs) drains through viaHub too, its lines naming
// `messages` (the `kind` option); the state file and its quiet period are shared. hubQuiet
// reads that state for a best-effort call that must never write it (the store's wake-up).
//
// Imports no package: hub.mjs loads the database client only inside a call's child.
import { readFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { join } from "node:path";
import { HubDown, HubOld } from "./hub-db.mjs";
import { hubCall } from "./hub.mjs";
import { HUB_VAR, MACHINE_DIR, hubUrlOf, loadMachineConfig } from "../config/machine.mjs";

/** The marker's store name. */
export const MARKER_FILE = "fleet-live.json";
/** The marker's format version. */
export const MARKER_V = 1;
/** The first release that reads the marker. */
export const FIRST_MARKER_RELEASE = "0.6.0";
/** After a HubDown, calls answer degraded without trying the hub for this long. */
export const QUIET_MS = 30_000;
/** The claims cache and the hub state file, in the cache folder. */
export const CLAIMS_CACHE = "fleet-claims-cache.json";
export const HUB_STATE = "fleet-hub-state.json";

/**
 * The marker's value; an absent file (null) is no kinds. Throws when the text isn't
 * `{ v: 1, kinds: [string…] }`.
 * @param {string | null | undefined} text
 * @returns {{ v: 1, kinds: string[] }}
 */
export function parseMarker(text) {
  if (text === null || text === undefined) return { v: MARKER_V, kinds: [] };
  const raw = JSON.parse(text);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new Error(`${MARKER_FILE}: must hold one JSON object`);
  if (raw.v !== MARKER_V)
    throw new Error(
      `${MARKER_FILE}: version ${JSON.stringify(raw.v)}, and this release reads v: ${MARKER_V}`,
    );
  if (!Array.isArray(raw.kinds) || raw.kinds.some((k) => typeof k !== "string"))
    throw new Error(`${MARKER_FILE}: its kinds must be a list of names`);
  return { v: MARKER_V, kinds: raw.kinds };
}

/** The marker's text for KINDS (sorted, once each). @param {string[]} kinds */
export const markerText = (kinds) =>
  `${JSON.stringify({ v: MARKER_V, kinds: [...new Set(kinds)].sort() }, null, 2)}\n`;

/**
 * Where KIND lives: "hub" when the store's last fetched marker names it, else "git" (no
 * marker, one that can't be read, or a store that can't be read).
 * @param {{ read?: (file: string, opts?: { fetch?: boolean }) => string | null }} store
 * @param {string} kind
 * @returns {"git" | "hub"}
 */
export function liveBackend(store, kind) {
  try {
    if (typeof store?.read !== "function") return "git";
    return backendIn(store.read(MARKER_FILE, { fetch: false }), kind);
  } catch {
    return "git";
  }
}

/**
 * liveBackend over the marker's TEXT already read (null: none): "hub" when it names KIND,
 * else "git" (one that can't be read too).
 * @param {string | null | undefined} text @param {string} kind @returns {"git" | "hub"}
 */
export function backendIn(text, kind) {
  try {
    return parseMarker(text ?? null).kinds.includes(kind) ? "hub" : "git";
  } catch {
    // fallback: a marker that can't be parsed names no hub kind, as liveBackend reads it
    return "git";
  }
}

// ---- the cache folder --------------------------------------------------------

/** The account's own home folder (the password database's, whatever HOME says), or null. */
function accountHome() {
  try {
    return userInfo().homedir || null;
  } catch {
    // fallback: an account the password database doesn't name has no home to protect
    return null;
  }
}

/**
 * This machine's ~/.risa (the outbox, the hub outage state and its marks, the claims cache).
 * Under a test (RISA_TEST_HOME, set by test-env.mjs hermeticEnv) with HOME still the account's
 * own, the test run's temp home's instead, so no test's send or outage mark reaches the
 * machine's ~/.risa (RISA-1863, RISA-2220); a test that sets its own HOME keeps it.
 * @param {NodeJS.ProcessEnv} [env]
 */
export const cacheDir = (env = process.env) => {
  const home = env.HOME || homedir();
  if (env.RISA_TEST_HOME && home === accountHome()) return join(env.RISA_TEST_HOME, MACHINE_DIR);
  return join(home, MACHINE_DIR);
};

/** This machine's name, as home.mjs machineName gives it. @param {NodeJS.ProcessEnv} [env] */
export const thisMachine = (env = process.env) =>
  env.RISA_MACHINE_NAME || hostname().split(".")[0] || "unknown";

const readJson = (/** @type {string} */ file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** Write FILE whole (a temp file renamed over it); a failure is ignored: a cache. */
const writeJson = (/** @type {string} */ file, /** @type {unknown} */ value) => {
  try {
    mkdirSync(join(file, ".."), { recursive: true });
    const tmp = `${file}.${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
    renameSync(tmp, file);
  } catch {
    // A cache that can't be written is only a colder degraded read.
  }
};

/**
 * Save a good claims list from the hub.
 * @param {{ v: number, claims: any[] }} claims @param {{ dir?: string }} [opts]
 */
export function saveClaims(claims, { dir = cacheDir() } = {}) {
  writeJson(join(dir, CLAIMS_CACHE), claims);
}

/**
 * MACHINE's own claims from the last saved list (none saved: none), as a claims value.
 * @param {string} machine @param {{ dir?: string }} [opts]
 * @returns {{ v: 1, claims: any[] }}
 */
export function cachedOwnClaims(machine, { dir = cacheDir() } = {}) {
  const raw = readJson(join(dir, CLAIMS_CACHE));
  const claims = Array.isArray(raw?.claims) ? raw.claims : [];
  return { v: 1, claims: claims.filter((c) => c?.machine === machine) };
}

// ---- the hub, degraded -------------------------------------------------------

/**
 * ENV with RISA_HUB_URL set from the machine config's `hub.url` when the variable isn't.
 * @param {NodeJS.ProcessEnv} env
 */
export function hubEnv(env = process.env) {
  if (env[HUB_VAR] !== undefined) return env;
  let url;
  try {
    url = hubUrlOf(loadMachineConfig({ env }), env);
  } catch {
    url = null;
  }
  return { ...env, [HUB_VAR]: url ?? "" };
}

/**
 * The hub call the claims make by default: hubCall with the machine's hub URL.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {(op: string, args?: any) => any}
 */
export const defaultHub =
  (env = process.env) =>
  (op, args) =>
    hubCall(op, args, { env: hubEnv(env) });

/** The default logger: one line to stderr, the dispatcher's log when it runs as one. */
export const defaultLog = (/** @type {string} */ line) => void process.stderr.write(`${line}\n`);

/**
 * Whether the shared hub state in DIR says down (viaHub's last answer was HubDown or
 * HubOld, and no call has answered since). Only reads: a best-effort caller (the store's
 * wake-up) skips its call on it and never writes the state itself.
 * @param {{ dir?: string }} [opts]
 */
export const hubQuiet = ({ dir = cacheDir() } = {}) => readJson(join(dir, HUB_STATE))?.down === true;

/** Whether STATE (the state file's content) is in the quiet period of a HubDown. */
const quietState = (/** @type {any} */ state, /** @type {number} */ now) =>
  Boolean(state?.down) && state.why === "HubDown" && now - Number(state.at) < QUIET_MS;

/**
 * Whether the shared hub state in DIR is in viaHub's quiet period (under QUIET_MS since the
 * last HubDown). Only reads: for a caller with its own time limit, which skips its call in
 * one and never records one (messages.mjs, a hook's call).
 * @param {{ dir?: string, now?: number }} [opts]
 */
export const inQuietPeriod = ({ dir = cacheDir(), now = Date.now() } = {}) =>
  quietState(readJson(join(dir, HUB_STATE)), now);

/** Whether E says the hub can't serve: HubDown or HubOld. @param {unknown} e */
export const unserved = (e) =>
  e instanceof HubDown || e instanceof HubOld || ["HubDown", "HubOld"].includes(/** @type {any} */ (e)?.name);

/** viaHub's line endings, by kind: down, and back. */
const LINES = {
  claims: {
    down: "no claim is written, and this machine reads only its own cached claims until it's back",
    back: "the claims are written to it again",
  },
  messages: {
    down: "messages sent from this machine wait in its outbox until it's back",
    back: "the outbox is sent to it again",
  },
  answers: {
    down: "no answer is filed or applied until it's back",
    back: "the answers are filed and applied again",
  },
  other: { down: "nothing is written to it until it's back", back: "the <kind> are written to it again" },
};
const linesOf = (/** @type {string} */ kind) => (Object.hasOwn(LINES, kind) ? LINES[kind] : LINES.other);

/**
 * CALL on the hub, minding the state file in DIR: { down: false, result } when it answers,
 * { down: true } on HubDown or HubOld (one line logged when the hub was reachable before),
 * and { down: true } without running CALL within QUIET_MS of the last HubDown. A line is
 * logged when it answers again. Any other error is thrown. The lines name KIND (default
 * claims); the state, and so the quiet period, is shared by every kind. A CALL that returns
 * a promise (a hub call run in this process, as the watcher's tests make) gets a promise of
 * the same answer. CHANGE ("down" or "back") is set when the call logged its line: the
 * hub's state changed (RISA-2879).
 * @template T
 * @param {() => T} call
 * @param {{ log?: (line: string) => void, dir?: string, now?: number, kind?: string }} [opts]
 * @returns {{ down: false, result: T, change?: "back" } | { down: true, change?: "down" }}
 */
export function viaHub(call, { log = defaultLog, dir = cacheDir(), now = Date.now(), kind = "claims" } = {}) {
  const file = join(dir, HUB_STATE);
  const state = readJson(file) ?? {};
  if (quietState(state, now)) return { down: true };
  const failed = (/** @type {unknown} */ e) => {
    if (!unserved(e)) throw e;
    const why = /** @type {any} */ (e).name;
    const message = e instanceof Error ? e.message : String(e);
    writeJson(file, { down: true, why, at: now, message });
    if (state.down) return /** @type {{ down: true }} */ ({ down: true });
    log(`fleet: the hub can't serve the ${kind} (${message}): ${linesOf(kind).down}`);
    return /** @type {{ down: true, change: "down" }} */ ({ down: true, change: "down" });
  };
  const answered = (/** @type {T} */ result) => {
    if (!state.down) return /** @type {{ down: false, result: T }} */ ({ down: false, result });
    log(`fleet: the hub is back: ${linesOf(kind).back.replace("<kind>", kind)}`);
    writeJson(file, { down: false, at: now });
    return /** @type {{ down: false, result: T, change: "back" }} */ ({
      down: false,
      result,
      change: "back",
    });
  };
  let result;
  try {
    result = call();
  } catch (e) {
    return failed(e);
  }
  if (typeof (/** @type {any} */ (result)?.then) === "function")
    return /** @type {any} */ (Promise.resolve(result).then(answered, failed));
  return answered(result);
}
