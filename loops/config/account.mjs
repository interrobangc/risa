// The Claude accounts a machine's sessions open on: the machine config's `accounts`
// (machine.mjs: at least two `{ name, dir }`, the first the main one) and which one is
// current. The host layer's folder choice (host.mjs claudeChoiceFor) takes the current
// account's folder after a repo's own pin; with no `accounts` nothing here applies.
//
// The automatic swap (autoSwapDecision, pure; the dispatcher acts): the current account's
// 5-hour or weekly window at RISA_USAGE_SWAP (99%) or more and a usable target (usableTarget:
// under its own drain line or unknown, no rate-limit stall holding, and not left by an
// automatic swap before its reset) swaps, the state (autoSwapState) written with `auto: true`,
// the old account's reset as `resetsAt`, and every account an automatic swap left, with its
// reset, in `left`.
//
// The account a start opens on (headroomAccount, pure; the dispatcher writes it to the session
// record's `account`, and host.mjs claudeChoiceFor opens every launch of that session on it):
// the usable account with the lowest reading, another machine's record counting when newer.
// The lane's account (laneAccountStep, pure; the dispatcher writes `account` and `accountAt`
// each tick): a lane whose record account is at the swap line or stalled moves to the
// headroomAccount pick among the others, and the context hook tells it once to hand off.
//
// A swap or `use` (the CLI) unpins the lanes of this repo and of every repo the machine config
// lists but one pinned by its own claudeConfigDir (clearLaneAccounts, RISA-1508; unpinFolders,
// RISA-1639): a session record stamped with another account before it loses `account` and
// `accountAt`, so its reopen takes the new current account rather than the stamp.
//
// The current account: the state file ~/.risa/account.json (RISA_ACCOUNT_STATE; empty:
// none) holds { account, from, at, why, auto, resetsAt?, left? }, written atomically (a temp
// file renamed in). Missing, or naming an account no longer listed: the first account.
//
// An account's folder goes through host.mjs accountKey: Claude Code's default folder
// (~/.claude) is the default account (CLAUDE_CONFIG_DIR unset, readings with no
// `account`).
//
// host.mjs requires this module (synchronously) while it may itself be running as the
// CLI, so nothing here imports host.mjs, or a module that does, at load: `hostLayer`
// requires it when first used, and the CLI imports the rest (dispatch/drain-core.mjs's planOf and
// drainSettings among them, injected into accountStatus).
//
//   node account.mjs [status] [--json]   each account (the current one marked), its plan
//                                        and drain line, its merged usage reading, and each
//                                        repo pinned by its own claudeConfigDir
//   node account.mjs setup <name>        link backup account NAME's folder to the main
//                                        one's shared entries (account-links.mjs); prints
//                                        every row that isn't already linked
//   node account.mjs use <name>          make NAME current with no swap step (no `from`): the
//                                        running sessions stay where they are
//   node account.mjs swap [<name>] [--why <text>]
//                                        make NAME current (no name: the other account with
//                                        the lowest reading, swapTarget); the sessions still
//                                        on the old one are told to hand off by the context
//                                        hook (context.mjs, handOffLine), and a rotation or a
//                                        new start opens on the new one
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { branchKinds, toolCmd } from "../config.mjs";
import { isMain } from "../shared/is-main.mjs";
import { MACHINE_DIR, MachineConfigError, accountsOf, loadMachineConfig } from "../machine.mjs";

const require = createRequire(import.meta.url);
/** @returns {typeof import("../host.mjs")} the host layer, loaded when first used */
const hostLayer = () => require("../host.mjs");

/** The state file's name, beside the machine config. */
export const ACCOUNT_STATE_NAME = "account.json";

/**
 * @typedef {import("../machine.mjs").MachineAccount} Account
 * @typedef {{ account: string, from?: string | null, at?: string, why?: string, auto?: boolean,
 *   resetsAt?: string | number | null, left?: Record<string, string | number | null> }} AccountState
 *   left: each account an automatic swap left, by name, with its reset (autoSwapState)
 */

/**
 * Where the state file is, or null when RISA_ACCOUNT_STATE is set empty (none).
 * @param {Record<string, string | undefined>} [env]
 */
export function accountStatePath(env = process.env) {
  if (env.RISA_ACCOUNT_STATE !== undefined)
    return env.RISA_ACCOUNT_STATE ? resolve(env.RISA_ACCOUNT_STATE) : null;
  return join(env.HOME || homedir(), MACHINE_DIR, ACCOUNT_STATE_NAME);
}

/**
 * The state file's contents, or null when there is none or it isn't a state.
 * @param {string | null} file
 * @returns {AccountState | null}
 */
export function readAccountState(file) {
  if (!file) return null;
  try {
    const s = JSON.parse(readFileSync(file, "utf8"));
    return s && typeof s === "object" && typeof s.account === "string" ? s : null;
  } catch {
    return null;
  }
}

/**
 * Write STATE to FILE: a temp file beside it, renamed in.
 * @param {string} file @param {AccountState} state
 */
