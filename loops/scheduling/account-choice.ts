// Which account a start opens on, a lane moves to and an automatic swap takes (RISA-4804: moved here,
// no line of the choosing changed). What an account is, and which is current, providers says.
//
// The automatic swap (autoSwapDecision, pure; the dispatcher acts): the current account's
// 5-hour or weekly window at RISA_USAGE_SWAP (99%) or more, or a rate-limit stall on it whose
// reset is ahead (its percents go stale once its sessions stop), and a usable target (usableTarget:
// under its own drain line at its reading, or with none at its last figure not yet reset (RISA-5155), no
// rate-limit stall holding, and not left by an automatic swap before its reset) swaps, the state (autoSwapState) written with `auto: true`,
// the old account's reset as `resetsAt`, and every account an automatic swap left, with its
// reset, in `left`.
//
// The account a start opens on (headroomAccount, pure; the dispatcher writes it to the session
// record's `account`, and every launch of that session opens on it): the usable account with the
// lowest reading, another machine's record counting when newer. Readings come only from sessions
// open on an account, so an idle one's go stale: it counts at its last figure until that window
// resets, then as unused (RISA-4771).
// The lane's account (laneAccountStep, pure; the dispatcher writes `account` and `accountAt`
// each tick): a lane whose record account is at the swap line or stalled moves to the
// headroomAccount pick among the others, and the context hook tells it once to hand off.
import { modelLimit } from "../usage/door.ts";
import type { LastUse, Merged } from "../usage/door.ts";
import type { Budgets } from "./budgets.ts";
import type { MachineRecord } from "../fleet/door.ts";
import { accountKey } from "../providers/door.ts";
import type { Account, AccountState } from "../providers/door.ts";
import { SWAP_ERROR } from "./drain-state.ts";

type Env = Record<string, string | undefined>;

/** An account's merged usage reading (usage's accountReading). */
export type AccountReading = Merged;

type Readings = Record<string, AccountReading | null | undefined>;

/**
 * The account a headless slice opens on (RISA-2733): its orchestrator's. The orchestrator's
 * record (PRD, prd-<topic>'s) `account` when ACCOUNTS lists it, else the listed account whose
 * folder is DIR, the folder the slice runs under (sessions/start-headless.ts folderBeside, the one
 * place that chooses it); null when neither names a listed one (the slice opens as any
 * session does). Folders compare through accountKey.
 */
export function sliceAccount({
  accounts,
  prd,
  dir,
  env = process.env,
}: {
  accounts: Account[];
  prd?: Record<string, unknown> | null;
  dir?: string | null;
  env?: Env;
}): Account | null {
  if (!accounts.length) return null;
  const named = typeof prd?.account === "string" ? accounts.find((a) => a.name === prd.account) : undefined;
  if (named) return named;
  if (typeof dir !== "string" || !dir) return null;
  const key = accountKey(dir, env);
  return accounts.find((a) => accountKey(a.dir, env) === key) ?? null;
}

/**
 * How used READING (an account's merged usage, usage's accountReading) is: its fullest
 * plan window that hasn't reset by NOW, in percent; null when nothing is known.
 */
export function readingPercent(reading: AccountReading | null | undefined, now: number): number | null {
  const percents = [reading?.fiveHour, reading?.sevenDay].flatMap((w) =>
    w && typeof w.percent === "number" && !(w.resetsAt != null && w.resetsAt <= now) ? [w.percent] : [],
  );
  return percents.length ? Math.max(...percents) : null;
}

/**
 * The account a swap moves to. Pure. NAME given: that account, when listed and not the
 * current one. No name: the other account with the lowest reading (readingPercent); an
 * account with none counts at its last figure whose window hasn't reset (LASTS, by name; RISA-5155), and
 * with none of those as unused (0); a tie keeps the list's order.
 * READINGS: each account's merged reading, by name.
 */
export function swapTarget(
  accounts: Account[],
  current: Account | null,
  readings: Readings,
  {
    name = null,
    now,
    lasts = {},
  }: { name?: string | null; now: number; lasts?: Record<string, LastUse | undefined> },
): { account: Account } | { error: string } {
  if (!accounts.length) return { error: "the machine config names no accounts" };
  if (name) {
    const named = accounts.find((a) => a.name === name);
    if (!named) return { error: `no account named ${name} (${accounts.map((a) => a.name).join(", ")})` };
    if (named.name === current?.name) return { error: `${name} is already the current account` };
    return { account: named };
  }
  const others = accounts
    .filter((a) => a.name !== current?.name)
    .map((a, i) => ({
      a,
      i,
      p: readingPercent(readings[a.name], now) ?? lastPercent(lasts[a.name], now) ?? 0,
    }))
    .sort((x, y) => x.p - y.p || x.i - y.i);
  return others.length ? { account: others[0].a } : { error: "no other account to swap to" };
}

