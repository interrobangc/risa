// Which account a start or a lane of this machine opens on (moved from the dispatcher's lanes, RISA-5075): the
// facts the choice reads, gathered from the machine config, the readings and the session records, and the
// choice itself (account-choice.ts). It writes nothing: a lane's change is the caller's to record.
import { accountModeOf, accountsOf, loadMachineConfig } from "../config/machine.ts";
import type { MachineAccount } from "../config/machine.ts";
import { loadConfig } from "../config/config.ts";
import { CONFIG_DIR_VAR, accountKey } from "../providers/door.ts";
import { readRecords, recordLive, sessionsDirOf } from "../sessions/door.ts";
import { readAccounts, staleMsOf, usageFolders } from "../usage/door.ts";
import { headroomAccount, laneAccountStep, swapPercent } from "./account-choice.ts";
import type { LaneChange } from "./account-choice.ts";
import type { budgetsNow } from "./budgets.ts";
import { drainSettings, planOf } from "./drain-facts.ts";

/** This project's readings and its session records. */
type Paths = { usage: string; sessions: string };
type FleetDoor = typeof import("../fleet/door.ts");
type Facts = {
  /** What the inbox store holds of the other machines and the budgets; null: a project with none. */
  fleet:
    | (Pick<FleetDoor, "targetOf"> &
        Partial<Pick<FleetDoor, "machinesNow">> & { budgetsNow?: typeof budgetsNow })
    | null;
  env: NodeJS.ProcessEnv;
  now: number;
  /** The current account, and which accounts are logged out, where that was read. */
  acct: {
    account: string | null;
    logins?: { loggedOut: ReadonlySet<string>; of: (kind: string) => { follows: boolean } } | null;
  };
};

/**
 * The name of the account new sessions open on (the machine config's account whose key is
 * KEY), else `default`.
 */
export function accountNameOf(key: string | null, env: NodeJS.ProcessEnv) {
  if (key === null) return "default";
  try {
    return accountsOf(loadMachineConfig({ env })).find((x) => accountKey(x.dir, env) === key)?.name ?? key;
  } catch (e) {
    console.error(`lanes: the machine config failed to load: ${(e as Error).message}`);
    return key;
  }
}

/**
 * The account facts placement reads (RISA-1194): the machine config's accounts, each one's
 * merged reading over every configured repo's usage folder and its last figure, its plan's drain line, the live
 * managed lanes on each (a record's `account`, else the current one's) over every configured
 * repo, this repo's own live managed lanes, and from the inbox store's last fetched copy the
 * machine records and the account budgets. Null with RISA_FLEET_PLACEMENT=off, no accounts,
 * or RISA_CLAUDE_CONFIG_DIR set (every claude opens on it).
 */
function accountFactsOf(p: Paths, { fleet, env, now, acct }: Facts) {
  if (env.RISA_FLEET_PLACEMENT === "off" || env[CONFIG_DIR_VAR]) return null;
  const m = loadMachineConfig({ env });
  const accounts = accountsOf(m);
  if (!accounts.length) return null;
  const byAccount = readAccounts({
    folders: usageFolders(p.usage, m?.repos),
    accounts: accounts.map((a) => accountKey(a.dir, env)),
    now,
    staleMs: staleMsOf(env),
  });
  const watch = !drainSettings(env).off;
  const readings: Record<string, any> = {};
  const lastPercents: Record<string, number | null | undefined> = {};
  const leftLimited = new Set<string>();
  const drains: Record<string, number> = {};
  for (const a of accounts) {
    const key = accountKey(a.dir, env);
    readings[a.name] = byAccount.get(key)?.usage;
    lastPercents[a.name] = byAccount.get(key)?.lastPercent;
    if (byAccount.get(key)?.leftLimited) leftLimited.add(a.name);
    if (watch) drains[a.name] = drainSettings(env, planOf(key, env)).drain;
  }
  const current = accounts.find((a) => accountKey(a.dir, env) === acct.account)?.name ?? accounts[0].name;
  const lanesByAccount: Record<string, number> = {};
  const lanes: { name: string; account: string }[] = [];
  const sessionDirs = [...new Set([p.sessions, ...(m?.repos ?? []).map((r) => sessionsDirOf(r.path))])];
  for (const dir of sessionDirs)
    for (const { name, record } of readRecords(dir))
      if (record?.managed === true && record.kind === "prd" && recordLive(record, { now })) {
        const own = typeof record.account === "string" ? record.account : null;
        lanesByAccount[own ?? current] = (lanesByAccount[own ?? current] ?? 0) + 1;
        if (own && dir === p.sessions) lanes.push({ name, account: own });
      }
  // A logged-out account's orchestrators and planners (RISA-4269), dead ones too and those with
  // no account of their own: their next open leaves it.
  const loggedOut = acct.logins?.loggedOut;
  if (loggedOut?.size)
    for (const { name, record } of readRecords(p.sessions)) {
      if (record?.managed !== true || (record.kind !== "prd" && record.kind !== "plan")) continue;
      if (!acct.logins?.of(record.kind).follows) continue;
      const account = typeof record.account === "string" ? record.account : current;
      if (loggedOut.has(account) && !lanes.some((l) => l.name === name)) lanes.push({ name, account });
    }
  let fleetRecords = {};
  let budgets = null;
  const target = fleet ? fleet.targetOf(loadConfig({ env }).config, env) : null;
  if (target && fleet?.machinesNow)
    fleetRecords = fleet.machinesNow({ store: target.store, now, lastFigures: true });
  if (target && fleet?.budgetsNow) budgets = fleet.budgetsNow({ store: target.store, env });
  return {
    accounts,
    readings,
    lastPercents,
    leftLimited,
    drains,
    lanesByAccount,
    lanes,
    fleet: fleetRecords,
    budgets,
    loggedOut,
    mode: accountModeOf(m),
    current,
  };
}

/**
 * The account a start opens on (headroomAccount, RISA-1194), from the account
 * facts (accountFactsOf). Null with none, or no usable account (a logged-out one isn't).
 */
export function startAccountOf(p: Paths, opts: Facts): { account: MachineAccount; why: string } | null {
  const f = accountFactsOf(p, opts);
  if (!f) return null;
  const { lanes: _lanes, mode, current, ...facts } = f;
  if (mode === "machine-locked") {
    const account = f.accounts.find((a) => a.name === current);
    return account && !f.loggedOut?.has(account.name)
      ? { account, why: "machine-locked: the machine's default account" }
      : null;
  }
  return headroomAccount({ ...facts, now: opts.now });
}

/**
 * The lanes' accounts (laneAccountStep, RISA-1194): each of this repo's live managed lanes whose record
 * account is at the swap line, stalled or logged out moves to the best other account. The changes, for the
 * caller to write to the records (`account`, `accountAt`), and a line for each.
 */
export function laneAccounts(p: Paths, opts: Facts): { changes: LaneChange[]; lines: string[] } {
  const f = accountFactsOf(p, opts);
  if (!f || !f.lanes.length) return { changes: [], lines: [] };
  const { mode, current, ...facts } = f;
  return laneAccountStep({
    ...facts,
    ...(mode === "machine-locked" ? { onto: current } : {}),
    swapLine: swapPercent(opts.env),
    now: opts.now,
  });
}
