// The keep-alive as steps of the tick (RISA-5075), beside the pick: it takes
// no slot, so the pick's action still happens. keep-alive.ts decides for each kept kind; a dead one is
// opened, and one that keeps dying is asked about, through the step's door. The inbox session that can't
// open, its folder not trusted yet, is reported once.
import { randomUUID } from "node:crypto";
import { isSessionSeat } from "../fleet/door.ts";
import type { Drain } from "../scheduling/door.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { MAX_QUICK_DEATHS, keepAliveDecision, keepOpenStale } from "./keep-alive.ts";
import type { KeepDecision, KeepOpenFacts, ToldLimit } from "./keep-alive.ts";
import { MachineConfigError, loadMachineConfig } from "../config/machine.ts";
import { Refusal } from "../providers/door.ts";
import {
  areaOf,
  inboxDirOf,
  inboxUntrusted,
  keptModel,
  programFor,
  recordChangedAt,
} from "../sessions/door.ts";
import { leadFields } from "./lead-door.ts";
import { startHeld } from "./login-check.ts";
import type { Logins } from "./login-check.ts";
import {
  COORDINATOR_KIND,
  KEEP_SESSION,
  TENDER_KIND,
  keptKinds,
  sessionsKept,
} from "../shared/dispatch-names.ts";
import { clock, envAccount } from "../usage/door.ts";
import type { ModelLimit } from "../usage/door.ts";
import { modelLimitOn, modelLimitWhere } from "./model-limit.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import { keptOf } from "./step-area-leads.ts";
import type { KeptLead } from "./step-area-leads.ts";
import type { SeatsNow } from "./step-seats.ts";
import type { Mode, Say, Step, StepFacts } from "./step.ts";
import { thisMachine } from "../store/live-backend.ts";

/** Whether the untrusted inbox (WHY, null: it opens) is to be reported, or its last report forgotten. Pure. */
export const inboxReport = (why: string | null, reported: boolean): "report" | "forget" | "none" =>
  why ? (reported ? "none" : "report") : reported ? "forget" : "none";

/** Files the report of WHY through DOOR, or forgets the last one. Returns whether it filed one. */
export function actOnInbox(why: string | null, reported: boolean, door: StepDoor, say: Say): boolean {
  const what = inboxReport(why, reported);
  if (what === "forget") door.update((s) => void delete s.inboxReported);
  if (what !== "report") return false;
  const text = `The inbox session can't open: ${why}. Until then the dispatcher doesn't keep it open.`;
  const failed = door.report({ topic: "dispatch", text, session: KEEP_SESSION });
  if (failed !== null) {
    say(`keep-alive inbox: filing the report failed: ${failed}`);
    return false;
  }
  door.update((s) => void (s.inboxReported = true));
  say("keep-alive inbox: reported it can't open");
  return true;
}

/** The program `risa inbox` opens on by the machine's setting, at every start; undefined, SAID, when that can't be told. */
export function inboxProgram(env: NodeJS.ProcessEnv, say: Say): string | undefined {
  try {
    const machine = loadMachineConfig({ env });
    return programFor({ role: null, asked: machine?.sessions?.inboxModel, machine }).cli;
  } catch (e) {
    if (!(e instanceof Refusal || e instanceof MachineConfigError)) throw e;
    say(`keep-alive inbox: its program can't be told, the default one's trust is read: ${e.message}`);
    return undefined;
  }
}

/** Why the inbox session isn't opened yet: its folder isn't trusted (the program's own files, only read). */
export type InboxTrust = { untrusted: string | null };
export const inboxTrustStep: Step<object, InboxTrust> = {
  name: "keep-alive inbox",
  runs: (mode) => !mode.hubDown,
  fails: "throws",
  step: ({ g, env }, _earlier, say) => ({
    untrusted: inboxUntrusted(inboxDirOf(g.records.find((r) => r.name === "inbox")?.record, env), {
      cli: inboxProgram(env, say),
    }),
  }),
};

/**
 * One report while the inbox session can't open (UNTRUSTED: sessions' line, naming the folder and the
 * command); a tick with it trusted clears the record, so a later untrusted spell reports again.
 */
