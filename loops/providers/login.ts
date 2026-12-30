// Whether a program's account is logged in, what logs it in, and what its plan is (RISA-4269): what
// every adapter answers of its accounts, and the asking they share.
//
// - A program is asked by its own status command, with a 10 s limit. It is asked again when the
//   file its login is kept in changes, or after LOGIN_TTL_MS; a failed, slow or odd answer keeps
//   the last one (all nulls with none).
// - The fingerprint tells one login from another. The email itself is never returned, kept or logged.
// Only a clear "logged out" is one: null (unknown) never holds or refuses anything.
//
// Env: RISA_LOGIN_CHECK=off turns the checks off (the tests' env).
import { statSync } from "node:fs";

type Env = Record<string, string | undefined>;

/** How long a login answer holds while its file doesn't change. */
export const LOGIN_TTL_MS = 5 * 60_000;
/** The time limit on one status command. */
export const LOGIN_LIMIT_MS = 10_000;

export type Login = {
  loggedIn: boolean | null;
  fingerprint: string | null;
  plan: string | null;
  /** When the login runs out (ms), where the program's status says so (RISA-5320). */
  expiresAt?: number;
};
/** A status command, run: its exit and what it said; a run that failed or was stopped has no status, or throws. */
export type LoginRun = (opts: { env: Env; limitMs: number }) => { status: number | null; out: string };
/** The answers a caller keeps, by account. */
export type LoginCache = Map<string, { login: Login; mtime: number | null; at: number }>;
export type LoginAsk = { env?: Env; now?: number; cache?: LoginCache; run?: LoginRun };

/** The limits a program's account may have, by the names the hub keeps them under. */
export type LimitName = "five_hour" | "weekly" | "weekly:fable";
/**
 * What a program said of its account's limits: each one's percent and reset (ms, null when it gives none), or why
 * there is none, in words that name nobody; and what asking cost in dollars, null when it doesn't say.
 */
export type LimitsAnswer = {
  windows: Partial<Record<LimitName, { percent: number; resetsAt: number | null }>>;
  problems: Partial<Record<LimitName, string>>;
  cost: number | null;
  /** What of the answer couldn't be read, naming nobody; the rest stands. */
  fault?: string;
};

/** What is asked of a program's accounts. DIR is an account's folder; null, the one a start with nothing chosen gets. */
export type AccountFacts = {
  /** The folder an environment names; with none named, the program's own default. */
  home(env?: Env): string;
  /**
   * What tells the account ENV names from every other, any program's: of the accounts a machine lists, its
   * folder (null: the default one); of a program with its own (no `can.accounts`), its id, a colon and its home.
   */
  key(env?: Env): string | null;
  /** Whether a session under ENV starts in DIR without asking whether to trust it. Only read. */
  trusts(dir: string, env?: Env): boolean;
  /** The account's login, and when it was asked (ms). */
  login(dir: string | null, ask?: LoginAsk): Login & { at: number };
  /** The shell line that logs it in. */
  loginLine(dir: string | null, env?: Env): string;
  /** Why no session may start on it, naming that line: it is logged out. Null: logged in, unknown, or the check is off. */
  refusal(dir: string | null, ask?: LoginAsk): string | null;
  /** The plan's name as the program gives it; null when unknown. */
  plan(dir: string | null | undefined, env?: Env): string | null;
  /** The account's limits, asked of the program with no session open: slow, and never rejects. Absent: it can't be asked so. */
  limits?: (dir: string | null, opts?: { env?: Env }) => Promise<LimitsAnswer>;
};

/** Whether KEY (`AccountFacts.key`) is the one account of a program that has its own, never one a machine lists. */
export const isOwnAccount = (key: unknown): key is string =>
  typeof key === "string" && /^[a-z][a-z0-9-]*:/.test(key);

const UNKNOWN: Login = Object.freeze({ loggedIn: null, fingerprint: null, plan: null });

/** Whether RISA_LOGIN_CHECK turns the login checks off. */
export const loginCheckOff = (env: Env) => env.RISA_LOGIN_CHECK === "off";

/** FILE's modification time; null when it is missing. */
const changed = (file: string) => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    // fallback: no login file (logged out, or kept elsewhere): the status is asked by age alone
    return null;
  }
};

/** ID's login: CACHE's while FILE is as it was and the answer young, else READ's; one READ can't give keeps the last. */
export function keptLogin(
  id: string,
  file: string,
  read: () => Login | null,
  { cache = new Map(), now = Date.now() }: Pick<LoginAsk, "cache" | "now">,
): Login & { at: number } {
  const mtime = changed(file);
  const hit = cache.get(id);
  if (hit && hit.mtime === mtime && now - hit.at < LOGIN_TTL_MS) return { ...hit.login, at: hit.at };
  let login: Login | null;
  try {
    login = read();
  } catch {
    // fallback: a failed or slow call keeps the last answer, or unknown
    login = null;
  }
  const kept = login ?? hit?.login ?? UNKNOWN;
  cache.set(id, { login: kept, mtime, at: now });
  return { ...kept, at: now };
}