export function writeAccountState(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * After a swap or `use` made ACCOUNT current at AT (RISA-1508): drop `account` and `accountAt`
 * from each session record in DIR (this repo's `.loops/.sessions`) stamped with another
 * account, unless its `accountAt` is newer than AT (the lane moved after the swap). Without
 * this a record's account outranks the current one (host.mjs claudeChoiceFor), and the lane
 * reopens on the old account. Each record rewritten atomically. The names cleared.
 * @param {string | null} dir @param {string} account @param {string} at an ISO time
 * @returns {string[]}
 */
export function clearLaneAccounts(dir, account, at) {
  if (!dir || !existsSync(dir)) return [];
  const swapAt = Date.parse(at);
  /** @type {string[]} */
  const cleared = [];
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith(".json") || f.startsWith(".")) continue;
    const file = join(dir, f);
    let rec;
    try {
      rec = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object" || typeof rec.account !== "string" || rec.account === account)
      continue;
    const stamped = typeof rec.accountAt === "string" ? Date.parse(rec.accountAt) : NaN;
    if (Number.isFinite(stamped) && Number.isFinite(swapAt) && stamped > swapAt) continue;
    delete rec.account;
    delete rec.accountAt;
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
    renameSync(tmp, file);
    cleared.push(f.slice(0, -5));
  }
  return cleared;
}

/**
 * The account a headless slice opens on (RISA-2733): its orchestrator's. The orchestrator's
 * record (PRD, prd-<topic>'s) `account` when ACCOUNTS lists it, else the listed account whose
 * folder is DIR, the folder the slice runs under (sessions/slice-session.ts configDirFor, the one
 * place that chooses it); null when neither names a listed one (the slice opens as any
 * session does). Folders compare through host.mjs accountKey.
 * @param {{ accounts: Account[], prd?: Record<string, any> | null, dir?: string | null,
 *   env?: Record<string, string | undefined> }} at
 * @returns {Account | null}
 */
export function sliceAccount({ accounts, prd, dir, env = process.env }) {
  if (!accounts.length) return null;
  const named = typeof prd?.account === "string" ? accounts.find((a) => a.name === prd.account) : undefined;
  if (named) return named;
  if (typeof dir !== "string" || !dir) return null;
  const { accountKey } = hostLayer();
  const key = accountKey(dir, env);
  return accounts.find((a) => accountKey(a.dir, env) === key) ?? null;
}

/**
 * The current account: the state's when ACCOUNTS lists it, else the first; null with no
 * accounts. Pure.
 * @param {Account[]} accounts @param {AccountState | null} state
 * @returns {Account | null}
 */
export const currentAccount = (accounts, state) =>
  accounts.find((a) => a.name === state?.account) ?? accounts[0] ?? null;

/**
 * The current account of MACHINE, its state file read now (host.mjs claudeChoiceFor's).
 * @param {import("../machine.mjs").Machine | null} machine
 */
export const currentAccountOf = (machine, env = process.env) =>
  currentAccount(accountsOf(machine), readAccountState(accountStatePath(env)));

/**
 * How used READING (an account's merged usage, usage.mjs mergeReadings) is: its fullest
 * plan window that hasn't reset by NOW, in percent; null when nothing is known.
 * @param {any} reading @param {number} now
 */
export function readingPercent(reading, now) {
  const windows = [reading?.fiveHour, reading?.sevenDay].filter(
    (w) => typeof w?.percent === "number" && !(w.resetsAt != null && w.resetsAt <= now),
  );
  return windows.length ? Math.max(...windows.map((w) => w.percent)) : null;
}

/**
 * The account a swap moves to. Pure. NAME given: that account, when listed and not the
 * current one. No name: the other account with the lowest reading (readingPercent); an
 * account with none counts as usable, as if unused (0), and a tie keeps the list's order.
 * @param {Account[]} accounts @param {Account | null} current
 * @param {Record<string, any>} readings each account's merged reading, by name
 * @param {{ name?: string | null, now: number }} opts
 * @returns {{ account: Account } | { error: string }}
 */
export function swapTarget(accounts, current, readings, { name = null, now }) {
  if (!accounts.length) return { error: "the machine config names no accounts" };
  if (name) {
    const named = accounts.find((a) => a.name === name);
    if (!named) return { error: `no account named ${name} (${accounts.map((a) => a.name).join(", ")})` };
    if (named.name === current?.name) return { error: `${name} is already the current account` };
    return { account: named };
  }
  const others = accounts
    .filter((a) => a.name !== current?.name)
    .map((a, i) => ({ a, i, p: readingPercent(readings[a.name], now) ?? 0 }))
    .sort((x, y) => x.p - y.p || x.i - y.i);
  return others.length ? { account: others[0].a } : { error: "no other account to swap to" };
}

/** The automatic swap's line: the current account's 5-hour or weekly window at this percent or more. */
export const SWAP_PERCENT = 99;

/** The swap line from ENV (RISA_USAGE_SWAP), else SWAP_PERCENT. */
export function swapPercent(/** @type {Record<string, string | undefined>} */ env = process.env) {
  const n = Number(env.RISA_USAGE_SWAP);
  return env.RISA_USAGE_SWAP && Number.isFinite(n) && n > 0 ? n : SWAP_PERCENT;
}

/**
 * @typedef {{ usage: any, line: number }} AccountDrain an account's merged reading (usage.mjs
 *   mergeReadings, read through host.mjs accountKey) and its own drain line (dispatch/drain-core.mjs drainSettings)
 */

/** A time the state file holds (an ISO string or ms), in ms; null when none. */
const msOf = (/** @type {unknown} */ t) => {
  const n = typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) : NaN;
  return Number.isFinite(n) ? n : null;
};