/** The automatic swap's line: the current account's 5-hour or weekly window at this percent or more. */
export const SWAP_PERCENT = 99;

/** The swap line from ENV (RISA_USAGE_SWAP), else SWAP_PERCENT. */
export function swapPercent(env: Env = process.env): number {
  const n = Number(env.RISA_USAGE_SWAP);
  return env.RISA_USAGE_SWAP && Number.isFinite(n) && n > 0 ? n : SWAP_PERCENT;
}

/**
 * An account's merged reading (usage's accountReading, read through accountKey) and
 * its own drain line (drain-facts.ts drainSettings)
 */
export type AccountDrain = { usage: AccountReading | null | undefined; line: number };

/** A time the state file holds (an ISO string or ms), in ms; null when none. */
const msOf = (t: unknown): number | null => {
  const n = typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) : NaN;
  return Number.isFinite(n) ? n : null;
};

/**
 * The accounts automatic swaps left whose reset is still ahead at NOW, by name, with that
 * reset (ms): STATE's `left`, and its older form (`from` and `resetsAt` with `auto`). Pure.
 */
export function leftAccounts(state: AccountState | null, now: number): Record<string, number> {
  const out: Record<string, number> = {};
  const add = (name: string, t: unknown) => {
    const ms = msOf(t);
    if (ms !== null && now < ms) out[name] = Math.max(out[name] ?? ms, ms);
  };
  const left = state?.left;
  if (left && typeof left === "object") for (const [name, t] of Object.entries(left)) add(name, t);
  if (state?.auto && state.from) add(state.from, state.resetsAt);
  return out;
}

/** What an automatic swap is judged on. */
type SwapFacts = {
  accounts: Account[];
  current: Account | null;
  drains: Record<string, AccountDrain | undefined>;
  state: AccountState | null;
  now: number;
  /** The accounts logged out, by name (dispatch/login-check.ts): never moved to. */
  loggedOut?: ReadonlySet<string>;
  /** What was last known of each account on this machine, however old (usage's `last`), by name. */
  lasts?: Record<string, LastUse | undefined>;
  /** The machine records (machinesNow's), their readings and last figures counting as a start's pick has them. */
  fleet?: Record<string, MachineRecord>;
};

/**
 * The account an automatic swap may move to: the other account with the lowest percent (a tie keeps the
 * list's order) over the usable ones only: under its own drain line, with no rate-limit stall holding in it
 * (whatever its percent), not logged out, and not one an automatic swap left (leftAccounts) before its
 * reset. An account's percent is read as a start's pick reads it (usableAccounts; RISA-5155): its reading, a
 * machine record's in FLEET when newer, and with none its last figure whose window hasn't reset (LASTS, or a
 * machine record's when higher); with none of those it counts as unused. Null when none is usable. Pure.
 */
export function usableTarget({
  accounts,
  current,
  drains,
  state,
  now,
  loggedOut,
  lasts = {},
  fleet = {},
}: SwapFacts): Account | null {
  const left = leftAccounts(state, now);
  const usable = accounts.flatMap((a, i) => {
    if (a.name === current?.name) return [];
    if (Object.hasOwn(left, a.name) || loggedOut?.has(a.name)) return [];
    const d = drains[a.name];
    const r = headroomReading(a.name, d?.usage, fleet, now);
    if (r.stalled) return [];
    const known = [lastPercent(lasts[a.name], now), r.last].filter((p) => p !== null);
    const p = r.percent ?? (known.length ? Math.max(...known) : null);
    return p === null || !d || p < d.line ? [{ a, i, p: p ?? 0 }] : [];
  });
  usable.sort((x, y) => x.p - y.p || x.i - y.i);
  return usable[0]?.a ?? null;
}

/** LAST's fullest window not reset by NOW, in percent; null with none. Pure. */
function lastPercent(
  last: { windows?: { percent: number; resetsAt: unknown }[] } | null | undefined,
  now: number,
): number | null {
  const percents = (last?.windows ?? []).filter((w) => (msOf(w.resetsAt) ?? 0) > now).map((w) => w.percent);
  return percents.length ? Math.max(...percents) : null;
}

