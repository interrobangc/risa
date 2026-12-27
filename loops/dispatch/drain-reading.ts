// What the drain and the swap are judged from (RISA-5075): the account the dispatcher judges by, the automatic
// swap's facts, the readings, and which live sessions run a landing. The rules are scheduling's; the acts are
// step-drain.ts's.
import { loadConfig } from "../config/config.ts";
import { accountsOf, loadMachineConfig } from "../config/machine.ts";
import type { MachineAccount } from "../config/machine.ts";
import { type Journal, JournalDown, journalOf, landingPids } from "../landing/door.ts";
import {
  CONFIG_DIR_VAR,
  accountChoice,
  accountKey,
  accountStatePath,
  currentAccount,
  fleetLock,
  followsCurrent,
  onOwnAccount,
  readAccountState,
} from "../providers/door.ts";
import { countsAs, kindOfName } from "../roles/door.ts";
import {
  autoSwapDecision,
  swapDue,
  drainDecision,
  drainSettings,
  fallbackAccount,
  landingUnder,
  planOf,
  readAllowance,
  swapActions,
  swapGraceMs,
  swapPercent,
  usableTarget,
} from "../scheduling/door.ts";
import type { AccountDrain, SwapState } from "../scheduling/door.ts";
import { envAccount, readAccounts, readReadings, readUsage, staleMsOf, usageFolders } from "../usage/door.ts";
import type { LastUse } from "../usage/door.ts";
import type { gather } from "./facts.ts";
import type { Logins } from "./login-check.ts";
import type { FleetDigest } from "./project-load.ts";
import { readState } from "./state.ts";
import type { pathsOf } from "./state.ts";

/**
 * account: the account the dispatcher judges by; swap: the state file's swap, while its
 * account is the current one; auto: what the automatic swap needs (none without accounts,
 * a state file, or with RISA_CLAUDE_CONFIG_DIR naming the folder every claude opens on)
 */
export type AccountsNow = {
  account: string | null;
  swap: SwapState | null;
  auto?: {
    accounts: MachineAccount[];
    current: MachineAccount;
    state: any;
    file: string;
  } | null;
  /** The logins read this tick (login-check.ts loginsOf); none: unread. */
  logins?: Logins | null;
  /** The account the fleet is locked to (RISA-2660), and whether this machine lists it; none: no lock, or unread. */
  lock?: { name: string; listed: boolean } | null;
  /** The fleet's lock is unread: it may be locked, so no swap is made or acted on (RISA-5614); its facts still judge the drain. */
  lockUnread?: true;
};

/** The fleet's lock, read through providers; "unread": it can't be read, or the read fails. */
function lockNow(env: NodeJS.ProcessEnv): string | null {
  try {
    return fleetLock(env);
  } catch (e) {
    console.error(`drain: ${(e as Error).message}`);
    return "unread";
  }
}

/**
 * The account the dispatcher's drain judges by: with the machine config's `accounts`, the
 * current one (currentAccountOf, through accountKey), the one new
 * sessions open on; else its own environment's (envAccount). And the swap the state file
 * names, if any. Under a fleet lock (LOCK: its account's name, null for none; unset: read now) on an
 * account this machine lists, that account stands in for the current one, so the drain, the budget and the
 * claim judge it, and no swap, automatic or in progress, is weighed. Under a lock that is "unread" the facts are
 * those of no lock, marked `lockUnread`: the drain and an ended session's mark need the swap's, its acts wait.
 */