/**
 * The accounts automatic swaps left whose reset is still ahead at NOW, by name, with that
 * reset (ms): STATE's `left`, and its older form (`from` and `resetsAt` with `auto`). Pure.
 * @param {AccountState | null} state @param {number} now
 * @returns {Record<string, number>}
 */
export function leftAccounts(state, now) {
  /** @type {Record<string, number>} */
  const out = {};
  const add = (/** @type {string} */ name, /** @type {unknown} */ t) => {
    const ms = msOf(t);
    if (ms !== null && now < ms) out[name] = Math.max(out[name] ?? ms, ms);
  };
  const left = state?.left;
  if (left && typeof left === "object") for (const [name, t] of Object.entries(left)) add(name, t);
  if (state?.auto && state.from) add(state.from, state.resetsAt);
  return out;
}

/** The stall error an account swap's end writes (dispatch/drain-core.mjs SWAP_ERROR): no limit of its own. */
const SWAP_STALL = "swap";

/**
 * The account an automatic swap may move to: swapTarget's rule (the other account with the
 * lowest reading, one with none counting as unused) over the usable ones only: its reading
 * under its own drain line, or unknown, with no rate-limit stall holding in it (whatever its
 * percent), and not one an automatic swap left (leftAccounts) before its reset. Null when
 * none is usable. Pure.
 * @param {{ accounts: Account[], current: Account | null, drains: Record<string, AccountDrain | undefined>,
 *   state: AccountState | null, now: number }} facts
 * @returns {Account | null}
 */
export function usableTarget({ accounts, current, drains, state, now }) {
  const left = leftAccounts(state, now);
  const usable = accounts.filter((a) => {
    if (a.name === current?.name) return false;
    if (Object.hasOwn(left, a.name)) return false;
    const d = drains[a.name];
    const stalls = Array.isArray(d?.usage?.stalled) ? d.usage.stalled : [];
    if (stalls.some((/** @type {any} */ s) => s?.error !== SWAP_STALL)) return false;
    const p = readingPercent(d?.usage, now);
    return p === null || !d || p < d.line;
  });
  const r = swapTarget(
    usable,
    current,
    Object.fromEntries(usable.map((a) => [a.name, drains[a.name]?.usage])),
    {
      now,
    },
  );
  return "account" in r ? r.account : null;
}

/**
 * One account's reading for headroomAccount: the local merged reading (READING), or the
 * newest machine record's entry for NAME in FLEET when that record is newer than the local
 * reading (or the local one knows nothing) and its reset hasn't passed. Pure.
 * @param {string} name @param {any} reading
 * @param {Record<string, import("../fleet/fleet-machine.mjs").MachineRecord>} fleet @param {number} now
 * @returns {{ percent: number | null, stalled: boolean, from: string | null }} from: the
 *   machine whose record gave it, null for the local reading
 */
function headroomReading(name, reading, fleet, now) {
  const localAt = reading?.known ? msOf(reading.at) : null;
  /** @type {{ at: number, machine: string, entry: any } | null} */
  let best = null;
  for (const [machine, r] of Object.entries(fleet ?? {})) {
    const entry = (r?.accounts ?? []).find((/** @type {any} */ a) => a?.name === name);
    const at = msOf(r?.at);
    if (!entry || at === null) continue;
    const resets = msOf(entry.resetsAt);
    if (resets !== null && resets <= now) continue;
    if (localAt !== null && at <= localAt) continue;
    if (!best || at > best.at) best = { at, machine, entry };
  }
  if (best) {
    const ps = [best.entry.fiveHour, best.entry.sevenDay].filter((p) => typeof p === "number");
    return {
      percent: ps.length ? Math.max(...ps) : null,
      stalled: best.entry.stalled === true,
      from: best.machine,
    };
  }
  const stalls = Array.isArray(reading?.stalled) ? reading.stalled : [];
  return {
    percent: readingPercent(reading, now),
    stalled: stalls.some((/** @type {any} */ s) => s?.error !== SWAP_STALL),
    from: null,
  };
}

/**
 * The account a new start opens on: the one with the most headroom. Pure. Among ACCOUNTS
 * (the machine config's, in its order), those stalled, at or over their drain line (DRAINS,
 * by name: the line in percent, or an AccountDrain's `line`), or with as many lanes
 * (LANESBYACCOUNT) as their fleet budget (BUDGETS, fleet-budget.mjs) allows are passed
 * over; of the rest, the lowest of each one's highest window percent (readingPercent),
 * a reading in any machine's record (FLEET, machinesNow's, by account name) counting over
 * the local one (READINGS: each account's merged reading, by name) when newer. An account
 * with no reading sorts after every known one; a tie keeps the config's order. Null with
 * no accounts, or when every one is passed over.
 * @param {{ accounts: Account[], readings?: Record<string, any>,
 *   fleet?: Record<string, import("../fleet/fleet-machine.mjs").MachineRecord>,
 *   budgets?: import("../fleet/fleet-budget.mjs").Budgets | null,
 *   lanesByAccount?: Record<string, number>,
 *   drains?: Record<string, number | AccountDrain | undefined>, now: number }} facts
 * @returns {{ account: Account, why: string } | null}
 */