/**
 * One account's reading for headroomAccount: the local merged reading (READING), or the
 * newest machine record's entry for NAME in FLEET when that record is newer than the local
 * reading (or the local one knows nothing) and its reset hasn't passed; an entry with no
 * percent and no stall says nothing, and is passed by. `last`: the highest last figure any
 * machine's record gives whose window hasn't reset; `limited`: one says a limit a session left it at holds,
 * and no machine's figure of the account (a record's `changedAt`, or CHANGED, this machine's own) has changed
 * since that limit was met (RISA-5158: the account answered somewhere; a record that says neither when the
 * limit was met nor when its figures changed, an older release's, holds as before). `unsaid`: a record no
 * older than STALEMS names the account with no figure and doesn't say its last (an older release's), so how
 * used it is isn't known (RISA-5156: a stale record's silence says nothing). `from`: the machine whose
 * record gave it, null for the local reading. Pure.
 */
function headroomReading(
  name: string,
  reading: AccountReading | null | undefined,
  fleet: Record<string, MachineRecord>,
  now: number,
  { changed = null, staleMs = Infinity }: { changed?: number | null; staleMs?: number } = {},
): {
  percent: number | null;
  stalled: boolean;
  from: string | null;
  last: number | null;
  limited: boolean;
  unsaid: boolean;
} {
  const localAt = reading?.known ? msOf(reading.at) : null;
  let last: number | null = null;
  let unsaid = false;
  /** When each limit that still holds was met (else its record's last change; null: not said). */
  const limits: (number | null)[] = [];
  let newest = changed;
  let best: { at: number; machine: string; entry: MachineRecord["accounts"][number] } | null = null;
  for (const [machine, r] of Object.entries(fleet ?? {})) {
    const entry = (r?.accounts ?? []).find((a) => a?.name === name);
    const at = msOf(r?.at);
    if (!entry || at === null) continue;
    const figure = lastPercent(entry.last, now);
    if (figure !== null) last = Math.max(last ?? 0, figure);
    const change = msOf(entry.last?.changedAt);
    if (change !== null) newest = Math.max(newest ?? change, change);
    if ((msOf(entry.last?.limitedUntil) ?? 0) > now) limits.push(msOf(entry.last?.limitedAt) ?? change);
    if (typeof entry.fiveHour !== "number" && typeof entry.sevenDay !== "number" && !entry.stalled) {
      if (!entry.last && now - at <= staleMs) unsaid = true;
      continue;
    }
    const resets = msOf(entry.resetsAt);
    if (resets !== null && resets <= now) continue;
    if (localAt !== null && at <= localAt) continue;
    if (!best || at > best.at) best = { at, machine, entry };
  }
  const limited = limits.some((met) => met === null || newest === null || newest <= met);
  if (best) {
    const ps = [best.entry.fiveHour, best.entry.sevenDay].filter((p) => typeof p === "number");
    return {
      percent: ps.length ? Math.max(...ps) : null,
      stalled: best.entry.stalled === true,
      from: best.machine,
      last,
      limited,
      unsaid,
    };
  }
  const stalls = Array.isArray(reading?.stalled) ? reading.stalled : [];
  return {
    percent: readingPercent(reading, now),
    stalled: stalls.some((s) => s?.error !== SWAP_ERROR),
    from: null,
    last,
    limited,
    unsaid,
  };
}

/** What headroomAccount reads of each account, by name. */
export type HeadroomFacts = {
  accounts: Account[];
  readings?: Readings;
  /** What was last known of each account on this machine, however old (usage's `last`), by name. */
  lasts?: Record<string, LastUse | undefined>;
  fleet?: Record<string, MachineRecord>;
  budgets?: Budgets | null;
  lanesByAccount?: Record<string, number>;
  /** The lanes on each account before a step's own moves (laneAccountStep); unset: LANESBYACCOUNT. */
  settledLanes?: Record<string, number>;
  /** How old a machine record may be for its silence about an account to count (fleet's stale time); unset: any age. */
  recordStaleMs?: number;
  drains?: Record<string, number | AccountDrain | undefined>;
  /** What DRAINS' lines are, in words: the drain lines, unless the start may go on to the stop lines. */
  lineName?: "drain" | "stop";
  /** The accounts logged out, by name (dispatch/login-check.ts). */
  loggedOut?: ReadonlySet<string>;
  /** The model the start runs on; unset: not known, so no model's own limit passes an account over. */
  model?: string;
  now: number;
};

