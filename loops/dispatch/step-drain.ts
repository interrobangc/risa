// The drain's acts as a step of the tick (RISA-5075), beside the pick. In order: the automatic account swap
// (the swap itself moves the sessions from the next tick on), one report of an unknown reading, the sessions
// whose own account is limited ended, then those still on a swap's old account past its grace. What becomes
// of each is scheduling's to say (drain-rules.ts), from drain-reading.ts; step-end.ts ends them. A landing is
// never stopped, and a backlog, inbox or hand-opened session never ended: one report names them.
import { toolCmd } from "../config/config.ts";
import { journalOf } from "../landing/door.ts";
import {
  LIMITED_ERROR,
  SWAP_ERROR,
  autoSwapState,
  drainSettings,
  fallbackAccount,
  limitActions,
  planOf,
  readAllowance,
  sessionAccount,
  sessionDrains,
  swapGraceMs,
} from "../scheduling/door.ts";
import type { Drain } from "../scheduling/door.ts";
import { span } from "../shared/span.ts";
import { readReadings, staleMsOf } from "../usage/door.ts";
import { drainSessions, landingSessions, stallsOf } from "./drain-reading.ts";
import type { AccountsNow, AutoSwap, SwapNow } from "./drain-reading.ts";
import { headlessNames } from "./end-session.ts";
import { readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import { actOnEnds, reportDrain, sayEnds } from "./step-end.ts";
import type { EndMark, Ending } from "./step-end.ts";
import type { Say, Step, StepFacts } from "./step.ts";

type Facts = Pick<StepFacts, "p" | "g" | "env" | "handed"> & { mode: { dryRun: boolean } };
/** The limits as the tick read them, before the pick. */
export type Limits = {
  drain: Drain;
  /** The account it judges by. */
  acct: Pick<AccountsNow, "account" | "lockUnread">;
  auto: AutoSwap | null;
  swap: SwapNow | null;
  /** The line of a swap that couldn't be read, or null. */
  swapError?: string | null;
};
type Stored = NonNullable<DispatchState["drain"]>;

// ---- the automatic swap --------------------------------------------------------------

/** What the automatic swap AUTO says: its line, a dry run's, and its report. Null: it swaps nothing. Pure. */
export function autoSwapWords(auto: Pick<AutoSwap, "decision" | "auto"> | null, graceMs: number) {
  const d = auto?.decision;
  if (!auto || !d) return null;
  const from = auto.auto.current.name;
  const to = d.swap.name;
  const until = d.resetsAt === null ? "its reset" : `its reset (${new Date(d.resetsAt).toISOString()})`;
  const cause = d.loggedOut
    ? `${from} is logged out`
    : d.window === null
      ? `${from} stopped on a rate limit`
      : `${from}'s ${d.window} window reached ${d.percent}%`;
  return {
    would: `account swap: would swap to ${to} from ${from}: ${d.why}`,
    did: `account swap: swapped to ${to} from ${from}: ${d.why}`,
    report: `Automatic account swap: ${cause}, so the machine moved to ${to}. New sessions and rotations open on ${to}; orchestrators and planners still on ${from} hand off, and are ended past the ${span(graceMs)} grace and reopened on ${to}; backlog, inbox and hand-opened sessions are told, never ended. No automatic swap moves back to ${from} ${d.loggedOut ? "while it is logged out" : `before ${until}`}.`,
  };
}

/** Moves the machine to AUTO's account; whether it did. */
export function swapOver(
  auto: AutoSwap | null,
  { dryRun, now, graceMs }: { dryRun: boolean; now: number; graceMs: number },
  door: Pick<StepDoor, "swapAccount" | "report">,
  say: Say,
): boolean {
  const words = autoSwapWords(auto, graceMs);
  if (!auto?.decision || !words) return false;
  if (dryRun) {
    say(words.would);
    return false;
  }
  // Every unexpired exclusion kept, by account (RISA-1154).
  door.swapAccount(auto.auto.file, autoSwapState(auto.auto.state, auto.decision, now));
  say(words.did);
  reportDrain(words.report, door, say);
  return true;
}

// ---- an unknown reading --------------------------------------------------------------

/** Reports an unknown reading once an incident: whether it is reported by now, and whether it was just now. */
export function reportUnknown(
  drain: Pick<Drain, "unknown" | "why">,
  { before, dryRun }: { before: boolean; dryRun: boolean },
  door: Pick<StepDoor, "report">,
  say: Say,
) {
  if (!drain.unknown || before) return { reported: drain.unknown, acted: false };
  if (dryRun) {
    say("usage: would report an unknown reading");
    return { reported: false, acted: false };
  }
  const text = `The usage reading is unknown (${drain.why}) while sessions are live: the dispatcher can't drain before a limit. Check the sessions' status lines (${toolCmd.prd} usage).`;
  const filed = reportDrain(text, door, say);
  if (filed) say("usage: reported an unknown reading");
  return { reported: filed, acted: filed };
}

// ---- the sessions on a limited account -----------------------------------------------

/** Each session's account and its own drain. */
function ownDrains({ p, g, env }: Facts, { acct: { account }, auto }: Limits) {
  const readings = readReadings(p.usage);
  // Each session's CLI (its record's): one with no reading is judged by its program's own account, where it has one.
  const clis: Record<string, string | undefined> = {};
  for (const r of g.records) if (typeof r.record.cli === "string") clis[r.name] = r.record.cli;
  const names = g.records.map((r) => r.name);
  const drains = sessionDrains(readings, names, {
    ...drainSettings(env),
    now: g.facts.now,
    staleMs: staleMsOf(env),
    account,
    clis,
    planOf: (a) => planOf(a, env),
    env,
    backup: (a, name) => (auto?.backup.has(a) && auto.moving.has(name)) ?? false,
  });
  const accountOf = (name: string) =>
    sessionAccount(readings, name, fallbackAccount(clis[name], account, env));
  return { readings, drains, accountOf };
}

/**
 * The mark of SESSION, ended at a limit. One on a swap's old account is marked `swap`: resumed at once on
 * the current one (RISA-1147), and so is one that this tick's automatic swap (SWAPPED) moves off its account
 * (RISA-1152). OWN: its account; its own drain's reset. Pure.
 */
export function limitMark(
  session: string,
  { drain, acct, auto, swap }: Limits,
  {
    own,
    resetsAt,
    swapped,
    now,
  }: {
    own: string | null;
    resetsAt?: number | null;
    swapped: boolean;
    now: number;
  },
): EndMark {
  const moved =
    (swap ? Object.hasOwn(swap.step.old, session) : false) ||
    (swapped && (auto?.moving.has(session) ?? false) && own === acct.account);
  if (!moved)
    return {
      error: LIMITED_ERROR,
      resetsAt: resetsAt === undefined ? drain.resetsAt : resetsAt,
      account: own,
    };
  return {
    error: SWAP_ERROR,
    resetsAt: now,
    account: own,
    to: swap?.swap.account ?? auto?.decision?.swap.name,
  };
}

/** The process table, or null: a line says why it can't be read. */
function tableOf(g: Facts["g"], say: Say) {
  try {
    return g.processes();
  } catch (e) {
    say(`drain: reading the process list failed: ${(e as Error).message}`);
    return null;
  }
}

type Ended = { acted: boolean; reported: string[] };

/** Ends the managed sessions whose own account is limited. REPORTED: those named in this incident already. */
function endLimited(
  facts: Facts,
  limits: Limits,
  { swapped, before }: { swapped: boolean; before: string[] },
  door: StepDoor,
  say: Say,
): Ended {
  const { p, g, env, mode } = facts;
  const { drain } = limits;
  const now = g.facts.now;
  const { readings, drains, accountOf } = ownDrains(facts, limits);
  const limited =
    drain.state === "limited" || g.records.some((r) => r.live && drains[r.name]?.state === "limited");
  if (!limited) return { acted: false, reported: [] };
  const what = "usage limited";
  const table = tableOf(g, say);
  const sessions = drainSessions(g);
  if (!table && sessions.some((s) => s.live && s.managed)) {
    // A landing can't be told apart: none is ever stopped, so nothing is ended.
    say(`${what}: the process table can't be read, so nothing is ended this tick`);
    return { acted: false, reported: before };
  }
  const journal = () => journalOf({ env, root: p.loops });
  const landing = landingSessions({ sessions, table, journal, out: say, what });
  const stalls = stallsOf(readings);
  const actions = limitActions({ sessions, landing, stalls, reported: before, drain, drains, now });
  if (mode.dryRun) {
    sayEnds(actions, what, say);
    return { acted: false, reported: before };
  }
  const how: Ending = {
    what,
    never: "opened by hand, or backlog or inbox",
    markOf: (name) =>
      limitMark(name, limits, { own: accountOf(name), resetsAt: drains[name]?.resetsAt, swapped, now }),
    headless: headlessNames(g),
    now,
    ending: () => g.processes.stale(),
  };
  const did = actOnEnds(actions, how, door, say);
  return { acted: did.acted, reported: [...before, ...did.reported] };
}

// ---- the sessions on a swap's old account --------------------------------------------

/** Ends the managed sessions still on SWAP's old account past the grace, and notes who was reported. */
export function endSwapped(
  { step, swap, reported, table, stored }: SwapNow,
  { dryRun, now, headless }: { dryRun: boolean; now: number; headless: ReadonlySet<string> },
  door: StepDoor,
  say: Say,
): boolean {
  const what = "account swap";
  if (!table && step.actions.some((a) => a.type === "end" || a.type === "kill"))
    // A landing can't be told apart: none is ever stopped, so nothing is ended.
    say(`${what}: the process table can't be read, so nothing is ended this tick`);
  const actions = table ? step.actions : step.actions.filter((a) => a.type === "wait" || a.type === "report");
  if (dryRun) {
    sayEnds(actions, what, say);
    return false;
  }
  const how: Ending = {
    what,
    never: "backlog, inbox or opened by hand",
    markOf: (name) => ({
      error: SWAP_ERROR,
      resetsAt: now,
      account: step.old[name] ?? null,
      to: swap.account,
      kept: step.kept.includes(name),
    }),
    headless,
    now,
    then: `: to be reopened on ${swap.account}`,
  };
  const did = actOnEnds(actions, how, door, say);
  if (!stored || did.reported.length)
    door.update((s) => void (s.swap = { at: swap.at, reported: [...reported, ...did.reported] }));
  return did.acted;
}

// ---- the step ------------------------------------------------------------------------

/** The line for a drain that changed since PREV, or null. Pure. */
export function changedLine(prev: Stored, drain: Drain): string | null {
  const fresh = prev.state !== drain.state && (prev.state !== undefined || drain.state !== "normal");
  const allowed = (prev.allow ?? null) !== (drain.allow ?? null) && drain.state === "draining";
  return fresh || allowed ? `usage: now ${drain.state}: ${drain.why}` : null;
}

/** What a dry run says of the stored allowance ALLOWED. Pure. */
function allowanceLine(allowed: string, state: Drain["state"]): string {
  const does = {
    draining: "starts, plans, reopens and resumes past the drain line",
    limited: "ended at the stop: nothing starts",
    normal: "not in use: under the drain line",
  };
  return `usage: allowance: ${allowed} (${toolCmd.prd} dispatch --allow) ${does[state]}`;
}

/** Keeps the drain in the state when it, or what was done about it, changed since PREV. */
export function keepDrain(prev: Stored, next: Stored, acted: boolean, door: Pick<StepDoor, "update">) {
  const same =
    prev.state === next.state &&
    prev.unknownReported === next.unknownReported &&
    (prev.allow ?? null) === next.allow;
  if (acted || !same) door.update((s) => void (s.drain = next));
}

/** Paused, limited or away from the home as well: what is limited is ended whatever holds the pick. */
export const drainStep: Step<Limits, boolean, Facts> = {
  name: "usage",
  runs: () => true,
  fails: "said",
  step(facts, limits, say) {
    const { p, g, env, mode } = facts;
    const { drain, acct, auto, swap, swapError } = limits;
    if (swapError) say(swapError);
    const { dryRun } = mode;
    const now = g.facts.now;
    const door = stepDoor(facts);
    const prev = readState(p.state).drain ?? {};
    const swapped = swapOver(auto, { dryRun, now, graceMs: swapGraceMs(env) }, door, say);
    const unknown = reportUnknown(drain, { before: prev.unknownReported === true, dryRun }, door, say);
    const ended = endLimited(facts, limits, { swapped, before: prev.reported ?? [] }, door, say);
    // With the fleet's lock unread its sessions may be where they belong: they wait for a tick that reads it.
    const moved =
      swap && !acct.lockUnread
        ? endSwapped(swap, { dryRun, now, headless: headlessNames(g) }, door, say)
        : false;
    const acted = swapped || unknown.acted || ended.acted || moved;
    if (!dryRun) {
      const { state, allow = null } = drain;
      const next = { state, unknownReported: unknown.reported, reported: ended.reported, allow };
      keepDrain(prev, next, acted, door);
    }
    const line = changedLine(prev, drain);
    if (line) say(line);
    const allowed = dryRun ? readAllowance(p.allow) : null;
    if (allowed) say(allowanceLine(allowed, drain.state));
    return acted;
  },
};
