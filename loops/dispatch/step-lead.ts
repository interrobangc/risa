// The project's lead as a step of the tick (fleet-reconciler, RISA-1333; a project with `inbox` only), and what
// the lead alone does before the pick: the tag proposal, and the answers given on other machines. No machine is
// named anywhere: the lead sits in the project's `dispatcher` seat on the hub (fleet's seatTick), taken by a machine
// with work on when it is free, lapsed or given way. The inbox session's lease is another thing (fleet's leadTick).
// A project with no inbox store has neither, and all of it runs here.
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { listAsks } from "../attention/door.ts";
import { loadConfig, toolCmd } from "../config/config.ts";
import { WORK_VAR, workSwitch } from "../config/machine.ts";
import { INBOX_LEAD, LEAD_RENEW_MS } from "../fleet/door.ts";
import type { LeadAnswer } from "../fleet/door.ts";
import { answerStep, tagHere, tagStep } from "../landing/door.ts";
import { isLateCard } from "../planning/door.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { machineOf } from "./facts.ts";
import { START_GRACE_MS, workOffWhy } from "./keep-alive.ts";
import type { FleetDigest, homeModule } from "./project-load.ts";
import { readState, updateState } from "./state.ts";
import type { HubCall } from "./step-early.ts";
import { reportDoor, stepDoor } from "./step-door.ts";
import { tellLead } from "./step-notice.ts";
import type { Say, Step, StepFacts } from "./step.ts";

/** What the lead step read, for the steps after it. */
export type LeadNow = {
  /** Why what is done once per project isn't done here (another machine leads, nobody says, work is off), or null. */
  notLead: string | null;
  /** Why this machine's work switch is off for the project, or null: nothing starts here then. */
  workOff: string | null;
  /** Why the inbox session isn't kept here, or null. */
  inboxWhy: string | null;
  /** Whether this machine leads the project; null: no lease in use (no inbox store). */
  holds: boolean | null;
  /** The launch this dispatcher sits in its seat by, which its once-per-project acts go by; null: it doesn't. */
  launch: string | null;
  /** Since when this machine has held the lease, which names its term; null: it doesn't, or none is in use. */
  since: string | null;
  /** Whether another machine was read as the project's lead: `notLead` says more than that. */
  away: boolean;
  /** Whether the lease was read and nobody holds it. */
  vacant: boolean;
  /** The project on its store, as this step read it; null: none. */
  target: ReturnType<NonNullable<typeof homeModule>["targetOf"]>;
  /** When the lease was last asked for, before its answer: what rests on it asks again once that is a while ago. */
  askedAt: number;
  /** This machine's name. */
  me: string;
  /** Whether this repo is the machine's inbox keeper (the machine record's writer). */
  keepsInbox: boolean;
};

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    // fallback: a path that isn't there compares as written
    return resolve(p);
  }
};

/** Why an answer isn't "this machine leads NAME", or null: it does. */
function notHolding(answer: LeadAnswer, name: string, me: string) {
  if ("unknown" in answer) return `${name}'s lead isn't known (${answer.unknown})`;
  if (!("machine" in answer)) return null;
  const how =
    name === INBOX_LEAD
      ? `${toolCmd.prd} lead take ${name} moves it here`
      : `${toolCmd.prd} seats retire dispatcher frees it`;
  if (answer.machine) return `${answer.machine} leads ${name}, not ${me} (${how})`;
  return answer.why ? `${me} can't lead ${name}: ${answer.why}` : `no machine leads ${name} yet`;
}

/** The launch this dispatcher goes by, made once a process; `again`: another from here on. */
function launchIn({ p }: StepFacts, say: Say) {
  const make = () => {
    const id = randomUUID();
    // Kept or not, it is this tick's: another of this machine's takes its seat over under the same number.
    orSay("its launch wasn't kept in the state", say, () =>
      updateState(p.state, (s) => void (s.launch = { pid: process.pid, id })),
    );
    return id;
  };
  const was = readState(p.state).launch;
  const now = { id: was && was.pid === process.pid ? was.id : make() };
  return { now: () => now.id, again: () => (now.id = make()) };
}

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Runs DO; a throw is said as WHAT went wrong, and goes no further: the lease already has its answer. */
function orSay(what: string, say: Say, act: () => void) {
  try {
    act();
  } catch (e) {
    say(`lead: ${what} (${wordsOf(e)}); the next tick tries again`);
  }
}

/**
 * The lead: this machine takes the project's dispatcher seat when it is free or lapsed, and keeps its own. Another
 * machine's lead stops only what is done once per project and the standing sessions' keep-alive; topics start,
 * plan, resume and rotate on every machine with work on. The inbox session's lease is the inbox keeper's alone.
 * A dry run takes nothing: it reads who leads.
 */