export function accountsNow(env: NodeJS.ProcessEnv, lock?: string | null): AccountsNow {
  // RISA_CLAUDE_CONFIG_DIR: the folder every claude opens on (accountChoice), so
  // the drain judges it, and no automatic swap moves anything (RISA-1148).
  const forced = env[CONFIG_DIR_VAR] ? accountKey(env[CONFIG_DIR_VAR], env) : undefined;
  const own = { account: forced === undefined ? envAccount(env) : forced, swap: null, auto: null };
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    console.error(`drain: loading the machine config failed: ${(e as Error).message}`);
    return own;
  }
  const accounts = accountsOf(machine);
  const locked = forced === undefined ? (lock === undefined ? lockNow(env) : lock) : null;
  if (locked === "unread" && accounts.length)
    return { ...accountsNowUnlocked(env, accounts, forced, own), lockUnread: true };
  const to = locked ? accounts.find((a) => a.name === locked) : null;
  if (locked && locked !== "unread" && !to) {
    const here = accounts.length ? accountsNowUnlocked(env, accounts, forced, own) : own;
    return { ...here, lock: { name: locked, listed: false } };
  }
  if (to)
    return {
      account: accountKey(to.dir, env),
      swap: null,
      auto: null,
      lock: { name: to.name, listed: true },
    };
  if (!accounts.length) return own;
  return accountsNowUnlocked(env, accounts, forced, own);
}

/** accountsNow with no fleet lock on a listed account. */
function accountsNowUnlocked(
  env: NodeJS.ProcessEnv,
  accounts: MachineAccount[],
  forced: string | null | undefined,
  own: AccountsNow,
): AccountsNow {
  const file = accountStatePath(env);
  const state = readAccountState(file);
  const current = currentAccount(accounts, state) as MachineAccount;
  const swap =
    state && state.account === current.name && state.from && state.from !== state.account
      ? { account: state.account, from: state.from, at: state.at ?? null }
      : null;
  if (forced !== undefined) return { ...own, swap };
  return {
    account: accountKey(current.dir, env),
    swap,
    auto: file ? { accounts, current, state, file } : null,
  };
}

/**
 * The account state file's `at`, read now: null with none. The
 * keep-alive compares it before an open (keep-alive.ts keepOpenStale, RISA-2574).
 */
export function accountStateAt(env: NodeJS.ProcessEnv): string | number | null {
  return readAccountState(accountStatePath(env))?.at ?? null;
}

/**
 * The automatic swap's facts and decision (autoSwapDecision): each account's
 * merged reading (through accountKey) and its own plan's drain line; null without
 * ACCT's `auto` or with the usage watch off. `backup`: the account keys with a usable backup
 * (scheduling's drainDecision's `backup`): the current one when a target is usable, and the one a
 * swap in progress left (its sessions move to the current one). `moving`: the live sessions
 * whose folder choice follows the current account (accountChoice), so a swap moves
 * them; only these take the backup (RISA-1155): one pinned to a folder stops at the stop line.
 * With the fleet's lock unread there is no decision; `held`: one was due.
 */
