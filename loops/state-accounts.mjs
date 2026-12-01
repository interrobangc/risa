// The account reader (state-tender): one `account` fact per account the machine config
// lists, for the state tender to publish. Pure over injected readers: the `claude`
// command (`run`), the clock (`now`), the environment (`env`) and a cache the caller keeps.
//
// - The login: `claude auth status --json` run with CLAUDE_CONFIG_DIR set to the account's
//   folder (unset for Claude Code's default, `~/.claude`), with a 10 s limit. Asked again
//   when the folder's `.claude.json` changes, or after LOGIN_TTL_MS; a failed, slow or
//   unparsable call keeps the last answer (all nulls with none) and never stops a scan.
// - The fingerprint: the first 16 hex of SHA-256 over the lower-cased email, a newline and
//   the organisation id; null when either is missing (logged out). The email itself is
//   never returned, kept or logged.
// - The usage: every configured repo's readings (`<main checkout>/.loops/.usage`), merged
//   for the account by usage.mjs mergeReadings, as the dispatcher merges them. `readAt` is
//   the newest reading's time for the account even when the merge calls it stale.
// - The headroom: the plan's drain line (drain.mjs drainLineFor(planOf)) less the higher of
//   the two windows' percents; null when both are unknown.
//
// The fact (the PRD's shape; every field present, null when unknown):
//   { name, fingerprint, loggedIn, plan, fiveHour, sevenDay, stalledUntil, readAt,
//     headroom, sessions }
//   fiveHour, sevenDay: { percent, resetsAt (ISO or null) } or null; plan: the plan as the
//   dispatcher reads it (planOf's key), else the login's subscription type; sessions: the
//   given session facts under the account's name.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import { drainLineFor, planOf } from "./drain.mjs";
import { accountKey, claudeState } from "./host.mjs";
import { accountsOf } from "./machine.mjs";
import { STALL_NO_RESET_MS, mergeReadings, readReadings, staleMsOf, timeOf } from "./usage.mjs";

/** How long a login answer holds while its `.claude.json` doesn't change. */
export const LOGIN_TTL_MS = 5 * 60_000;
/** The time limit on one `claude auth status` call. */
export const LOGIN_LIMIT_MS = 10_000;

/** @typedef {{ loggedIn: boolean | null, fingerprint: string | null, plan: string | null }} Login */
/** @typedef {{ name: string, dir: string }} Account */
/** @typedef {(opts: { env: Record<string, string | undefined>, limitMs: number }) => string} Run */

/** @type {Login} */
const UNKNOWN = Object.freeze({ loggedIn: null, fingerprint: null, plan: null });

const text = (/** @type {unknown} */ v) => (typeof v === "string" && v ? v : null);

/** The login's fingerprint: 16 hex of SHA-256 over "email\norgId"; null when either is missing. Pure. */
export function fingerprintOf(/** @type {{ email?: unknown, orgId?: unknown }} */ { email, orgId } = {}) {
  const e = text(email);
  const o = text(orgId);
  if (!e || !o) return null;
  return createHash("sha256").update(`${e.toLowerCase()}\n${o}`).digest("hex").slice(0, 16);
}

/** `claude auth status --json`'s output as a login, or null when it isn't one. Pure. */
export function parseLogin(/** @type {string} */ out) {
  let j;
  try {
    j = JSON.parse(out);
  } catch {
    return null;
  }
  if (!j || typeof j !== "object" || typeof j.loggedIn !== "boolean") return null;
  const loggedIn = j.loggedIn;
  return {
    loggedIn,
    fingerprint: loggedIn ? fingerprintOf({ email: j.email, orgId: j.orgId }) : null,
    plan: loggedIn ? (text(j.subscriptionType) ?? text(j.planTier)) : null,
  };
}

/** The environment `claude` runs with for ACCOUNT: its folder, or none for the default. */
function accountEnv(/** @type {Account} */ account, /** @type {Record<string, string | undefined>} */ env) {
  const built = { ...env };
  const key = accountKey(account.dir, env);
  if (key) built.CLAUDE_CONFIG_DIR = key;
  else delete built.CLAUDE_CONFIG_DIR;
  return built;
}

/**
 * The environment ACCOUNT's `.claude.json` is read with: its folder's, or the default
 * account's `~/.claude.json` from ENV's HOME (host.mjs claudeState takes the process's).
 */
function stateEnv(/** @type {Account} */ account, /** @type {Record<string, string | undefined>} */ env) {
  const built = accountEnv(account, env);
  if (!built.CLAUDE_CONFIG_DIR && !built.RISA_CLAUDE_CONFIG && env.HOME)
    built.RISA_CLAUDE_CONFIG = join(env.HOME, ".claude.json");
  return built;
}

/** ACCOUNT's `.claude.json` modification time, null when it is missing. */
function stateTime(/** @type {Account} */ account, /** @type {Record<string, string | undefined>} */ env) {
  try {
    return statSync(claudeState(stateEnv(account, env))).mtimeMs;
  } catch {
    return null;
  }
}