export const leadStep: Step<{ home: typeof homeModule; hub: HubCall | null }, LeadNow> = {
  name: "lead",
  runs: () => true,
  fails: "throws",
  step(facts, { home, hub }, say) {
    const { p, g, env, mode } = facts;
    const me = machineOf(env);
    const now: LeadNow = {
      notLead: null,
      workOff: null,
      inboxWhy: null,
      holds: null,
      launch: null,
      since: null,
      away: false,
      vacant: false,
      target: null,
      askedAt: Date.now(),
      me,
      keepsInbox: false,
    };
    if (!home) return now;
    try {
      const { config } = loadConfig({ env });
      const target = home.targetOf(config, env);
      if (!target) return now;
      now.target = target;
      const { store, project: name } = target;
      // The work switch read with RISA_WORK_SELF aside, so a dispatcher and a shell agree (RISA-1078).
      const { [WORK_VAR]: _self, ...plain } = env;
      const work = workSwitch({ main: p.main, config, env: plain });
      now.workOff = workOffWhy(work);
      const keeper = home.inboxKeeper({ env });
      now.keepsInbox = keeper !== null && real(keeper.main) === real(p.main);
      const ask = (project: string): LeadAnswer => {
        const how = { store, env, log: say, ...(hub ? { hub } : {}) };
        const asked = { project, machine: me, work: work.on, ...how };
        if (!mode.dryRun && project === home.INBOX_LEAD) return home.leadTick(asked);
        if (!mode.dryRun) {
          const launch = launchIn(facts, say);
          const seat = home.seatTick({ ...asked, launch: launch.now(), newLaunch: launch.again });
          if ("holds" in seat && seat.holds) now.launch = launch.now();
          return seat;
        }
        // A dry run takes nothing: a seat or a lease that is free or lapsed reads as this machine's to take.
        const free = (row: { machine: string | null; lapsed: boolean } | undefined): LeadAnswer =>
          row?.machine === me || ((!row?.machine || row.lapsed) && work.on)
            ? { holds: true, since: "", took: false }
            : { holds: false, machine: row?.machine ?? null };
        if (project !== home.INBOX_LEAD && (hub || hubConfigured(env))) {
          const seats = home.seatsNow(project, how);
          if ("unknown" in seats) return seats;
          const seat = seats.seats.find((s) => s.role === "dispatcher");
          return free(seat && { machine: seat.machine, lapsed: seat.lapsed || seat.yielded });
        }
        return free(home.leadsNow(how)[project]);
      };
      const answer = ask(name);
      // The answer stands from here: the lease is taken or renewed, so nothing after it that fails makes this
      // machine another than the lead the hub names (RISA-5483).
      now.holds = "holds" in answer && answer.holds;
      now.since = "since" in answer && answer.since ? answer.since : null;
      now.away = "machine" in answer && answer.machine !== null;
      now.vacant = "machine" in answer && answer.machine === null;
      now.notLead = notHolding(answer, name, me) ?? now.workOff;
      if (!now.keepsInbox)
        now.inboxWhy = `the inbox keeper is ${keeper ? keeper.main : "no repo"} (the machine config's first \`work: true\` repo with inbox)`;
      else
        try {
          now.inboxWhy = notHolding(ask(home.INBOX_LEAD), home.INBOX_LEAD, me);
        } catch (e) {
          now.inboxWhy = `the inbox's lead couldn't be read (${wordsOf(e)})`;
        }
      // A machine with no hub set stays so until it is mended: told once. A hub that is out has its own notice.
      if (!mode.dryRun && !mode.hubDown)
        orSay("its notice wasn't kept", say, () => {
          const unset = "mend" in answer && answer.mend ? { ...answer, mend: answer.mend } : null;
          const { leadNotice } = readState(p.state);
          const at = { now: g.facts.now, machine: me, project: name };
          tellLead(unset, at, reportDoor(p, env, hub), leadNotice, say);
        });
      // Said when it changes, not each tick: who leads, and what that leaves to this machine.
      const said = [now.notLead ?? (now.holds ? `${me} leads ${name}` : ""), now.inboxWhy ?? ""].join("|");
      if (g.state.lead?.pid !== process.pid || g.state.lead?.said !== said) {
        if (now.holds) say(`lead: ${me} leads ${name}`);
        if (now.notLead)
          say(`lead: ${now.notLead}: its release chores and standing sessions aren't this machine's`);
        if (now.inboxWhy && now.keepsInbox) say(`lead: ${now.inboxWhy}: the inbox session isn't kept here`);
        if (now.workOff) say(`lead: ${now.workOff}: nothing starts here`);
      }
      if (!mode.dryRun)
        orSay("who leads wasn't kept in the state", say, () =>
          stepDoor(facts).update((s) => {
            s.lead = { pid: process.pid, holds: now.holds, said };
            delete (s as Record<string, unknown>).home;
            delete (s as Record<string, unknown>).homeHeld;
            delete (s as Record<string, unknown>).offer;
          }),
        );
    } catch (e) {
      const why = `the lead couldn't be read (${wordsOf(e)})`;
      Object.assign(now, { notLead: why, inboxWhy: why, holds: false, launch: null });
      say(`lead: ${why}: its release chores and standing sessions wait`);
    }
    return now;
  },
};