export function headroomAccount({
  accounts,
  readings = {},
  fleet = {},
  budgets = null,
  lanesByAccount = {},
  drains = {},
  now,
}) {
  if (!accounts?.length) return null;
  /** @type {string[]} */
  const passed = [];
  const usable = [];
  for (const [i, a] of accounts.entries()) {
    const r = headroomReading(a.name, readings[a.name], fleet, now);
    const d = drains[a.name];
    const line = typeof d === "number" ? d : typeof d?.line === "number" ? d.line : null;
    const budget = budgets?.budgets?.find((b) => b.account === a.name);
    const lanes = lanesByAccount[a.name] ?? 0;
    if (r.stalled) passed.push(`${a.name} stalled`);
    else if (line !== null && r.percent !== null && r.percent >= line)
      passed.push(`${a.name} at ${Math.round(r.percent)}%, at or over its drain line ${line}%`);
    else if (budget && lanes >= budget.lanes)
      passed.push(`${a.name} at its budget's ${budget.lanes} lane${budget.lanes === 1 ? "" : "s"}`);
    else usable.push({ a, i, r });
  }
  if (!usable.length) return null;
  usable.sort(
    (x, y) =>
      (x.r.percent === null ? 1 : 0) - (y.r.percent === null ? 1 : 0) ||
      (x.r.percent ?? 0) - (y.r.percent ?? 0) ||
      x.i - y.i,
  );
  const { a, r } = usable[0];
  const reading =
    r.percent === null
      ? "no reading"
      : `${Math.round(r.percent)}% used${r.from ? ` (${r.from}'s record, newer)` : ""}`;
  const head = usable.length > 1 ? `the most headroom, ${reading}` : `the one usable, ${reading}`;
  return { account: a, why: `${head}${passed.length ? `; passed over ${passed.join(", ")}` : ""}` };
}

/**
 * The lane's account (fleet-placement, RISA-1194): each live managed lane in LANES (its
 * session's name and its record's `account`) whose account, listed in ACCOUNTS, is at or
 * over SWAPLINE on a window not yet reset, or stalled (headroomReading: the local reading in
 * READINGS, another machine's record in FLEET counting when newer), moves to the
 * headroomAccount pick among the other accounts (DRAINS, BUDGETS and the lanes on each:
 * LANESBYACCOUNT, else LANES' own count, each move counted); none moves with no usable
 * other. ONTO (an account name; the machine-locked mode's default account) restricts the
 * targets to that one: a lane on it already, or with it unusable, stays. Unset, as above. A
 * lane with no record account, or one not listed, is left as it is. Pure.
 * @param {{ lanes: { name: string, account?: unknown }[], accounts: Account[],
 *   readings?: Record<string, any>, fleet?: Record<string, import("../fleet/fleet-machine.mjs").MachineRecord>,
 *   budgets?: import("../fleet/fleet-budget.mjs").Budgets | null, lanesByAccount?: Record<string, number>,
 *   drains?: Record<string, number | AccountDrain | undefined>, swapLine: number, now: number,
 *   onto?: string }} facts
 * @returns {{ changes: { name: string, from: string, account: string, accountAt: string }[],
 *   lines: string[] }}
 */
export function laneAccountStep({
  lanes,
  accounts,
  readings = {},
  fleet = {},
  budgets = null,
  lanesByAccount,
  drains = {},
  swapLine,
  now,
  onto,
}) {
  /** @type {{ name: string, from: string, account: string, accountAt: string }[]} */
  const changes = [];
  /** @type {string[]} */
  const lines = [];
  if (!accounts?.length) return { changes, lines };
  /** @type {Record<string, number>} */
  const count = { ...(lanesByAccount ?? {}) };
  if (!lanesByAccount)
    for (const l of lanes) if (typeof l.account === "string") count[l.account] = (count[l.account] ?? 0) + 1;
  for (const lane of lanes) {
    const from = accounts.find((a) => a.name === lane.account);
    if (!from) continue;
    const r = headroomReading(from.name, readings[from.name], fleet, now);
    const over = r.percent !== null && r.percent >= swapLine;
    if (!over && !r.stalled) continue;
    const pick = headroomAccount({
      accounts: accounts.filter((a) => a.name !== from.name && (onto === undefined || a.name === onto)),
      readings,
      fleet,
      budgets,
      lanesByAccount: count,
      drains,
      now,
    });
    if (!pick) continue;
    const to = pick.account.name;
    count[from.name] = Math.max(0, (count[from.name] ?? 0) - 1);
    count[to] = (count[to] ?? 0) + 1;
    changes.push({ name: lane.name, from: from.name, account: to, accountAt: new Date(now).toISOString() });
    const why = r.stalled
      ? `${from.name} stalled`
      : `${from.name} at ${Math.round(/** @type {number} */ (r.percent))}%, at or over the swap line ${swapLine}%`;
    lines.push(`${lane.name}: account ${from.name} -> ${to} (${why}; ${to} ${pick.why})`);
  }
  return { changes, lines };
}

/**
 * The automatic swap. Pure. The current account's reading (DRAINS' entry for it: its own
 * account's, never the dispatcher's environment's) at or over SWAPLINE on its 5-hour or weekly
 * window (not yet reset), and a usable target (usableTarget): the swap, its `why` (the window
 * and the percent), and the old account's reset (the latest of the windows over the line;
 * null unknown), which keeps an automatic swap from moving back to it before then. Else null.
 * @param {{ accounts: Account[], current: Account | null, drains: Record<string, AccountDrain | undefined>,
 *   state: AccountState | null, now: number, swapLine: number }} facts
 * @returns {{ swap: Account, from: string, why: string, window: string, percent: number,
 *   resetsAt: number | null } | null}
 */
export function autoSwapDecision({ accounts, current, drains, state, now, swapLine }) {
  if (!current || accounts.length < 2) return null;
  const usage = drains[current.name]?.usage;
  /** @type {[string, any][]} */
  const windows = [
    ["5h", usage?.fiveHour],
    ["7d", usage?.sevenDay],
  ];
  const over = windows.filter(
    ([, w]) =>
      typeof w?.percent === "number" && w.percent >= swapLine && !(w.resetsAt != null && w.resetsAt <= now),
  );
  if (!over.length) return null;
  const target = usableTarget({ accounts, current, drains, state, now });
  if (!target) return null;
  const [window, w] = over.reduce((a, b) => (b[1].percent > a[1].percent ? b : a));
  const resets = over.map(([, x]) => x.resetsAt).filter((t) => typeof t === "number");
  const percent = Math.round(w.percent);
  return {
    swap: target,
    from: current.name,
    why: `${current.name}'s ${window} window at ${percent}%, at or over the swap line ${swapLine}% (automatic)`,
    window,
    percent,
    resetsAt: resets.length ? Math.max(...resets) : null,
  };
}

/**
 * The state an automatic swap writes (DECISION, autoSwapDecision's, at NOW): the new account,
 * `from`, `at`, `why`, `auto: true`, the old account's reset as `resetsAt`, and `left`: every
 * account an automatic swap left whose reset is still ahead (STATE's, leftAccounts), the old one
 * added with its reset (none known: not held back) and the new one dropped. Pure.
 * @param {AccountState | null} state
 * @param {NonNullable<ReturnType<typeof autoSwapDecision>>} decision @param {number} now
 * @returns {AccountState}
 */
export function autoSwapState(state, decision, now) {
  const resetsAt = decision.resetsAt === null ? null : new Date(decision.resetsAt).toISOString();
  /** @type {Record<string, string>} */
  const left = {};
  for (const [name, ms] of Object.entries(leftAccounts(state, now)))
    if (name !== decision.swap.name) left[name] = new Date(ms).toISOString();
  if (resetsAt !== null && decision.from !== decision.swap.name) left[decision.from] = resetsAt;
  return {
    account: decision.swap.name,
    from: decision.from,
    at: new Date(now).toISOString(),
    why: decision.why,
    auto: true,
    resetsAt,
    left,
  };
}

/**
 * The line that tells a session still on account FROM that the machine moved to TO, and
 * how a session of KIND hands off; null for a kind with no hand-off here (a loop, a
 * hand-opened session). Pure but for the configured names.
 * @param {string} kind the session record's: prd, plan, backlog or inbox
 * @param {string} topic a prd's or planner's topic
 * @param {string} from @param {string} to
 * @param {{ inbox?: string, lane?: boolean, store?: boolean }} [opts] INBOX: the inbox session's own rotate
 *   command (context.mjs inboxRotate), else plain `rotate --self`; LANE: the session's own
 *   record account moved (laneAccountStep), not the machine's; STORE: a planner's topic
 *   is a store topic (context.mjs storeTopic), saved with `plans save`, not committed
 */
export function handOffLine(kind, topic, from, to, { inbox, lane = false, store = false } = {}) {
  const prd = toolCmd.prd;
  const whose = lane ? "this lane's Claude account" : "the machine's Claude account";
  const moved = `Account swap: ${whose} moved from ${from} to ${to}, and this session still runs on ${from}. Hand off now, at the next safe point, without asking; the fresh session opens on ${to}.`;
  if (kind === "prd")
    return `${moved} Commit _Status_ as the brief (what is in hand and what's next), then run \`${prd} rotate --mid-wave --reason swap\` (plain \`${prd} rotate\` with no slice in flight). A slice still at work comes back as a --continue agent.`;
  if (kind === "plan") {
    let branch = `plan/${topic}`;
    try {
      branch = branchKinds().branch("plan", topic);
    } catch {
      /* no project config here: the default form */
    }
    const save = store
      ? `Save the PRD and plan with \`${toolCmd.backlog} plans save ${topic} -m "docs(${topic}): …"\`, with a _Hand-over_ section at the top of the plan (what is done, decided and left)`
      : `Commit the PRD and plan as they stand on ${branch} (\`docs(${topic}): …\`), with a _Hand-over_ section at the top of the plan (what is done, decided and left), push the branch`;
    return `${moved} ${save}, then run \`${prd} end\` and say nothing after it.`;
  }
  if (kind === "backlog")
    return `${moved} Run \`${prd} rotate --self --brief-path\` for where to write a brief, write what's in hand, what was decided and what's next, then run \`${prd} rotate --self --brief <that file>\`. At the next pause in the talk, never in the middle of a question.`;
  if (kind === "inbox")
    return `${moved} At the next pause in the talk, never in the middle of a request, say in one line that a fresh inbox session takes over, then run \`${inbox || `${prd} rotate --self`}\` and do nothing after it.`;
  return null;
}

/**
 * `status`'s facts: each account, the current one, and the repos pinned to a folder. An
 * account's drain line is the one the gates enforce (DRAINSETTINGS with ENV and its plan:
 * RISA_USAGE_DRAIN over the plan's, capped at the stop line), and `drainWhy` names it.
 * @param {{ machine: import("../machine.mjs").Machine | null, env?: Record<string, string | undefined>,
 *   usage: (account: string | null) => any,
 *   planOf: (account: string | null) => { key: string, label: string } | null,
 *   drainSettings: (env: Record<string, string | undefined>, plan: { key: string, label: string } | null) =>
 *     { drain: number, line: string | null } }} facts USAGE: an account's merged reading
 *   (usage.mjs readUsage); PLANOF and DRAINSETTINGS: dispatch/drain-core.mjs's (the CLI loads them)
 */
export function accountStatus({ machine, env = process.env, usage, planOf, drainSettings }) {
  const accounts = accountsOf(machine);
  const file = accountStatePath(env);
  const state = readAccountState(file);
  const current = currentAccount(accounts, state);
  return {
    machine: machine?.path ?? null,
    stateFile: file,
    state,
    current: current?.name ?? null,
    accounts: accounts.map((a) => {
      const key = hostLayer().accountKey(a.dir, env);
      const plan = planOf(key);
      const { drain, line } = drainSettings(env, plan);
      return {
        name: a.name,
        dir: a.dir,
        account: key,
        current: a.name === current?.name,
        plan,
        drainLine: drain,
        drainWhy: line,
        usage: usage(key),
      };
    }),
    pinned: (machine?.repos ?? [])
      .filter((r) => r.claudeConfigDir)
      .map((r) => ({ path: r.path, claudeConfigDir: r.claudeConfigDir })),
  };
}

/**
 * `status`'s lines. Pure.
 * @param {ReturnType<typeof accountStatus>} s
 * @param {(u: any) => string} usageLine an account's merged reading in words
 */
export function statusText(s, usageLine) {
  if (!s.accounts.length)
    return `No accounts: ${s.machine ?? "the machine config"} names none (its "accounts" key), so sessions open on the folder each repo or risa.json names.\n`;
  const lines = [`Accounts (current: ${s.current}; ${s.stateFile ?? "no state file"}):`];
  for (const a of s.accounts) {
    // "Max 5x: drain line 95%"; an override or an unknown plan after the plan's name.
    const label = a.plan?.label ?? "plan unknown";
    const why = a.drainWhy ?? `drain line ${a.drainLine}%`;
    const plan = why.startsWith(`${label}:`) ? why : `${label}, ${why}`;
    lines.push(`${a.current ? "*" : " "} ${a.name}  ${a.dir}  ${plan}`, `    ${usageLine(a.usage)}`);
  }
  if (s.pinned.length) {
    lines.push("Pinned repos (their own claudeConfigDir, above the current account):");
    for (const p of s.pinned) {
      const c = p.claudeConfigDir;
      const dirs =
        typeof c === "string"
          ? c
          : Object.entries(c ?? {})
              .map(([r, d]) => `${r}: ${d}`)
              .join(", ");
      lines.push(`  ${p.path}  ${dirs}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * `setup <name>`: link the backup's missing shared entries and print every row that
 * isn't already linked; exit 2 on a refusal (no accounts, an unknown name, the main
 * account, a backup folder that isn't there).
 * @param {import("../machine.mjs").Machine | null} machine @param {string} name
 */
async function setupAccount(machine, name) {
  const { applyLinks, backupPlan, rowLine } = await import("./account-links.mjs");
  const p = backupPlan(machine, name);
  if ("error" in p) {
    console.error(`account setup: ${p.error}`);
    process.exit(2);
  }
  if (!existsSync(p.backup)) {
    console.error(
      `account setup: ${name}'s folder ${p.backup} isn't there; sign in on it first (CLAUDE_CONFIG_DIR=${p.backup} claude)`,
    );
    process.exit(2);
  }
  applyLinks(p.plan);
  const shown = p.plan.filter((r) => r.action !== "linked");
  const linked = p.plan.length - shown.length;
  const lines = [`${name}: ${p.backup}, shared with the main account's ${p.main}`, ...shown.map(rowLine)];
  if (linked) lines.push(`(${linked} already linked)`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

/**
 * `swap`'s lines: the move, and what follows it. Pure.
 * @param {Account} from @param {Account} to @param {string} why
 * @param {{ graceMin?: number }} [opts] the dispatcher's grace (dispatch/drain-core.mjs swapGraceMs), in minutes
 */
export function swapText(from, to, why, { graceMin = 15 } = {}) {
  return [
    `Swapped to ${to.name} (${to.dir}) from ${from.name}: ${why}.`,
    `New sessions, and each rotation, open on ${to.name}'s folder (a repo's own claudeConfigDir still wins).`,
    `Each orchestrator, planner, backlog and inbox session still on ${from.name} is told at its next tool call, once, how to hand off.`,
    `While an orchestrator or planner the dispatcher started is still on ${from.name}, nothing new starts, is planned or reopens; one still there ${graceMin} minutes after the swap (RISA_SWAP_GRACE_MIN) is ended at a safe point (a landing first finishes) and reopened fresh on ${to.name}.`,
    `A backlog, inbox or hand-opened session is never ended: one still on ${from.name} then is named in one report.`,
    "",
  ].join("\n");
}

/**
 * `use <name>`'s state: NAME current, `auto: false` and no `from`, so no swap step runs (the
 * running sessions stay where they are). Refused: no accounts, an unknown name, the current
 * one. Pure.
 * @param {Account[]} accounts @param {Account | null} current @param {string} name @param {number} now
 * @returns {{ account: Account, state: AccountState } | { error: string }}
 */
export function useState(accounts, current, name, now) {
  const r = swapTarget(accounts, current, {}, { name, now });
  if ("error" in r) return r;
  return {
    account: r.account,
    state: { account: r.account.name, at: new Date(now).toISOString(), why: "use", auto: false },
  };
}

/**
 * `use`'s lines: the move, how to verify it, and what it leaves. Pure but for the configured names.
 * @param {Account | null} from @param {Account} to
 */
export function useText(from, to) {
  const prd = toolCmd.prd;
  return [
    `Now using ${to.name} (${to.dir})${from ? ` instead of ${from.name}` : ""}: new sessions, and each rotation, open on its folder (a repo's own claudeConfigDir still wins).`,
    `Verify one new session before more: \`${prd} account status\` marks ${to.name} current, and a fresh session's /status shows ${to.name}'s login and the folder ${to.dir}.`,
    `Running sessions stay where they are${from ? `, on ${from.name}` : ""}: nothing tells them to hand off and nothing is ended (\`${prd} account swap\` does that).`,
    "Sessions on different accounts can't message each other: rotate the backlog session with the inbox, together, then the rest as they rotate.",
    "",
  ].join("\n");
}

/**
 * The records' folders a swap or `use` unpins (RISA-1639): this repo's (DIR, sessions.mjs
 * defaultDir) first, then each repo the machine config lists (its main checkout's
 * `.loops/.sessions`, sessions.mjs sessionsDirOf), the account being machine-wide. A repo
 * whose own claudeConfigDir pins it doesn't follow the swap, and one with no records' folder
 * has nothing to unpin: both skipped. Under Vitest (ENV.VITEST, the signal sessions.mjs
 * liveDirRefusal reads) only a listed repo inside its temp dir (RISA_TEST_TEMP, else the OS one) joins; RISA_SESSIONS_DIR,
 * which every Risa session exports (session.sh), changes nothing here. Each `{ repo, dir }`, REPO the listed path (null for this
 * repo's folder when the machine config doesn't list it). Pure but for the folders' existence.
 * @param {{ dir: string, machine: import("../machine.mjs").Machine | null,
 *   dirOf: (main: string) => string, env?: Record<string, string | undefined>, tmp?: string }} facts
 * @returns {{ repo: string | null, dir: string }[]}
 */
export function unpinFolders({
  dir,
  machine,
  dirOf,
  env = process.env,
  tmp = env.RISA_TEST_TEMP || tmpdir(),
}) {
  const key = (/** @type {string} */ d) => {
    try {
      return realpathSync(d);
    } catch {
      return resolve(d);
    }
  };
  const t = key(tmp);
  const inTemp = (/** @type {string} */ d) => key(d).startsWith(t.endsWith(sep) ? t : t + sep);
  /** @type {{ repo: string | null, dir: string }[]} */
  const out = [{ repo: null, dir }];
  for (const r of machine?.repos ?? []) {
    const d = dirOf(r.path);
    if (key(d) === key(dir)) {
      out[0].repo = r.path;
      continue;
    }
    if (r.claudeConfigDir || !existsSync(d)) continue;
    if (env.VITEST && !inTemp(d)) continue;
    if (out.some((o) => key(o.dir) === key(d))) continue;
    out.push({ repo: r.path, dir: d });
  }
  return out;
}

/**
 * The CLI's clearLaneAccounts over each folder unpinFolders names, and a line per repo naming
 * the lanes it unpinned. No records' folder: nothing. Under Vitest a real checkout's
 * `.loops/.sessions` (sessions.mjs liveDirRefusal) is refused, each folder checked before any
 * is cleared: nothing is cleared, the refusal goes to stderr and the exit is 1, so a test that
 * forgets RISA_SESSIONS_DIR fails rather than unpinning live lanes.
 * @param {string} account @param {string} at @param {import("../machine.mjs").Machine | null} machine
 */
async function unpinLanes(account, at, machine) {
  let folders;
  let refusals;
  try {
    const sessions = await import("../sessions/sessions.mjs");
    folders = unpinFolders({ dir: sessions.defaultDir(), machine, dirOf: sessions.sessionsDirOf });
    refusals = folders.map((f) => sessions.liveDirRefusal(f.dir)).filter(Boolean);
  } catch {
    return;
  }
  if (refusals.length) {
    process.stderr.write(`${refusals.join("\n")}\n`);
    process.exitCode = 1;
    return;
  }
  for (const { repo, dir } of folders) {
    const names = clearLaneAccounts(dir, account, at);
    if (names.length)
      process.stdout.write(
        `Lanes unpinned from their old account, to reopen on ${account}${repo ? ` (${repo})` : ""}: ${names.join(", ")}.\n`,
      );
  }
}

/** The CLI: `status` (the default), as text or --json; `setup <name>`; `use <name>`; `swap [<name>] [--why <text>]`. */
async function main() {
  const args = process.argv.slice(2);
  const verb = args[0] && !args[0].startsWith("--") ? args[0] : "status";
  const usage = () => {
    console.error(
      `usage: ${toolCmd.prd} account [status] [--json] | account setup <name> | account use <name> | account swap [<name>] [--why <text>]`,
    );
    process.exit(2);
  };
  /** @type {{ name: string | null, why: string | null }} */
  const swap = { name: null, why: null };
  if (verb === "swap") {
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--why") {
        const why = args[++i]?.trim();
        if (!why) usage();
        swap.why = why ?? null;
      } else if (!args[i].startsWith("--") && !swap.name) swap.name = args[i];
      else usage();
    }
  } else if (verb === "setup" || verb === "use") {
    if (args.length !== 2 || args[1].startsWith("--")) usage();
  } else if (verb !== "status" || args.some((a) => !["status", "--json"].includes(a))) usage();
  let machine;
  try {
    machine = loadMachineConfig();
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    console.error(`machine config: ${e.problems.join("; ")}`);
    process.exit(2);
  }
  if (verb === "setup") return setupAccount(machine, args[1]);
  if (verb === "use") {
    const accounts = accountsOf(machine);
    const file = accountStatePath();
    if (!file) {
      console.error("account use: RISA_ACCOUNT_STATE is set empty, so there is no state file to write");
      process.exit(1);
    }
    const current = currentAccount(accounts, readAccountState(file));
    const r = useState(accounts, current, args[1], Date.now());
    if ("error" in r) {
      console.error(`account use: ${r.error}`);
      process.exit(1);
    }
    writeAccountState(file, r.state);
    process.stdout.write(useText(current, r.account));
    await unpinLanes(r.account.name, /** @type {string} */ (r.state.at), machine);
    return;
  }
  const { readUsage, statusLine, staleMsOf, usageDirOf } = await import("../cost/usage.mjs");
  const now = Date.now();
  const dir = usageDirOf();
  if (verb === "swap") {
    const accounts = accountsOf(machine);
    const file = accountStatePath();
    if (!accounts.length || !file) {
      console.error(
        !file
          ? "account swap: RISA_ACCOUNT_STATE is set empty, so there is no state file to write"
          : `account swap: ${machine?.path ?? "the machine config"} names no accounts (its "accounts" key)`,
      );
      process.exit(1);
    }
    const current = /** @type {Account} */ (currentAccount(accounts, readAccountState(file)));
    const { accountKey } = hostLayer();
    const readings = Object.fromEntries(
      accounts.map((a) => [a.name, readUsage(dir, { now, account: accountKey(a.dir) })]),
    );
    const r = swapTarget(accounts, current, readings, { name: swap.name, now });
    if ("error" in r) {
      console.error(`account swap: ${r.error}`);
      process.exit(1);
    }
    const why = swap.why ?? "by hand";
    const at = new Date(now).toISOString();
    writeAccountState(file, { account: r.account.name, from: current.name, at, why, auto: false });
    const { swapGraceMs } = await import("../dispatch/drain-core.mjs");
    process.stdout.write(swapText(current, r.account, why, { graceMin: swapGraceMs() / 60_000 }));
    await unpinLanes(r.account.name, at, machine);
    return;
  }
  const { planOf, drainSettings } = await import("../dispatch/drain-core.mjs");
  const s = accountStatus({
    machine,
    usage: (account) => readUsage(dir, { now, account }),
    planOf: (account) => planOf(account, process.env),
    drainSettings,
  });
  if (args.includes("--json")) process.stdout.write(`${JSON.stringify(s, null, 2)}\n`);
  else process.stdout.write(statusText(s, (u) => statusLine(u, { now, staleMs: staleMsOf() })));
}

// No top-level await: host.mjs loads this module with require.
if (isMain(import.meta.url)) void main();