/** The real `claude auth status --json`: its output, even on a non-zero exit; throws on a failed start or the limit. @type {Run} */
export const runClaude = ({ env, limitMs }) => {
  const r = spawnSync("claude", ["auth", "status", "--json"], {
    env: /** @type {NodeJS.ProcessEnv} */ (env),
    encoding: "utf8",
    timeout: limitMs,
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (r.error) throw r.error;
  if (r.signal) throw new Error(`claude auth status stopped by ${r.signal}`);
  return r.stdout;
};

/**
 * ACCOUNT's login: asked of `claude` when CACHE has no answer, the folder's `.claude.json`
 * changed since, or the answer is LOGIN_TTL_MS old; a failed, slow or unparsable call
 * returns the cached answer (all nulls with none) and waits as long to ask again.
 * @param {Account} account
 * @param {{ run?: Run, cache?: Map<string, { login: Login, mtime: number | null, at: number }>,
 *   now?: number, env?: Record<string, string | undefined> }} [opts]
 * @returns {Login}
 */
export function loginOf(
  account,
  { run = runClaude, cache = new Map(), now = Date.now(), env = process.env } = {},
) {
  const built = accountEnv(account, env);
  const id = accountKey(account.dir, env) ?? "~/.claude";
  const mtime = stateTime(account, env);
  const hit = cache.get(id);
  if (hit && hit.mtime === mtime && now - hit.at < LOGIN_TTL_MS) return { ...hit.login };
  /** @type {Login | null} */
  let login;
  try {
    login = parseLogin(String(run({ env: built, limitMs: LOGIN_LIMIT_MS })));
  } catch {
    login = null;
  }
  const kept = login ?? hit?.login ?? UNKNOWN;
  cache.set(id, { login: kept, mtime, at: now });
  return { ...kept };
}

const iso = (/** @type {number | null} */ ms) => (ms === null ? null : new Date(ms).toISOString());

/** A merged window as the fact carries it. */
const windowFact = (/** @type {{ percent: number, resetsAt: number | null } | null} */ w) =>
  w ? { percent: w.percent, resetsAt: iso(w.resetsAt) } : null;

/** The newest time in READING (its own `at`, or any window's), null with none. */
function newestOf(/** @type {any} */ reading) {
  const times = [reading?.at, ...Object.values(reading?.windows ?? {}).map((w) => w?.at)]
    .map((t) => (t == null ? null : timeOf(t)))
    .filter((t) => t !== null);
  return times.length ? Math.max(...times) : null;
}

/** A repo entry's usage folder: `<main checkout>/.loops/.usage`. */
const usageFolder = (/** @type {string | { path: string }} */ repo) =>
  join(typeof repo === "string" ? repo : repo.path, ".loops", ".usage");

/**
 * One `account` fact per account in the machine config.
 * @param {{ machine: any, repos?: (string | { path: string })[], sessions?: any[], now?: number,
 *   run?: Run, cache?: Map<string, any>, env?: Record<string, string | undefined>,
 *   read?: (dir: string) => any[] }} opts
 *   repos: the main checkouts (or machine config entries) whose readings count, by
 *   default the machine config's; sessions: this machine's session facts (or
 *   `{ fact }` rows); read: a folder's readings (usage.mjs readReadings)
 */
export function scanAccounts({
  machine,
  repos = machine?.repos ?? [],
  sessions = [],
  now = Date.now(),
  run = runClaude,
  cache = new Map(),
  env = process.env,
  read = readReadings,
}) {
  const all = [...new Set(repos.map(usageFolder))].flatMap((d) => read(d));
  const staleMs = staleMsOf(env);
  return accountsOf(machine).map((/** @type {Account} */ a) => {
    const key = accountKey(a.dir, env);
    const mine = all.filter((r) => (r.account ?? null) === key);
    const merged = mergeReadings(mine, { now, staleMs });
    const times = mine.map(newestOf).filter((t) => t !== null);
    const stalls = merged.stalled.map((s) => s.resetsAt ?? (s.at === null ? null : s.at + STALL_NO_RESET_MS));
    const until = stalls.filter((t) => t !== null);
    const percents = [merged.fiveHour, merged.sevenDay].filter((w) => w !== null).map((w) => w.percent);
    const plan = planOf(a.dir, stateEnv(a, env));
    const login = loginOf(a, { run, cache, now, env });
    return {
      name: a.name,
      fingerprint: login.fingerprint,
      loggedIn: login.loggedIn,
      plan: plan?.key ?? login.plan,
      fiveHour: windowFact(merged.fiveHour),
      sevenDay: windowFact(merged.sevenDay),
      stalledUntil: until.length ? iso(Math.max(...until)) : null,
      readAt: times.length ? iso(Math.max(...times)) : null,
      headroom: percents.length ? drainLineFor(plan) - Math.max(...percents) : null,
      sessions: sessions.filter((s) => (s?.fact ?? s)?.account === a.name).length,
    };
  });
}