export function autoSwapOf(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  env: NodeJS.ProcessEnv,
  acct: AccountsNow,
  fleet: FleetDigest | null = null,
) {
  const a = acct.auto;
  if (!a || !p.usage || drainSettings(env).off) return null;
  const now = g.facts.now;
  const drains: Record<string, AccountDrain> = {};
  // Each account's last figure over every configured repo's folder, as a start's pick reads it (RISA-5155).
  const keys = a.accounts.map((x) => accountKey(x.dir, env));
  const folders = usageFolders(p.usage, loadMachineConfig({ env })?.repos);
  const read = readAccounts({ folders, accounts: keys, now, staleMs: staleMsOf(env) });
  const lasts: Record<string, LastUse | undefined> = {};
  for (const [i, x] of a.accounts.entries()) {
    const key = keys[i];
    drains[x.name] = {
      usage: readUsage(p.usage, { now, env, account: key }),
      line: drainSettings(env, planOf(key, env)).drain,
    };
    lasts[x.name] = read.get(key)?.last;
  }
  const loggedOut = acct.logins?.loggedOut;
  const local = { accounts: a.accounts, current: a.current, drains, state: a.state, now, loggedOut, lasts };
  const swapLine = swapPercent(env);
  let target = usableTarget(local);
  let decision = autoSwapDecision({ ...local, swapLine });
  // Due a swap: the other machines' records are read first, so the target is one none of them last read near
  // its limit either, and one a newer reading of theirs clears though this machine's last figure is old.
  // Read on such a tick alone: a hub call.
  const due = swapDue({ ...local, swapLine });
  const records = due && !acct.lockUnread ? machineRecords(fleet, env, now) : null;
  // With none due nothing is read, so an outage said before may be over: the next one is said anew (RISA-5392).
  if (!due) unreadSaid = false;
  if (records) {
    const all = { ...local, fleet: records };
    target = usableTarget(all);
    decision = autoSwapDecision({ ...all, swapLine });
  }
  const backup: Set<string | null> = new Set();
  if (target) backup.add(acct.account);
  const from = acct.swap?.from ? a.accounts.find((x) => x.name === acct.swap?.from) : null;
  if (from) backup.add(accountKey(from.dir, env));
  const moving: Set<string> = new Set();
  const byRole: Map<string, boolean> = new Map();
  for (const r of g.records) {
    if (!r.live) continue;
    const role = countsAs(r.record.kind ?? kindOfName(r.name) ?? r.name).project;
    // A record naming its own account (RISA-1194) is judged alone: its own choice.
    const own = typeof r.record.account === "string";
    const key = own ? `session:${r.name}` : role;
    if (!byRole.has(key)) {
      let follows = true;
      try {
        const choice = accountChoice({
          main: p.main,
          pin: role,
          account: own ? r.record.account : undefined,
          env,
        });
        follows = !choice || followsCurrent(choice);
      } catch (e) {
        // the current account's, as swapOf takes it
        console.error(`drain: reading ${r.name}'s account choice failed: ${(e as Error).message}`);
      }
      byRole.set(key, follows);
    }
    if (byRole.get(key)) moving.add(r.name);
  }
  const held = Boolean(acct.lockUnread && decision);
  return { decision: acct.lockUnread ? null : decision, held, target, backup, moving, auto: a };
}

/** Whether this outage's failed read was said: a swap that stays due reads the records every tick (RISA-5379). */
let unreadSaid = false;

/** The other machines' records with their last figures (fleet's machinesNow); null: no store, or unread (said once, until one is read or no swap is due). */
function machineRecords(fleet: FleetDigest | null, env: NodeJS.ProcessEnv, now: number) {
  if (!fleet?.machinesNow) return null;
  try {
    const target = fleet.targetOf(loadConfig({ env }).config, env);
    const records = target ? fleet.machinesNow({ store: target.store, now, lastFigures: true, env }) : null;
    unreadSaid = false;
    return records;
  } catch (e) {
    if (!unreadSaid)
      console.error(`account swap: the machine records couldn't be read: ${(e as Error).message}`);
    unreadSaid = true;
    return null;
  }
}

/**
 * The drain decision from ACCOUNT's usage readings (an unreadable one is unknown: never drains).
 * CLI, a program with an account of its own, is judged by that one at the same lines, with no backup
 * and no swap: ACCOUNT and BACKUP are ignored.
 */
export function drainOf(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  env: NodeJS.ProcessEnv,
  account: string | null = envAccount(env),
  backup = false,
  cli: string | null = null,
) {
  if (onOwnAccount(cli)) {
    account = fallbackAccount(cli, account, env);
    backup = false;
  }
  const now = g.facts.now;
  return drainDecision(readUsage(p.usage, { now, env, account }), {
    ...drainSettings(env, planOf(account, env)),
    now,
    staleMs: staleMsOf(env),
    sessions: g.records.map((r) => ({ live: r.live, startedMs: Date.parse(r.record.started ?? "") })),
    allow: readAllowance(p.allow),
    backup,
  });
}

/**
 * The names of the live SESSIONS running a landing: a land.sh (or the land command) under one in
 * TABLE, or a pid JOURNAL's records name (journal-store.ts landingPids). A journal that can't be
 * read (JournalDown) can't rule a landing out: every live session counts as landing, so none is
 * stopped, and one line (WHAT's) says why. No TABLE: none (the callers end nothing then).
 */
