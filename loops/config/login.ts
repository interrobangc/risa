// The login reader (RISA-4269): whether a Claude account, or Codex, is logged in, and what logs
// it in. Read by the state tender (fleet/state-accounts.ts), the dispatcher
// (dispatch/login-check.ts) and a headless launch (loginRefusal).
//
// - A Claude login: `claude auth status --json` run with CLAUDE_CONFIG_DIR set to the account's
//   folder (unset for Claude Code's default, `~/.claude`: set to it, the status reads logged
//   out), with a 10 s limit. Asked again when the folder's `.claude.json` changes, or after
//   LOGIN_TTL_MS; a failed, slow or unparsable call keeps the last answer (all nulls with none).
// - The fingerprint: the first 16 hex of SHA-256 over the lower-cased email, a newline and
//   the organisation id; null when either is missing (logged out). The email itself is
//   never returned, kept or logged.
// - Codex's: `codex login status`, the same way, asked again when its auth.json changes.
// Only a clear "logged out" is one: null (unknown) never holds or refuses anything.
//
// Env: RISA_LOGIN_CHECK=off turns the dispatcher's check and the launch's off (the tests' env).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import { codexHome } from "../cost/codex-log.ts";
import { CODEX, accountKey, claudeBin, claudeEnvPrefix, claudeState, shWord } from "./host.ts";

/** How long a login answer holds while its `.claude.json` doesn't change. */
export const LOGIN_TTL_MS = 5 * 60_000;
/** The time limit on one `claude auth status` call. */
export const LOGIN_LIMIT_MS = 10_000;

export type Login = { loggedIn: boolean | null; fingerprint: string | null; plan: string | null };
export type Account = { name: string; dir: string };
export type Run = (opts: { env: Env; limitMs: number }) => string;
type Env = Record<string, string | undefined>;

const UNKNOWN: Login = Object.freeze({ loggedIn: null, fingerprint: null, plan: null });

const text = (v: unknown) => (typeof v === "string" && v ? v : null);

/** The login's fingerprint: 16 hex of SHA-256 over "email\norgId"; null when either is missing. Pure. */
export function fingerprintOf({ email, orgId }: { email?: unknown; orgId?: unknown } = {}) {
  const e = text(email);
  const o = text(orgId);
  if (!e || !o) return null;
  return createHash("sha256").update(`${e.toLowerCase()}\n${o}`).digest("hex").slice(0, 16);
}