/** A usable account as the picks weigh it: its place in the config, its reading, the percent it counts at. */
export type Usable = {
  a: Account;
  i: number;
  r: ReturnType<typeof headroomReading>;
  percent: number | null;
  unsure: boolean;
};

/**
 * The accounts a start may open on, in the config's order, and a line for each one passed over. Pure. The
 * one test every mode's pick shares: among ACCOUNTS, those logged out (LOGGEDOUT), stalled (one a session
 * left at its limit too: LASTS, and a machine record's while no machine has a fresh reading), where a session of
 * this machine met the own limit of the start's MODEL (RISA-5612), at or over
 * their drain line (DRAINS, by name: the line in percent, or an AccountDrain's `line`), or with as many lanes
 * (LANESBYACCOUNT) as their fleet budget (BUDGETS, budgets.ts) allows are passed over. A reading in any
 * machine's record (FLEET, machinesNow's, by account name) counts over the local one (READINGS: each
 * account's merged reading, by name) when newer; an account with no reading counts at its last figure
 * (LASTS, or a machine record's when higher), for the drain line too. `unsure`: a fresh record (RECORDSTALEMS)
 * names it without saying its last figure while this machine holds no unreset one either (RISA-5156), or
 * lanes are on it with no figure at all (a read that fails), counted as they stood before a step's own moves
 * (SETTLEDLANES, RISA-5157; the budget's test counts each move).
 */
export function usableAccounts({
  accounts,
  readings = {},
  lasts = {},
  fleet = {},
  budgets = null,
  lanesByAccount = {},
  settledLanes = lanesByAccount,
  recordStaleMs,
  drains = {},
  lineName = "drain",
  loggedOut,
  model,
  now,
}: HeadroomFacts): { usable: Usable[]; passed: string[] } {
  const passed: string[] = [];
  const usable: Usable[] = [];
  for (const [i, a] of (accounts ?? []).entries()) {
    const own = lastPercent(lasts[a.name], now);
    const r = headroomReading(a.name, readings[a.name], fleet, now, {
      changed: lasts[a.name]?.changedAt ?? null,
      staleMs: recordStaleMs,
    });
    const known = [own, r.last].filter((p) => p !== null);
    const percent = r.percent ?? (known.length ? Math.max(...known) : null);
    const limited = (lasts[a.name]?.limitedUntil ?? 0) > now || (r.percent === null && r.limited);
    const spent = modelLimit(readings[a.name], model);
    const d = drains[a.name];
    const line = typeof d === "number" ? d : typeof d?.line === "number" ? d.line : null;
    const budget = budgets?.budgets?.find((b) => b.account === a.name);
    const lanes = lanesByAccount[a.name] ?? 0;
    // Not idle, or not known to be: lanes on it with no figure at all (a read that fails), or a record that doesn't say.
    const settled = settledLanes[a.name] ?? 0;
    const unsure = r.percent === null && ((r.unsaid && own === null) || (percent === null && settled > 0));
    if (loggedOut?.has(a.name)) passed.push(`${a.name} logged out`);
    else if (r.stalled || limited) passed.push(`${a.name} stalled`);
    else if (spent) passed.push(`${a.name}'s own ${spent.model} limit is spent`);
    else if (line !== null && percent !== null && percent >= line)
      passed.push(`${a.name} at ${Math.round(percent)}%, at or over its ${lineName} line ${line}%`);
    else if (budget && lanes >= budget.lanes)
      passed.push(`${a.name} at its budget's ${budget.lanes} lane${budget.lanes === 1 ? "" : "s"}`);
    else usable.push({ a, i, r, percent, unsure });
  }
  return { usable, passed };
}

/** How used a usable account reads, in words. */
export function readingText({ r, percent, unsure }: Usable): string {
  const source = r.percent === null ? " when last read" : r.from ? ` (${r.from}'s record, newer)` : "";
  return percent === null
    ? `no reading${unsure ? "" : ", taken as unused"}`
    : `${Math.round(percent)}% used${source}`;
}