export function landingSessions({
  sessions,
  table,
  journal,
  out,
  what,
}: {
  sessions: { name: string; pid: number; live: boolean }[];
  table: Map<number, { ppid: number; args: string }> | null;
  journal: () => Journal;
  out: (l: string) => void;
  what: string;
}): Set<string> {
  let pids: Set<number>;
  try {
    pids = landingPids(journal().list());
  } catch (e) {
    if (!(e instanceof JournalDown)) throw e;
    out(
      `${what}: the landing journal couldn't be read (${e.message}), so every live session counts as landing: none is stopped this tick`,
    );
    return new Set(sessions.filter((s) => s.live).map((s) => s.name));
  }
  return new Set(
    sessions.filter((s) => s.live && table && landingUnder(s.pid, table, pids)).map((s) => s.name),
  );
}

/** The sessions G gathered, as the drain's rules take them. */
export const drainSessions = (g: Pick<ReturnType<typeof gather>, "records">) =>
  g.records.map((r) => ({
    name: r.name,
    pid: r.record.pid ?? 0,
    live: r.live,
    managed: r.record.managed === true,
    kind: r.record.kind,
  }));

/** Each session's stall mark in READINGS. */
export function stallsOf(readings: ReturnType<typeof readReadings>) {
  const stalls: Record<string, any> = {};
  for (const r of readings) if (r?.stalled) stalls[String(r.session)] = r.stalled;
  return stalls;
}

/**
 * The swap step's decision (scheduling's swapActions) while the state file names a swap (ACCT,
 * accountsNow), from the sessions' readings and the process table (a landing under one); null
 * with no swap. Its `table`: whether the process table was read (unread, nothing is ended).
 */
export function swapOf(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  env: NodeJS.ProcessEnv,
  acct: AccountsNow,
) {
  if (!acct.swap || !p.usage) return null;
  const now = g.facts.now;
  const readings = readReadings(p.usage);
  const sessions = drainSessions(g);
  let table: Map<number, { ppid: number; args: string }> | null = null;
  try {
    table = g.processes();
  } catch (e) {
    // nothing ended below
    console.error(`drain: reading the process list failed: ${(e as Error).message}`);
  }
  const landing = landingSessions({
    sessions,
    table,
    journal: () => journalOf({ env, root: p.loops }),
    out: (l) => console.error(l),
    what: "account swap",
  });
  const prev = readState(p.state).swap;
  const reported: string[] = prev && prev.at === acct.swap.at ? (prev.reported ?? []) : [];
  // Each live session's expected account: the one its own folder choice picks now (a repo's or
  // role's pin first, accountChoice), so a pinned session is never on the old one.
  const expected: Record<string, string | null> = {};
  const byRole: Map<string, string | null> = new Map();
  for (const s of sessions) {
    if (!s.live) continue;
    const role = countsAs(s.kind ?? kindOfName(s.name) ?? s.name).project;
    // A record naming its own account (RISA-1194) expects that one, not the machine's.
    const account = g.records.find((r) => r.name === s.name)?.record.account;
    const own = typeof account === "string";
    const by = own ? `session:${s.name}` : role;
    if (!byRole.has(by)) {
      let key = acct.account;
      try {
        const choice = accountChoice({ main: p.main, pin: role, account: own ? account : undefined, env });
        if (choice) key = accountKey(choice.dir, env);
      } catch (e) {
        // the current account
        console.error(`drain: reading ${s.name}'s account choice failed: ${(e as Error).message}`);
      }
      byRole.set(by, key);
    }
    expected[s.name] = byRole.get(by) as string | null;
  }
  const step = swapActions({
    sessions,
    landing,
    stalls: stallsOf(readings),
    readings,
    current: acct.account,
    expected,
    swap: acct.swap,
    waits: acct.lockUnread ? "the fleet's account lock isn't known" : null,
    reported,
    now,
    graceMs: swapGraceMs(env),
  });
  return { step, swap: acct.swap, reported, table: table !== null, stored: prev?.at === acct.swap.at };
}
/** The automatic swap's facts, and the swap's reading, where there is one. */
export type AutoSwap = NonNullable<ReturnType<typeof autoSwapOf>>;
export type SwapNow = NonNullable<ReturnType<typeof swapOf>>;
