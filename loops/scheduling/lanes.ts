// Which account a start or a lane of this machine opens on (moved from the dispatcher's lanes, RISA-5075): the
// facts the choice reads, gathered from the machine config, the readings and the session records, and the
// choice itself (account-choice.ts), by the account mode in force (account-mode.ts): balanced, round robin
// (account-turn.ts), or a lock on one account, the machine's or the fleet's. It writes nothing: a lane's
// change is the caller's to record.
import { join } from "node:path";
import {
  accountModeOf,
  accountsOf,
  claudeConfigDirOf,
  loadMachineConfig,
  repoEntry,
} from "../config/machine.ts";
import type { Machine, MachineAccount } from "../config/machine.ts";
import { CONFIG_NAME, configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { MACHINE_STALE_MS } from "../fleet/door.ts";
import { CONFIG_DIR_VAR, accountKey, fleetModeNow } from "../providers/door.ts";
import type { FleetModeRead } from "../providers/door.ts";
import { countsAs } from "../roles/door.ts";
import { readRecords, recordLive, sessionsDirOf } from "../sessions/door.ts";
import { readAccounts, readReadings, staleMsOf, usageFolders } from "../usage/door.ts";
import type { LastUse } from "../usage/door.ts";
import { thisMachine } from "../store/live-backend.ts";
import { headroomAccount, laneAccountStep, swapPercent, usableAccounts } from "./account-choice.ts";
import type { HeadroomFacts, LaneChange } from "./account-choice.ts";
import { modeInForce } from "./account-mode.ts";
import type { ModeInForce } from "./account-mode.ts";
import { turnAccount } from "./account-turn.ts";
import type { budgetsNow } from "./budgets.ts";
import type { Claims } from "./claim-rules.ts";
import type { claimsNow } from "./claims.ts";
import { drainSettings, planOf } from "./drain-facts.ts";
import { stalledSessions } from "./drain-rules.ts";

/** This project's readings, its session records and its main checkout (unset: no pin of its own is read). */
type Paths = { usage: string; sessions: string; main?: string };
type FleetDoor = typeof import("../fleet/door.ts");
type Facts = {
  /** What the inbox store holds of the other machines and the budgets; null: a project with none. */
  fleet:
    | (Pick<FleetDoor, "targetOf"> &
        Partial<Pick<FleetDoor, "machinesNow">> & {
          budgetsNow?: typeof budgetsNow;
          claimsNow?: typeof claimsNow;
        })
    | null;
  env: NodeJS.ProcessEnv;
  now: number;
  /** The current account, and which accounts are logged out, where that was read. */
  acct: {
    account: string | null;
    logins?: {
      loggedOut: ReadonlySet<string>;
      of: (kind: string) => { follows: boolean; record?: boolean };
    } | null;
  };
  /** The fleet's account mode, handed in; unset: read now (providers' fleetModeNow, kept a while). */
  fleetMode?: FleetModeRead;
  /** This machine's name in the claims; unset: the machine's own. */
  machine?: string;
};

/** Accounts aren't chosen here at all: placement is off, or one folder is forced on every claude. */
const off = (env: NodeJS.ProcessEnv) => env.RISA_FLEET_PLACEMENT === "off" || Boolean(env[CONFIG_DIR_VAR]);

const UNREAD = "the fleet's account mode couldn't be read (the hub can't serve)";

/** The mode in force here: the fleet's row (a read that fails counts as unread, and says so) and M's own. */
function modeOf(m: Machine | null, { env, fleetMode }: Facts): ModeInForce {
  let fleet = fleetMode;
  if (fleet === undefined)
    try {
      fleet = fleetModeNow(env);
    } catch (e) {
      console.error(`lanes: ${(e as Error).message}`);
      fleet = "unread";
    }
  return modeInForce({ fleet, machine: accountModeOf(m) });
}

/** The claims of every machine, or null: no store, or they can't be read (said). */
function claimsOf({ fleet, env }: Facts): Claims | null {
  if (!fleet?.claimsNow) return null;
  try {
    const target = fleet.targetOf(loadConfig({ env }).config, env);
    return target ? fleet.claimsNow({ store: target.store, env }) : null;
  } catch (e) {
    console.error(`lanes: the claims couldn't be read: ${(e as Error).message}`);
    return null;
  }
}

/**
 * LOCAL (this machine's live lanes by account) with the other machines' running claims added, each on its
 * `account` (RISA-1782): a stale claim counts, since a cut-off machine may still run its lane; one with no
 * account counts on none. This machine's own claims are left out: its records are fresher.
 */
export function withFleetLanes(
  local: Record<string, number>,
  claims: Claims | null,
  machine: string,
): Record<string, number> {
  const out = { ...local };
  for (const c of claims?.claims ?? [])
    if (c.state === "running" && c.machine !== machine && typeof c.account === "string" && c.account)
      out[c.account] = (out[c.account] ?? 0) + 1;
  return out;
}

/** A live lane of this machine: its topic and the records' folder of its project. */
type LiveLane = { dir: string; topic: string };

/**
 * LOCAL with each of MACHINE's own running claims that no live lane (LIVE) is for: one just claimed, its session not up
 * yet, holds its place too (RISA-6165). One that a live lane is for counts where that lane runs, whatever account it
 * names, none included (RISA-6207). PROJECTOF: the project a records' folder is of, as claims name it.
 */
function withOwnClaims(
  local: Record<string, number>,
  claims: Claims | null,
  {
    machine,
    live,
    projectOf,
  }: { machine: string; live: LiveLane[]; projectOf: (dir: string) => string | null },
) {
  const own = (claims?.claims ?? []).filter(
    (c) => c.state === "running" && c.machine === machine && c.account,
  );
  const out = { ...local };
  if (!own.length) return out;
  const at = new Set(live.map(({ dir, topic }) => JSON.stringify([projectOf(dir), topic])));
  for (const { project, topic, account } of own)
    if (!at.has(JSON.stringify([project, topic]))) out[account!] = (out[account!] ?? 0) + 1;
  return out;
}

/**
 * The project a records' folder is of, by its repo's config, each read once: this one's (P), or one of M's others. Null,
 * and said: its config can't be read, so its lanes and its claims count apart, never one too few.
 */
function projectsBy(p: Paths, m: Machine | null, env: NodeJS.ProcessEnv): (dir: string) => string | null {
  const read = new Map<string, string | null>();
  const nameOf = (dir: string) => {
    if (dir === p.sessions) return storeNameOf(loadConfig({ env }).config);
    const main = m?.repos?.find((r) => sessionsDirOf(r.path) === dir)?.path;
    if (!main) return null;
    const path = configIn(main) ?? join(main, CONFIG_NAME);
    return storeNameOf(loadConfig({ path, env, peer: true }).config);
  };
  return (dir) => {
    if (!read.has(dir))
      try {
        read.set(dir, nameOf(dir));
      } catch (e) {
        console.error(`lanes: which project ${dir} is of can't be read: ${(e as Error).message}`);
        read.set(dir, null);
      }
    return read.get(dir) ?? null;
  };
}

/** Each account's newest start, by name (ms): the claims' `at`, and STARTS, this machine's own records'. */
function newestStarts(claims: Claims | null, starts: Record<string, number>): Record<string, number> {
  const out = { ...starts };
  for (const c of claims?.claims ?? []) {
    const at = typeof c.account === "string" ? Date.parse(c.at) : NaN;
    if (Number.isFinite(at)) out[c.account as string] = Math.max(out[c.account as string] ?? 0, at);
  }
  return out;
}

/**
 * The name of the account whose key is KEY (null: Claude Code's default folder), as the machine config lists
 * it, else the key itself, `default` for null.
 */
export function accountNameOf(key: string | null, env: NodeJS.ProcessEnv) {
  try {
    return (
      accountsOf(loadMachineConfig({ env })).find((x) => accountKey(x.dir, env) === key)?.name ??
      key ??
      "default"
    );
  } catch (e) {
    console.error(`lanes: the machine config failed to load: ${(e as Error).message}`);
    return key ?? "default";
  }
}

/**
 * The account facts placement reads (RISA-1194): M's accounts, each one's
 * merged reading over every configured repo's usage folder and its last use, its plan's drain line, the live
 * managed lanes on each (a record's `account`, else the current one's) over every configured
 * repo, this repo's own live managed lanes, each account's newest start here, and from the inbox store's
 * last fetched copy the machine records and the account budgets.
 */
function accountFactsOf(p: Paths, m: Machine | null, accounts: MachineAccount[], opts: Facts) {
  const { fleet, env, now, acct } = opts;
  const byAccount = readAccounts({
    folders: usageFolders(p.usage, m?.repos),
    accounts: accounts.map((a) => accountKey(a.dir, env)),
    now,
    staleMs: staleMsOf(env),
  });
  const watch = !drainSettings(env).off;
  const readings: Record<string, any> = {};
  const lasts: Record<string, LastUse | undefined> = {};
  const drains: Record<string, number> = {};
  const stops: Record<string, number> = {};
  for (const a of accounts) {
    const key = accountKey(a.dir, env);
    readings[a.name] = byAccount.get(key)?.usage;
    lasts[a.name] = byAccount.get(key)?.last;
    if (watch) ({ drain: drains[a.name], stop: stops[a.name] } = drainSettings(env, planOf(key, env)));
  }
  const current = accounts.find((a) => accountKey(a.dir, env) === acct.account)?.name ?? accounts[0].name;
  const lanesByAccount: Record<string, number> = {};
  const starts: Record<string, number> = {};
  const lanes: { name: string; account: string }[] = [];
  const live: LiveLane[] = [];
  const sessionDirs = [...new Set([p.sessions, ...(m?.repos ?? []).map((r) => sessionsDirOf(r.path))])];
  for (const dir of sessionDirs)
    for (const { name, record } of readRecords(dir)) {
      if (record?.managed !== true || record.kind !== "prd") continue;
      const own = typeof record.account === "string" ? record.account : null;
      const at = own && typeof record.accountAt === "string" ? Date.parse(record.accountAt) : NaN;
      if (own && Number.isFinite(at)) starts[own] = Math.max(starts[own] ?? 0, at);
      if (!recordLive(record, { now })) continue;
      lanesByAccount[own ?? current] = (lanesByAccount[own ?? current] ?? 0) + 1;
      live.push({ dir, topic: name.replace(/^prd-/, "") });
      if (own && dir === p.sessions) lanes.push({ name, account: own });
    }
  // A logged-out account's orchestrators and planners (RISA-4269), dead ones too and those with
  // no account of their own: their next open leaves it.
  const loggedOut = acct.logins?.loggedOut;
  if (loggedOut?.size)
    for (const { name, record } of readRecords(p.sessions)) {
      if (record?.managed !== true || (record.kind !== "prd" && record.kind !== "plan")) continue;
      // Those whose record's account counts: the ones following the current account, and all under a fleet lock.
      const opens = acct.logins?.of(record.kind);
      if (!(opens?.record ?? opens?.follows)) continue;
      const account = typeof record.account === "string" ? record.account : current;
      if (loggedOut.has(account) && !lanes.some((l) => l.name === name)) lanes.push({ name, account });
    }
  // One a limit stopped, dead since, on an account of its own: it goes on where there is room, never waits
  // for the reset (RISA-6378). One that follows the current account goes with that.
  const stopped = watch ? stalledSessions(readReadings(p.usage), now) : new Set<string>();
  for (const { name, record } of stopped.size ? readRecords(p.sessions) : []) {
    if (record?.managed !== true || (record.kind !== "prd" && record.kind !== "plan")) continue;
    if (typeof record.account !== "string" || !stopped.has(name)) continue;
    if (!lanes.some((l) => l.name === name)) lanes.push({ name, account: record.account });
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
    lasts,
    drains,
    stops,
    lanesByAccount,
    starts,
    lanes,
    live,
    fleet: fleetRecords,
    recordStaleMs: MACHINE_STALE_MS,
    budgets,
    loggedOut,
    current,
  };
}

/**
 * A start's account: the one it opens on and why; `none`: accounts are in use here and none has room;
 * `unlisted`: the folder the repo pins, an account the machine doesn't list, so nothing is known of it here.
 */
export type StartPick = { account: MachineAccount; why: string } | { none: string } | { unlisted: string };

/** What a start may open on: ROLE, whose pin in the repo's entry counts; ALLOWED past the drain lines, to the stop lines; MODEL, what it runs on. */
export type StartAsk = { role?: string; allowed?: boolean; model?: string };

/**
 * The account folder M's entry for P's repo pins for ROLE, as accountChoice reads it: its key null is Claude Code's
 * default folder, which an entry naming folders for other roles alone pins too. Null: no pin. A fleet lock wins over it.
 */
function pinOf(
  p: Paths,
  m: Machine | null,
  role: string | undefined,
  env: NodeJS.ProcessEnv,
): { key: string | null } | null {
  const entry = p.main && role ? repoEntry(m, p.main) : null;
  return entry?.claudeConfigDir ? { key: accountKey(claudeConfigDirOf(entry, role), env) } : null;
}

/** The pick among ONLY under LABEL (a lock's one account), or none with what passed it over. */
function among(facts: HeadroomFacts, only: MachineAccount[], label: string): StartPick {
  const got = headroomAccount({ ...facts, accounts: only });
  if (got) return { account: got.account, why: `${label} (${got.why})` };
  return { none: `${label}: ${usableAccounts({ ...facts, accounts: only }).passed.join(", ")}` };
}

/**
 * The account a start opens on, by the mode in force (modeInForce), from the account facts. Every mode's
 * pick passes the one usable test (usableAccounts): `balanced` takes the most headroom (headroomAccount),
 * `round-robin` the fewest lanes across the fleet (turnAccount), `machine-locked` the machine's current
 * account alone, `fleet-locked` the fleet's named one alone. `{ none }`: accounts are in use and none has
 * room, the fleet is locked to an account this machine doesn't list, or the fleet's mode couldn't be read;
 * the start is held. A repo's pin (ROLE's) is what its launch opens on in every mode but a fleet lock, so it alone
 * is judged; one the machine doesn't list holds nothing (RISA-5363). ALLOWED (`dispatch --allow`): an account over its
 * drain line has room until its stop line (RISA-5366). Null where accounts aren't chosen: RISA_FLEET_PLACEMENT=off, RISA_CLAUDE_CONFIG_DIR
 * set (every claude opens on it), or no accounts and no fleet lock.
 */
export function startAccountOf(p: Paths, opts: Facts & StartAsk): StartPick | null {
  if (off(opts.env)) return null;
  const m = loadMachineConfig({ env: opts.env });
  const accounts = accountsOf(m);
  const mode = modeOf(m, opts);
  const unlisted = `the fleet is locked to ${mode.account}, which this machine doesn't list`;
  if (!accounts.length) return mode.mode === "fleet-locked" ? { none: unlisted } : null;
  if (mode.unread) return { none: UNREAD };
  const pin = mode.mode === "fleet-locked" ? null : pinOf(p, m, opts.role, opts.env);
  const pinned = pin && accounts.find((a) => accountKey(a.dir, opts.env) === pin.key);
  if (pin && !pinned) return { unlisted: pin.key ?? "the default folder" };
  const {
    lanes: _lanes,
    live: _live,
    current,
    starts,
    stops,
    ...local
  } = accountFactsOf(p, m, accounts, opts);
  // The claims are read only where they count: an account with a budget, or the turn.
  const counted = Boolean(local.budgets?.budgets?.length) || mode.mode === "round-robin";
  const claims = counted ? claimsOf(opts) : null;
  const me = opts.machine ?? thisMachine(opts.env);
  const facts = {
    ...local,
    lanesByAccount: withFleetLanes(local.lanesByAccount, claims, me),
    ...(opts.allowed ? { drains: stops, lineName: "stop" as const } : {}),
    model: opts.model,
    now: opts.now,
  };
  if (pinned) return among(facts, [pinned], `the repo's pinned account ${pinned.name}`);
  if (mode.mode === "fleet-locked") {
    const locked = accounts.find((a) => a.name === mode.account);
    return locked ? among(facts, [locked], `fleet-locked to ${locked.name}`) : { none: unlisted };
  }
  if (mode.mode === "machine-locked") {
    const own = accounts.filter((a) => a.name === current);
    return among(facts, own, "machine-locked: the machine's default account");
  }
  const got =
    mode.mode === "round-robin"
      ? turnAccount({ ...facts, startedAt: newestStarts(claims, starts) })
      : headroomAccount(facts);
  return got ?? { none: usableAccounts(facts).passed.join(", ") };
}

/**
 * The lanes on each account across the fleet, by name, as the pick counts them: this machine's live lanes
 * and the other machines' running claims. Null where accounts aren't chosen (startAccountOf).
 */
export function fleetLanesOf(p: Paths, opts: Facts): Record<string, number> | null {
  if (off(opts.env)) return null;
  const m = loadMachineConfig({ env: opts.env });
  const accounts = accountsOf(m);
  if (!accounts.length) return null;
  const { lanesByAccount } = accountFactsOf(p, m, accounts, opts);
  return withFleetLanes(lanesByAccount, claimsOf(opts), opts.machine ?? thisMachine(opts.env));
}

/**
 * The lanes' accounts (laneAccountStep, RISA-1194): each of this repo's live managed lanes, and each one a limit
 * stopped (RISA-6378), whose record account is at the swap line, stalled or logged out moves to the best other
 * account. The changes, for the caller to write to the records (`account`, `accountAt`), and a line for each. Under a lock a lane moves
 * only onto the locked account (the machine's current one, or the fleet's named one); with the fleet's mode
 * unread none moves, and one line says why. A move the fleet's lock made says so (`accountLock`, written to
 * the record too): its next open takes that account over a repo's pin, which the context hook can't ask the hub.
 * `unlocked`: this repo's sessions still marked so once the lock is known to be lifted, a planner or a dead one
 * too, their mark to be dropped (RISA-5376). A repo that pins its orchestrators' account moves none but under a
 * fleet lock: their next open takes the pin whatever the record says.
 */
export function laneAccounts(
  p: Paths,
  opts: Facts,
): { changes: (LaneChange & { accountLock?: true })[]; unlocked: string[]; lines: string[] } {
  const none = { changes: [], unlocked: [], lines: [] };
  if (off(opts.env)) return none;
  const m = loadMachineConfig({ env: opts.env });
  const accounts = accountsOf(m);
  if (!accounts.length) return none;
  const { current, starts: _starts, live, ...local } = accountFactsOf(p, m, accounts, opts);
  const mode = modeOf(m, opts);
  const lifted = !mode.unread && mode.mode !== "fleet-locked";
  const unlocked = lifted
    ? readRecords(p.sessions).flatMap(({ name, record }) => (record?.accountLock === true ? [name] : []))
    : [];
  if (!local.lanes.length) return { ...none, unlocked };
  if (mode.mode !== "fleet-locked" && pinOf(p, m, countsAs("prd").project, opts.env))
    return { ...none, unlocked };
  const onto =
    mode.mode === "fleet-locked"
      ? (mode.account ?? "")
      : mode.mode === "machine-locked"
        ? current
        : undefined;
  const claims = !mode.unread && local.budgets?.budgets?.length ? claimsOf(opts) : null;
  const me = opts.machine ?? thisMachine(opts.env);
  const held = { machine: me, live, projectOf: projectsBy(p, m, opts.env) };
  const step = laneAccountStep({
    ...local,
    lanesByAccount: withFleetLanes(withOwnClaims(local.lanesByAccount, claims, held), claims, me),
    ...(onto === undefined ? {} : { onto }),
    swapLine: swapPercent(opts.env),
    now: opts.now,
  });
  if (mode.unread && step.changes.length)
    return { ...none, lines: [`lanes: ${UNREAD}: no lane changes account`] };
  if (mode.mode === "fleet-locked")
    return {
      ...step,
      unlocked: [],
      changes: step.changes.map((c) => ({ ...c, accountLock: true as const })),
    };
  return { ...step, unlocked };
}