/** `claude auth status --json`'s output as a login, or null when it isn't one. Pure. */
export function parseLogin(out: string) {
  let j;
  try {
    j = JSON.parse(out);
  } catch {
    // fallback: not a status (an older claude, an error line): unknown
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
function accountEnv(account: Account, env: Env) {
  const built = { ...env };
  const key = accountKey(account.dir, env);
  if (key) built.CLAUDE_CONFIG_DIR = key;
  else delete built.CLAUDE_CONFIG_DIR;
  return built;
}

/** ACCOUNT's `.claude.json` modification time, null when it is missing. */
function stateTime(account: Account, env: Env) {
  try {
    return statSync(claudeState(accountEnv(account, env))).mtimeMs;
  } catch {
    // fallback: no state file yet: the status is asked by age alone
    return null;
  }
}

/** The real `claude auth status --json`: its output, even on a non-zero exit; throws on a failed start or the limit. */
export const runClaude: Run = ({ env, limitMs }) => {
  const r = spawnSync(claudeBin(env as NodeJS.ProcessEnv), ["auth", "status", "--json"], {
    env: env as NodeJS.ProcessEnv,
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
 */
export function loginOf(
  account: Account,
  {
    run = runClaude,
    cache = new Map(),
    now = Date.now(),
    env = process.env,
  }: {
    run?: Run;
    cache?: Map<string, { login: Login; mtime: number | null; at: number }>;
    now?: number;
    env?: Env;
  } = {},
): Login {
  const built = accountEnv(account, env);
  const id = accountKey(account.dir, env) ?? "~/.claude";
  const mtime = stateTime(account, env);
  const hit = cache.get(id);
  if (hit && hit.mtime === mtime && now - hit.at < LOGIN_TTL_MS) return { ...hit.login };
  let login: Login | null;
  try {
    login = parseLogin(String(run({ env: built, limitMs: LOGIN_LIMIT_MS })));
  } catch {
    // fallback: a failed or slow call keeps the last answer, or unknown
    login = null;
  }
  const kept = login ?? hit?.login ?? UNKNOWN;
  cache.set(id, { login: kept, mtime, at: now });
  return { ...kept };
}

/** Whether RISA_LOGIN_CHECK turns the login checks off. */
export const loginCheckOff = (env: Env) => env.RISA_LOGIN_CHECK === "off";

/** `codex login status`'s outcome: true logged in, false logged out, null neither (no codex, an odd answer). Pure. */
export function parseCodexLogin({ status, out }: { status: number | null; out: string }): boolean | null {
  if (/^not logged in/im.test(out)) return false;
  return status === 0 && /^logged in/im.test(out) ? true : null;
}

export type CodexRun = (opts: { env: Env; limitMs: number }) => { status: number | null; out: string };

/** The real `codex login status` (it answers on stderr). */
export const runCodex: CodexRun = ({ env, limitMs }) => {
  const r = spawnSync(CODEX, ["login", "status"], {
    env: env as NodeJS.ProcessEnv,
    encoding: "utf8",
    timeout: limitMs,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { status: r.error ? null : r.status, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
};

/** Whether ENV's Codex is logged in, cached as loginOf's answers are. */
export function codexLoginOf({
  run = runCodex,
  cache = new Map(),
  now = Date.now(),
  env = process.env,
}: {
  run?: CodexRun;
  cache?: Map<string, { loggedIn: boolean | null; mtime: number | null; at: number }>;
  now?: number;
  env?: Env;
} = {}): boolean | null {
  const home = codexHome(env as NodeJS.ProcessEnv);
  let mtime: number | null = null;
  try {
    mtime = statSync(join(home, "auth.json")).mtimeMs;
  } catch {
    // fallback: no auth.json (logged out, or a keyring login): the status says which
  }
  const hit = cache.get(home);
  if (hit && hit.mtime === mtime && now - hit.at < LOGIN_TTL_MS) return hit.loggedIn;
  const loggedIn = parseCodexLogin(run({ env, limitMs: LOGIN_LIMIT_MS })) ?? hit?.loggedIn ?? null;
  cache.set(home, { loggedIn, mtime, at: now });
  return loggedIn;
}

/** The shell line that logs a Claude account in: DIR its folder, null or `~/.claude` the default. */
export const claudeLoginLine = (dir: string | null, env: Env = process.env) =>
  `${claudeEnvPrefix({ dir: accountKey(dir, env), from: "" })}claude auth login`;

/** The shell line that logs ENV's Codex in. */
export const codexLoginLine = (env: Env = process.env) =>
  `${env.CODEX_HOME ? `CODEX_HOME=${shWord(env.CODEX_HOME)} ` : ""}codex login`;

/**
 * Why a session must not start on CLI (`claude` or `codex`) under ENV, naming the line that logs
 * it in: its account is logged out. Null: logged in, unknown, or the check is off. DIR: the
 * Claude config folder it opens on.
 */
export function loginRefusal(
  cli: string,
  {
    env = process.env,
    dir = env.CLAUDE_CONFIG_DIR ?? null,
    run,
    runCodex: codex,
  }: { env?: Env; dir?: string | null; run?: Run; runCodex?: CodexRun } = {},
): string | null {
  if (loginCheckOff(env)) return null;
  if (cli === CODEX)
    return codexLoginOf({ env, run: codex }) === false
      ? `Codex is logged out, nothing started; log in: ${codexLoginLine(env)}`
      : null;
  const account = { name: "", dir: dir || "~/.claude" };
  return loginOf(account, { env, run }).loggedIn === false
    ? `the Claude account ${dir || "~/.claude"} is logged out, nothing started; log in: ${claudeLoginLine(dir, env)}`
    : null;
}