export const inboxReportStep: Step<{ untrusted: string | null }> = {
  name: "keep-alive inbox",
  runs: (mode) => !mode.hubDown,
  fails: "said",
  step(facts, { untrusted }, say) {
    const reported = readState(facts.p.state).inboxReported === true;
    if (!facts.mode.dryRun) return actOnInbox(untrusted, reported, stepDoor(facts), say);
    if (inboxReport(untrusted, reported) === "report") say("keep-alive inbox: would report it can't open");
    return false;
  },
};

/** INBOXHELD: why the inbox session can't open here. TICK: the account state as the tick read it. */
type Earlier = {
  drain: Drain;
  logins: Logins | null | undefined;
  inboxHeld: string | null;
  tick: KeepOpenFacts;
  /** Another machine was read as the project's lead: the leads of areas are its to open, but those asked for with `--here`. */
  away: boolean;
  /** Whose each standing session is to open. */
  seats: SeatsNow;
  /** The project shares the main backlog chat, so none of its own is kept. */
  shared: boolean;
  /** The open leads of areas, each kept as the backlog session is; none when they weren't read. */
  leads?: KeptLead[];
};
/** What the keep-alive did: the kinds it opens this tick, for the session requests, and what it decided of each. */
export type Kept = { acted: boolean; opening: string[]; decisions: KeepDecision[] };

/** The kind whose account and model session KIND opens on: a lead's, the backlog's. */
const opensAs = (kind: string) => (areaOf(kind) === null ? kind : "backlog");

/** Each kept kind that isn't this machine's to open, by why (its seat's, the lead's for an area's, the inbox's own lease), and each whose login is out. */
function unreadyOf(
  kinds: string[],
  { notLead, workOff }: Pick<Mode, "notLead" | "workOff">,
  here: string,
  { logins, inboxHeld, seats, leads = [] }: Earlier,
) {
  const unready: Record<string, string> = {};
  for (const [kind, { why }] of Object.entries(seats.of)) if (why) unready[kind] = why;
  // A lead is the project's too, and only one machine's at a time; one asked for with `--here` is that machine's.
  for (const { lead, elsewhere } of leads) {
    const gate = lead.here ? (lead.here === here ? workOff : `it stays on ${lead.here}`) : notLead;
    const why = gate ?? elsewhere;
    if (why) unready[lead.session] = why;
  }
  if (inboxHeld) unready.inbox = inboxHeld;
  const loginOut: Record<string, string> = {};
  for (const kind of kinds) {
    const why = startHeld(logins, opensAs(kind));
    if (why) loginOut[kind] = why;
  }
  return { unready, loginOut };
}

