// Whether Codex is logged in: `codex login status` for the home an environment names, asked again
// when its auth.json changes. It has the one account, its home's, so no folder is asked for.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { shWord } from "../../config/host.ts";
import { LOGIN_LIMIT_MS, keptLogin, loginCheckOff } from "../login.ts";
import type { AccountFacts, LoginRun } from "../login.ts";
import { refusalOf } from "../login-refusals.ts";
import { CODEX, codexHome } from "./home.ts";
import { askLimits } from "./limits.ts";

/** `codex login status`'s outcome: true logged in, false logged out, null neither (no codex, an odd answer). Pure. */
export function parseCodexLogin({ status, out }: { status: number | null; out: string }): boolean | null {
  if (/^not logged in/im.test(out)) return false;
  return status === 0 && /^logged in/im.test(out) ? true : null;
}

/** The real one (it answers on stderr). */
const run: LoginRun = ({ env, limitMs }) => {
  const r = spawnSync(CODEX, ["login", "status"], {
    env: env as NodeJS.ProcessEnv,
    encoding: "utf8",
    timeout: limitMs,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { status: r.error ? null : r.status, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
};

export const account: AccountFacts = {
  home: (env = process.env) => codexHome(env as NodeJS.ProcessEnv),
  key: (env = process.env) => `${CODEX}:${codexHome(env as NodeJS.ProcessEnv)}`,
  // It asks no such question of a run with a sandbox.
  trusts: () => true,
  login(_dir, { env = process.env, run: ask = run, ...kept } = {}) {
    const home = codexHome(env as NodeJS.ProcessEnv);
    return keptLogin(
      home,
      join(home, "auth.json"),
      () => {
        const loggedIn = parseCodexLogin(ask({ env, limitMs: LOGIN_LIMIT_MS }));
        return loggedIn === null ? null : { loggedIn, fingerprint: null, plan: null };
      },
      kept,
    );
  },
  loginLine: (_dir, env = process.env) =>
    `${env.CODEX_HOME ? `CODEX_HOME=${shWord(env.CODEX_HOME)} ` : ""}codex login`,
  refusal(dir, ask = {}) {
    const { env = process.env } = ask;
    if (loginCheckOff(env)) return null;
    const line = account.loginLine(dir, env);
    // Its status reads stored credentials alone, so a refused login still reads as good there.
    if (refusalOf(env as NodeJS.ProcessEnv, account.key(env)))
      return `Codex had its login refused, nothing started; log in: ${line}, then answer the question about it`;
    if (account.login(dir, ask).loggedIn !== false) return null;
    return `Codex is logged out, nothing started; log in: ${line}`;
  },
  plan: () => null,
  limits: askLimits,
};