/**
 * The account a new start opens on: the one with the most headroom. Pure. Of the usable accounts
 * (usableAccounts), the lowest of each one's highest window percent (readingPercent); one with no reading
 * and no last figure counts as unused (0), as swapTarget has it; an unsure one sorts after the others; a
 * tie keeps the config's order. Null with no accounts, or when every one is passed over.
 */
export function headroomAccount(facts: HeadroomFacts): { account: Account; why: string } | null {
  if (!facts.accounts?.length) return null;
  const { usable, passed } = usableAccounts(facts);
  if (!usable.length) return null;
  usable.sort(
    (x, y) => Number(x.unsure) - Number(y.unsure) || (x.percent ?? 0) - (y.percent ?? 0) || x.i - y.i,
  );
  const reading = readingText(usable[0]);
  const head = usable.length > 1 ? `the most headroom, ${reading}` : `the one usable, ${reading}`;
  return {
    account: usable[0].a,
    why: `${head}${passed.length ? `; passed over ${passed.join(", ")}` : ""}`,
  };
}

/** A lane's move: its session, the account it leaves and the one it takes, and when (ISO). */
export type LaneChange = { name: string; from: string; account: string; accountAt: string };

/**
 * The lane's account (fleet-placement, RISA-1194): each live managed lane in LANES (its
 * session's name and its record's `account`) whose account, listed in ACCOUNTS, is at or
 * over SWAPLINE on a window not yet reset, logged out (LOGGEDOUT), or stalled (headroomReading: the local reading in
 * READINGS, another machine's record in FLEET counting when newer), moves to the
 * headroomAccount pick among the other accounts (DRAINS, BUDGETS and the lanes on each:
 * LANESBYACCOUNT, else LANES' own count, each move counted for the budgets, while whether an account is
 * idle reads the lanes as they stood before this step, RISA-5157); none moves with no usable
 * other. ONTO (an account name; the machine-locked mode's default account) restricts the
 * targets to that one: a lane on it already, or with it unusable, stays. Unset, as above. A
 * lane with no record account, or one not listed, is left as it is. Pure.
 */
export function laneAccountStep({
  lanes,
  accounts,
  readings = {},
  lasts = {},
  fleet = {},
  budgets = null,
  lanesByAccount,
  drains = {},
  loggedOut,
  recordStaleMs,
  swapLine,
  now,
  onto,
}: HeadroomFacts & {
  lanes: { name: string; account?: unknown }[];
  swapLine: number;
  onto?: string;
}): { changes: LaneChange[]; lines: string[] } {
  const changes: LaneChange[] = [];
  const lines: string[] = [];
  if (!accounts?.length) return { changes, lines };
  const count: Record<string, number> = { ...(lanesByAccount ?? {}) };
  if (!lanesByAccount)
    for (const l of lanes) if (typeof l.account === "string") count[l.account] = (count[l.account] ?? 0) + 1;
  const settledLanes = { ...count };
  for (const lane of lanes) {
    const from = accounts.find((a) => a.name === lane.account);
    if (!from) continue;
    const r = headroomReading(from.name, readings[from.name], fleet, now);
    const over = r.percent !== null && r.percent >= swapLine;
    const out = loggedOut?.has(from.name) === true;
    if (!over && !r.stalled && !out) continue;
    const pick = headroomAccount({
      accounts: accounts.filter((a) => a.name !== from.name && (onto === undefined || a.name === onto)),
      readings,
      lasts,
      fleet,
      budgets,
      lanesByAccount: count,
      settledLanes,
      recordStaleMs,
      drains,
      loggedOut,
      now,
    });
    if (!pick) continue;
    const to = pick.account.name;
    count[from.name] = Math.max(0, (count[from.name] ?? 0) - 1);
    count[to] = (count[to] ?? 0) + 1;
    changes.push({ name: lane.name, from: from.name, account: to, accountAt: new Date(now).toISOString() });
    const why = out
      ? `${from.name} logged out`
      : r.stalled
        ? `${from.name} stalled`
        : `${from.name} at ${Math.round(r.percent as number)}%, at or over the swap line ${swapLine}%`;
    lines.push(`${lane.name}: account ${from.name} -> ${to} (${why}; ${to} ${pick.why})`);
  }
  return { changes, lines };
}

/**
 * The automatic swap's decision: the account moved to, the one left, and that one's reset (ms).
 * `window` and `percent`: null when a rate-limit stall or a lost login (`loggedOut`) alone decided it.
 */
type SwapDecision = {
  swap: Account;
  from: string;
  why: string;
  window: string | null;
  percent: number | null;
  resetsAt: number | null;
  loggedOut?: boolean;
};

