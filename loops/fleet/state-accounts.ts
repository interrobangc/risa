// The account reader (state-tender): one `account` fact per account the machine config
// lists, for the state tender to publish. Pure over injected readers: the `claude`
// command (`run`), the clock (`now`), the environment (`env`) and a cache the caller keeps.
//
// - The login and its fingerprint: its program's (kept a few minutes; a failed call never stops a scan).
// - The usage: every configured repo's readings (`<main checkout>/.loops/.usage`), merged
//   for the account by usage.ts mergeReadings, as the dispatcher merges them. `readAt` is
//   the newest reading's time for the account even when the merge calls it stale.
// - The headroom: the plan's drain line (dispatch/drain-core.ts drainLineFor(planOf)) less the higher of
//   the two windows' percents; null when both are unknown.
//
// The fact (the PRD's shape; every field present, null when unknown):
//   { name, fingerprint, loggedIn, plan, fiveHour, sevenDay, stalledUntil, readAt,
//     headroom, sessions }
//   fiveHour, sevenDay: { percent, resetsAt (ISO or null) } or null; plan: the plan as the
//   dispatcher reads it (planOf's key), else the login's subscription type; sessions: the
//   given session facts under the account's name.
import { join } from "node:path";
import { drainLineFor, planOf } from "../dispatch/drain-core.ts";
import { accountKey, accountsProgram } from "../providers/door.ts";
import type { Account, LoginRun } from "../providers/door.ts";
import { accountsOf } from "../config/machine.ts";
import { STALL_NO_RESET_MS, mergeReadings, readReadings, staleMsOf } from "../cost/usage.ts";
import { timeOf } from "../shared/time-of.ts";

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

/** A merged window as the fact carries it. */
const windowFact = (w: { percent: number; resetsAt: number | null } | null) =>
  w ? { percent: w.percent, resetsAt: iso(w.resetsAt) } : null;

/** The newest time in READING (its own `at`, or any window's), null with none. */
function newestOf(reading: any) {
  const times = [reading?.at, ...Object.values(reading?.windows ?? {}).map((w: any) => w?.at)]
    .map((t) => (t == null ? null : timeOf(t)))
    .filter((t) => t !== null);
  return times.length ? Math.max(...times) : null;
}

/** A repo entry's usage folder: `<main checkout>/.loops/.usage`. */
const usageFolder = (repo: string | { path: string }) =>
  join(typeof repo === "string" ? repo : repo.path, ".loops", ".usage");

/**
 * One `account` fact per account in the machine config.
 * repos: the main checkouts (or machine config entries) whose readings count, by
 *   default the machine config's; sessions: this machine's session facts (or
 *   `{ fact }` rows); read: a folder's readings (usage.ts readReadings)
 */
export function scanAccounts({
  machine,
  repos = machine?.repos ?? [],
  sessions = [],
  now = Date.now(),
  run,
  cache = new Map(),
  env = process.env,
  read = readReadings,
}: {
  machine: any;
  repos?: (string | { path: string })[];
  sessions?: any[];
  now?: number;
  run?: LoginRun;
  cache?: Map<string, any>;
  env?: Record<string, string | undefined>;
  read?: (dir: string) => any[];
}) {
  const all = [...new Set(repos.map(usageFolder))].flatMap((d) => read(d));
  const staleMs = staleMsOf(env);
  return accountsOf(machine).map((a: Account) => {
    const key = accountKey(a.dir, env);
    const mine = all.filter((r) => (r.account ?? null) === key);
    const merged = mergeReadings(mine, { now, staleMs });
    const times = mine.map(newestOf).filter((t) => t !== null);
    const stalls = merged.stalled.map((s) => s.resetsAt ?? (s.at === null ? null : s.at + STALL_NO_RESET_MS));
    const until = stalls.filter((t) => t !== null);
    const percents = [merged.fiveHour, merged.sevenDay].filter((w) => w !== null).map((w) => w.percent);
    const plan = planOf(a.dir, env);
    const login = accountsProgram().account.login(a.dir, { run, cache, now, env });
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