/**
 * The lease asked for again before an act of the lead's, once its answer is old enough to be renewed (RISA-5482): a tick
 * that stood still past the lapse may have lost it to another machine. Renewed, the acts go on; lost, or not known,
 * the rest of the tick does what a machine that doesn't lead does. A tick that never led takes none.
 */
export const leadAgainStep: Step<
  { home: typeof homeModule; hub: HubCall | null; lead: LeadNow },
  LeadNow | null
> = {
  name: "lead",
  runs: ({ dryRun, hubDown }) => !dryRun && !hubDown,
  fails: "throws",
  step(facts, { home, hub, lead }, say) {
    const { env } = facts;
    const askedAt = Date.now();
    const { target, me } = lead;
    if (!home || !target || askedAt - lead.askedAt < LEAD_RENEW_MS) return null;
    if (lead.holds !== true && lead.inboxWhy !== null) return null;
    const { store, project: name } = target;
    const now = { ...lead, askedAt };
    const ask = (project: string): LeadAnswer => {
      try {
        const asked = { project, machine: me, work: true, store, env, log: say, ...(hub ? { hub } : {}) };
        if (project === home.INBOX_LEAD) return home.leadTick(asked);
        const launch = launchIn(facts, say);
        const seat = home.seatTick({ ...asked, launch: launch.now(), newLaunch: launch.again });
        now.launch = "holds" in seat && seat.holds ? launch.now() : null;
        return seat;
      } catch (e) {
        // fallback: an answer that can't be had is a lead that isn't known, said below
        return { unknown: wordsOf(e) };
      }
    };
    if (lead.holds === true) {
      const answer = ask(name);
      const lost = notHolding(answer, name, me);
      now.holds = lost === null;
      now.since = "since" in answer ? answer.since : null;
      now.away = "machine" in answer && answer.machine !== null;
      now.vacant = "machine" in answer && answer.machine === null;
      now.notLead = lost ?? lead.workOff;
      if (lost) say(`lead: ${lost}: read again in a long tick, so the rest of its chores aren't done here`);
    }
    if (lead.inboxWhy === null) {
      now.inboxWhy = notHolding(ask(home.INBOX_LEAD), home.INBOX_LEAD, me);
      if (now.inboxWhy)
        say(`lead: ${now.inboxWhy}: read again in a long tick, so the inbox session isn't kept here`);
    }
    return now;
  },
};

/**
 * The tag proposal (self-healing-3): Risa's own repo, on its lead, with the work switch on; its answer first (a
 * yes goes to the live coordinator, else a ship task request), then a new proposal.
 */
export const tagProposalStep: Step<object, void> = {
  name: "tag proposal",
  runs: ({ dryRun, notLead, hubDown }) => !dryRun && !notLead && !hubDown,
  fails: "throws",
  step(facts, _earlier, say) {
    const { p, g, env } = facts;
    if (workOffWhy(g.facts.work) || !tagHere(env)) return;
    const { update } = stepDoor(facts);
    const given = { env, out: say, asker: DISPATCH_SESSION, update };
    answerStep(p, g, { ...given, startGraceMs: START_GRACE_MS, signal: facts.handed.signalReport });
    tagStep(p, { ...g, state: readState(p.state) }, given);
  },
};

/** The answers given on other machines (attention's answersStep), applied before the pick, so this tick's sees them. */
export const otherAnswersStep: Step<{ fleet: FleetDigest }, void> = {
  name: "fleet",
  runs: ({ hubDown, notLead }) => !hubDown && !notLead,
  fails: "said",
  step({ p, g, env, mode }, { fleet }, say) {
    const target = fleet.targetOf(loadConfig({ env }).config, env);
    if (!target) return;
    const { project } = target;
    const r = fleet.answersStep({ project, asksDir: p.asks, now: g.facts.now, dryRun: mode.dryRun });
    r.lines.forEach(say);
    if (r.applied) g.facts.asks = listAsks(p.asks, { owed: isLateCard });
  },
};