/**
 * Whether the current account is due a swap, a target aside: its windows at or over SWAPLINE (not yet reset),
 * its rate-limit stalls with a reset ahead, and whether it is logged out (LOGGEDOUT, RISA-4277); null with
 * none of them, or with no other account. Pure.
 */
export function swapDue({
  accounts,
  current,
  drains,
  now,
  loggedOut,
  swapLine,
}: Pick<SwapFacts, "accounts" | "current" | "drains" | "now" | "loggedOut"> & { swapLine: number }) {
  if (!current || accounts.length < 2) return null;
  const usage = drains[current.name]?.usage;
  const windows = [
    { label: "5h", w: usage?.fiveHour },
    { label: "7d", w: usage?.sevenDay },
  ];
  const over = windows.flatMap(({ label, w }) =>
    w != null &&
    typeof w.percent === "number" &&
    w.percent >= swapLine &&
    !(w.resetsAt != null && w.resetsAt <= now)
      ? [{ label, w }]
      : [],
  );
  const stalls = (Array.isArray(usage?.stalled) ? usage.stalled : []).flatMap((s) =>
    s.error !== SWAP_ERROR && s.resetsAt !== null && s.resetsAt > now ? [s.resetsAt] : [],
  );
  return over.length || stalls.length || loggedOut?.has(current.name) ? { over, stalls } : null;
}

/**
 * The automatic swap. Pure. The current account's reading (DRAINS' entry for it: its own
 * account's, never the dispatcher's environment's) at or over SWAPLINE on its 5-hour or weekly
 * window (not yet reset), or a rate-limit stall on it (never a swap's own) whose reset is ahead,
 * its percents often unknown by then (RISA-4655), or its login gone (RISA-4277), and a usable target (usableTarget): the swap,
 * its `why`, and the old account's reset (the latest of the windows over the line and the stalls;
 * null unknown), which keeps an automatic swap from moving back to it before then. Else null.
 */
export function autoSwapDecision({
  accounts,
  current,
  drains,
  state,
  now,
  swapLine,
  loggedOut,
  lasts,
  fleet,
}: SwapFacts & { swapLine: number }): SwapDecision | null {
  const due = swapDue({ accounts, current, drains, now, loggedOut, swapLine });
  if (!current || !due) return null;
  const { over, stalls } = due;
  const target = usableTarget({ accounts, current, drains, state, now, loggedOut, lasts, fleet });
  if (!target) return null;
  const resets = [...over.map((o) => o.w.resetsAt).filter((t) => typeof t === "number"), ...stalls];
  if (!over.length)
    return {
      swap: target,
      from: current.name,
      why: `${current.name} ${stalls.length ? "stopped on a rate limit" : "is logged out"} (automatic)`,
      window: null,
      percent: null,
      resetsAt: resets.length ? Math.max(...resets) : null,
      loggedOut: !stalls.length,
    };
  const { label: window, w } = over.reduce((a, b) => (b.w.percent > a.w.percent ? b : a));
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
 */
export function autoSwapState(state: AccountState | null, decision: SwapDecision, now: number): AccountState {
  const resetsAt = decision.resetsAt === null ? null : new Date(decision.resetsAt).toISOString();
  const left: Record<string, string> = {};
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
 * `swap`'s lines: the move, and what follows it. GRACEMIN: the dispatcher's grace
 * (drain-facts.ts swapGraceMs), in minutes. Pure.
 */
export function swapText(
  from: Account,
  to: Account,
  why: string,
  { graceMin = 15 }: { graceMin?: number } = {},
): string {
  return [
    `Swapped to ${to.name} (${to.dir}) from ${from.name}: ${why}.`,
    `New sessions, and each rotation, open on ${to.name}'s folder (a repo's own claudeConfigDir still wins).`,
    `Each orchestrator, planner, backlog and inbox session still on ${from.name} is told at its next tool call, once, how to hand off.`,
    `While an orchestrator or planner the dispatcher started is still on ${from.name}, nothing new starts, is planned or reopens; one still there ${graceMin} minutes after the swap (RISA_SWAP_GRACE_MIN) is ended at a safe point (a landing first finishes) and reopened fresh on ${to.name}.`,
    `A backlog, inbox or hand-opened session is never ended: one still on ${from.name} then is named in one report.`,
    "",
  ].join("\n");
}
