// The account reader (state-tender): one `account` fact per account the machine config
// lists, for the state tender to publish. Pure over injected readers: the `claude`
// command (`run`), the clock (`now`), the environment (`env`) and a cache the caller keeps.
//
// - The login and its fingerprint: its program's (kept a few minutes; a failed call never stops a scan).
// - The usage: each account's over every configured repo, from the scanner `readings`, as the
//   dispatcher's are. `readAt` is the newest reading's time for the account even when the merge
//   calls it stale.
// - The headroom: the plan's drain line (the scanner `planOf`) less the higher of the two windows'
//   percents; null when both are unknown.
//
// The fact (the PRD's shape; every field present, null when unknown):
//   { name, fingerprint, loggedIn, plan, fiveHour, sevenDay, stalledUntil, readAt,
//     headroom, sessions }
//   fiveHour, sevenDay: { percent, resetsAt (ISO or null) } or null; plan: the plan as the
//   dispatcher reads it (planOf's key), else the login's subscription type; sessions: the
//   given session facts under the account's name.
import { accountKey, accountsProgram } from "../providers/door.ts";
import type { Account, LoginRun } from "../providers/door.ts";
import { accountsOf } from "../config/machine.ts";

type Env = Record<string, string | undefined>;
type Window = { percent: number; resetsAt: number | null };
/** One account's usage: its windows, null when unknown, and when it was read and stalls until. */
export type AccountReading = {
  usage: { fiveHour: Window | null; sevenDay: Window | null };
  readAt: number | null;
  stalledUntil: number | null;
};
/** What the account facts are handed. */
export type AccountScanners = {
  /** Each of ACCOUNTS' (its key) reading over the main checkouts REPOS. */
  readings: (o: {
    repos: string[];
    accounts: (string | null)[];
    now: number;
    env: Env;
  }) => Map<string | null, AccountReading>;
  /** The plan of the account at DIR, null when unknown, and the percent its work drains at. */
  planOf: (dir: string, env: Env) => { key: string | null; drainLine: number };
};

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** A merged window as the fact carries it. */
const windowFact = (w: Window | null) => (w ? { percent: w.percent, resetsAt: iso(w.resetsAt) } : null);

/**
 * One `account` fact per account in the machine config.
 * repos: the main checkouts (or machine config entries) whose readings count, by
 *   default the machine config's; sessions: this machine's session facts (or
 *   `{ fact }` rows)
 */
export function scanAccounts({
  machine,
  repos = machine?.repos ?? [],
  sessions = [],
  now = Date.now(),
  run,
  cache = new Map(),
  env = process.env,
  scanners,
}: {
  machine: any;
  repos?: (string | { path: string })[];
  sessions?: any[];
  now?: number;
  run?: LoginRun;
  cache?: Map<string, any>;
  env?: Env;
  scanners: AccountScanners;
}) {
  const accounts: Account[] = accountsOf(machine);
  const readings = scanners.readings({
    repos: repos.map((r) => (typeof r === "string" ? r : r.path)),
    accounts: accounts.map((a) => accountKey(a.dir, env)),
    now,
    env,
  });
  return accounts.map((a) => {
    const { usage: merged, readAt, stalledUntil } = readings.get(accountKey(a.dir, env)) as AccountReading;
    const percents = [merged.fiveHour, merged.sevenDay].filter((w) => w !== null).map((w) => w.percent);
    const plan = scanners.planOf(a.dir, env);
    const login = accountsProgram().account.login(a.dir, { run, cache, now, env });
    return {
      name: a.name,
      fingerprint: login.fingerprint,
      loggedIn: login.loggedIn,
      plan: plan.key ?? login.plan,
      fiveHour: windowFact(merged.fiveHour),
      sevenDay: windowFact(merged.sevenDay),
      stalledUntil: iso(stalledUntil),
      readAt: iso(readAt),
      headroom: percents.length ? plan.drainLine - Math.max(...percents) : null,
      sessions: sessions.filter((s) => (s?.fact ?? s)?.account === a.name).length,
    };
  });
}