/** Whether KIND's record in DIR is there though the facts have none: one that can't be read is left out of them. */
function recordUnread(dir: string, kind: string) {
  try {
    return recordChangedAt(dir, kind) > 0;
  } catch (e) {
    // Anything but "no such file" says nothing of the session either.
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** What the decision is made from. */
function readKept({ p, g, env, mode }: StepFacts, earlier: Earlier): Parameters<typeof keepAliveDecision>[0] {
  const { drain } = earlier;
  const here = thisMachine(env);
  const pins = new Map((earlier.leads ?? []).map(({ lead }) => [lead.session, lead.here]));
  /** Whether the kept session K is another machine's to open. */
  const isAway = (k: string) => {
    if (isSessionSeat(k)) return earlier.seats.of[k].away;
    const pin = pins.get(k);
    return pin ? pin !== here : earlier.away && k !== "inbox";
  };
  const kinds = [
    ...keptKinds(env, { hub: hubConfigured(env), shared: earlier.shared }),
    ...(earlier.leads ?? []).map(({ lead }) => lead.session),
  ];
  return {
    kinds,
    ...unreadyOf(kinds, mode, here, earlier),
    away: kinds.filter(isAway),
    vacant: kinds.filter((k) => isSessionSeat(k) && earlier.seats.of[k].vacant),
    unread: kinds.filter(
      (kind) => !g.facts.sessions.some((s) => s.name === kind) && recordUnread(p.sessions, kind),
    ),
    sessions: g.facts.sessions,
    keep: keptOf(readState(p.state).keepAlive ?? {}, earlier.leads ?? []),
    // Draining or limited holds it: a kept session is a reopen. A pause doesn't: it stops new
    // topic work, not the standing sessions (RISA-2867).
    held: drain.state === "normal" ? null : `usage is ${drain.state}: ${drain.why}`,
    off: !sessionsKept(env),
    now: g.facts.now,
    work: g.facts.work,
  };
}

/** Says each of DECISIONS; on a real tick, not those that do nothing. */
function sayKept(decisions: KeepDecision[], dryRun: boolean, say: Say) {
  for (const { kind, action, why } of decisions) {
    if (action === "none") {
      if (dryRun) say(`keep-alive ${kind}: ${why}`);
      continue;
    }
    const would = dryRun && action === "open" && (kind === TENDER_KIND || kind === COORDINATOR_KIND);
    say(`keep-alive ${kind}: ${would ? "would open" : action} (${why})`);
  }
}

/** A kept session's model's own limit, and the account it is spent on. */
type Spent = ModelLimit & { account: string | null };

type Facts = {
  now: number;
  tick: KeepOpenFacts;
  /** The limit of KIND's own model, spent on the account it opens on; null: none known. */
  spent: (kind: string) => Spent | null;
  /** The limits told of already. */
  told?: ToldLimit[];
  leads?: KeptLead[];
  /** Whether the project's roles have seats, each taken before its session opens. */
  seated: boolean;
};

/**
 * TOLD as it stands at NOW: each until its limit ends, as read now. A limit a session met before a report's end is
 * the one it told of, its reset learned since, though that end has passed; one met after it is new. Those that ended go.
 */
export const toldNow = (
  told: ToldLimit[],
  now: number,
  limitOn: (t: ToldLimit) => ModelLimit | null,
): ToldLimit[] =>
  told
    .map((t) => {
      const limit = limitOn(t);
      const same = limit !== null && (limit.at ?? now) < t.until;
      return same ? { ...t, until: Math.max(t.until, limit.until) } : t;
    })
    .filter((t) => t.until > now);

/**
 * Reports that KIND opened on a model whose own limit is spent, once an account until that limit ends: it is never held
 * down, as the user would have none until then, and `/model` in it moves it (RISA-5613).
 */
function tellSpent(kind: string, limit: Spent, door: StepDoor, say: Say, now: number) {
  const reset = limit.resetsAt === null ? "its reset isn't known" : `it resets ${clock(limit.resetsAt, now)}`;
  const text = [
    `The ${kind} session was opened again on ${limit.model}, whose own weekly limit is spent (${reset}), so it stops at its first prompt.`,
    `To use it before then, type /model in that session and pick another model.`,
  ].join(" ");
  const failed = door.report({ topic: "dispatch", text, session: KEEP_SESSION });
  if (failed !== null) return say(`  ${kind}: filing the report on its model's limit failed: ${failed}`);
  const { account, model, until } = limit;
  door.update((s) => void (s.modelTold = [...(s.modelTold ?? []), { kind, account, model, until }]));
  say(`  ${kind}: its model's own limit is spent (${model}): reported, naming /model`);
}

/** Opens D's session, unless it came up or the account moved since the facts were read. Whether it tried. */
function openOne(
  { kind, deaths = 0 }: KeepDecision,
  { now, tick, spent, told, leads, seated }: Facts,
  door: StepDoor,
  say: Say,
) {
  // A session that came up since the facts were read keeps its record.
  if (door.isUp(kind)) {
    say(`  ${kind}: came up meanwhile, nothing opened`);
    return false;
  }
  // An account swap since the facts were read: nothing opens on stale facts.
  const stale = keepOpenStale(tick, { accountAt: door.accountAt() });
  if (stale) {
    say(`  ${kind}: nothing opened (${stale})`);
    return false;
  }
  // Closed, or given up by its request's own watch, since the tick read it.
  const lead = leads?.find((l) => l.lead.session === kind)?.lead;
  const gone = lead ? door.takeLead(lead, now) : null;
  if (gone) {
    say(`  ${kind}: nothing opened (${gone})`);
    return false;
  }
  // Its seat first, and only here, past every check of this machine's own: one that can't open it never has the seat.
  const launch = seated && isSessionSeat(kind) ? randomUUID() : null;
  const kept = launch && isSessionSeat(kind) ? door.takeSeat(kind, launch) : null;
  if (kept) {
    say(`  ${kind}: nothing opened (${kept})`);
    return false;
  }
  // Read before the open: the session's new process clears the stall its last one left.
  const limit = spent(kind);
  door.recordKept(kind, lead);
  const entry = { deaths, openedAt: now, ...(lead ? { request: lead.request } : {}) };
  door.update((s) => void (s.keepAlive = { ...s.keepAlive, [kind]: entry }));
  const { ok, said } = door.openKept(kind, launch);
  // A launch that failed keeps the entry just written (RISA-4117): past the start grace the
  // next decision counts it as a quick death, so MAX_QUICK_DEATHS of them file the ask.
  const count = `quick death ${deaths + 1} of ${MAX_QUICK_DEATHS}, read after the start grace`;
  say(`  ${kind}: ${ok ? said : `its launch failed (${said}), counted as a death (${count})`}`);
  const covers = (t: ToldLimit) =>
    t.kind === kind && t.account === limit?.account && t.model === limit.model && t.until > now;
  if (ok && limit && !told?.some(covers)) tellSpent(kind, limit, door, say, now);
  return true;
}

/** Files D's question and notes it. It waits, like the reopen question: an open burns usage. */
function askOne({ kind, deaths, text = "", options = [] }: KeepDecision, door: StepDoor, say: Say) {
  const asked = door.ask({ topic: kind, text, session: KEEP_SESSION, options, pinned: true });
  if ("failed" in asked) return say(`  filing the keep-alive ask failed: ${asked.said}`);
  const { id } = asked;
  door.update((s) => {
    s.keepAlive = { ...s.keepAlive, [kind]: { ...s.keepAlive?.[kind], deaths, asked: { id } } };
  });
  say(`  filed ask ${id}`);
}

/** Applies DECISIONS in order through DOOR. Returns whether it opened or asked. */
export function actOnKept(decisions: KeepDecision[], facts: Facts, door: StepDoor, say: Say): boolean {
  let acted = false;
  for (const d of decisions) {
    if (d.reset) door.update((s) => void delete s.keepAlive?.[d.kind]);
    if (d.action === "open") acted = openOne(d, facts, door, say) || acted;
    if (d.action !== "ask") continue;
    askOne(d, door, say);
    acted = true;
  }
  return acted;
}

/** The limit of each kept kind's own model where it opens; one that can't be read is SAID, and holds up no open. */
export function spentOf(
  { p, g, env }: Pick<StepFacts, "p" | "g" | "env">,
  leads: KeptLead[],
  say: Say,
): Facts["spent"] {
  const { now } = g.facts;
  return (kind) => {
    try {
      const lead = leads.find((l) => l.lead.session === kind)?.lead;
      const last = g.records.find((r) => r.name === kind)?.record ?? null;
      const record = lead ? { ...last, ...leadFields(lead, last) } : last;
      const as = opensAs(kind);
      const recorded =
        record && "account" in record && typeof record.account === "string" ? record.account : null;
      const model = keptModel(as, record, { env, machine: loadMachineConfig({ env }) });
      return modelLimitWhere({ p, kind: as, model, recorded, current: envAccount(env), env, now });
    } catch (e) {
      say(`  ${kind}: its model's limit wasn't read: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  };
}

/** The limits told of, brought up to date in the state on every tick, whether or not a session opens. */
function readTold(facts: StepFacts, say: Say): ToldLimit[] {
  const { p, g, env } = facts;
  const { now } = g.facts;
  const before = readState(p.state).modelTold ?? [];
  if (!before.length) return before;
  try {
    const told = toldNow(before, now, (t) => modelLimitOn({ p, ...t, env, now }));
    if (JSON.stringify(told) !== JSON.stringify(before))
      stepDoor(facts).update((s) => void (s.modelTold = told));
    return told;
  } catch (e) {
    say(`keep-alive: the limits told of weren't read again: ${e instanceof Error ? e.message : String(e)}`);
    return before;
  }
}

/** Paused or not, limited or not: its own decision holds what may not open. */
export const keepAliveStep: Step<Earlier, Kept> = {
  name: "keep-alive",
  runs: (mode) => !mode.hubDown,
  fails: "throws",
  step(facts, earlier, say) {
    const { dryRun } = facts.mode;
    const decisions = keepAliveDecision(readKept(facts, earlier));
    sayKept(decisions, dryRun, say);
    const opening = decisions.filter((d) => d.action === "open").map((d) => d.kind);
    if (dryRun) return { acted: false, opening, decisions };
    const told = readTold(facts, say);
    const { tick, leads = [] } = earlier;
    const seated = earlier.seats.used;
    const act = { now: facts.g.facts.now, tick, spent: spentOf(facts, leads, say), told, leads, seated };
    return { acted: actOnKept(decisions, act, stepDoor(facts), say), opening, decisions };
  },
};
