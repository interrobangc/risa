// Whether a Claude account is logged in: `claude auth status --json` run with CLAUDE_CONFIG_DIR set
// to the account's folder (unset for Claude Code's default, `~/.claude`: set to it, the status reads
// logged out).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { LOGIN_LIMIT_MS, keptLogin, loginCheckOff } from "../login.ts";
import type { AccountFacts, Login, LoginRun } from "../login.ts";
import { refusalOf } from "../login-refusals.ts";
import {
  accountKey,
  claudeAccount,
  claudeBin,
  claudeEnv,
  claudeEnvPrefix,
  claudeHome,
  claudeState,
  folderTrusted,
  planOf,
} from "./home.ts";
import { askLimits } from "./limits.ts";

const text = (v: unknown) => (typeof v === "string" && v ? v : null);

/** The login's fingerprint: 16 hex of SHA-256 over "email\norgId"; null when either is missing. Pure. */
export function fingerprintOf({ email, orgId }: { email?: unknown; orgId?: unknown } = {}) {
  const e = text(email);
  const o = text(orgId);
  if (!e || !o) return null;
  return createHash("sha256").update(`${e.toLowerCase()}\n${o}`).digest("hex").slice(0, 16);
}

/** `claude auth status --json`'s output as a login, or null when it isn't one. Pure. */
export function parseLogin(out: string): Login | null {
  let j;
  try {
    j = JSON.parse(out);
  } catch {
    // fallback: not a status (an older claude, an error line): unknown
    return null;
  }
  if (!j || typeof j !== "object" || typeof j.loggedIn !== "boolean") return null;
  const loggedIn = j.loggedIn;
  const expiresAt = Date.parse(text(j.loginExpiresAt) ?? "");
  return {
    loggedIn,
    fingerprint: loggedIn ? fingerprintOf({ email: j.email, orgId: j.orgId }) : null,
    plan: loggedIn ? (text(j.subscriptionType) ?? text(j.planTier)) : null,
    ...(loggedIn && Number.isFinite(expiresAt) ? { expiresAt } : {}),
  };
}

/** The real one: its output, even on a non-zero exit; throws on a failed start or the limit. */
const run: LoginRun = ({ env, limitMs }) => {
  const r = spawnSync(claudeBin(env as NodeJS.ProcessEnv), ["auth", "status", "--json"], {
    env: env as NodeJS.ProcessEnv,
    encoding: "utf8",
    timeout: limitMs,
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (r.error) throw r.error;
  if (r.signal) throw new Error(`claude auth status stopped by ${r.signal}`);
  return { status: r.status, out: r.stdout };
};

export const account: AccountFacts = {
  home: (env = process.env) => claudeHome(env as NodeJS.ProcessEnv),
  key: (env = process.env) => claudeAccount(env as NodeJS.ProcessEnv),
  trusts: (dir, env = process.env) => folderTrusted(dir, claudeState(env as NodeJS.ProcessEnv)),
  login(dir, { env = process.env, run: ask = run, ...kept } = {}) {
    const key = accountKey(dir, env);
    const built = claudeEnv(env, { dir: key, from: "" });
    return keptLogin(
      key ?? "~/.claude",
      claudeState(built as NodeJS.ProcessEnv),
      () => parseLogin(String(ask({ env: built, limitMs: LOGIN_LIMIT_MS }).out)),
      kept,
    );
  },
  loginLine: (dir, env = process.env) =>
    `${claudeEnvPrefix({ dir: accountKey(dir, env), from: "" })}claude auth login`,
  refusal(dir, ask = {}) {
    const { env = process.env } = ask;
    if (loginCheckOff(env)) return null;
    const line = account.loginLine(dir, env);
    const name = `the Claude account ${dir || "~/.claude"}`;
    // Refused while the status still reads logged in: held until the user's answer, as the dispatcher holds it (RISA-4672).
    const refused = refusalOf(env as NodeJS.ProcessEnv, accountKey(dir, env))?.error;
    if (refused)
      return `${name} had its ${refused === "billing_error" ? "billing" : "login"} refused, nothing started; log in: ${line}, then answer the question about it`;
    if (account.login(dir, ask).loggedIn !== false) return null;
    return `${name} is logged out, nothing started; log in: ${line}`;
  },
  plan: planOf,
  limits: askLimits,
};
