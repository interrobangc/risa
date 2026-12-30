// The project's lead as a step of the tick (fleet-reconciler, RISA-1333; a project with `inbox` only), and what
// the lead alone does before the pick: the tag proposal, and the answers given on other machines. No machine is
// named anywhere: the lead is a lease on the hub (fleet's leadTick), taken by a machine with work on when it is
// free or lapsed. A project whose claims aren't on the hub has no lease, and all of it runs here.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { listAsks } from "../attention/door.ts";
import { loadConfig, toolCmd } from "../config/config.ts";
import { WORK_VAR, workSwitch } from "../config/machine.ts";
import type { LeadAnswer } from "../fleet/door.ts";
import { answerStep, tagHere, tagStep } from "../landing/door.ts";
import { isLateCard } from "../planning/door.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { downSince } from "../store/hub-outage.ts";
import { nowOf } from "./cadence.ts";
import { machineOf } from "./facts.ts";
import { START_GRACE_MS, workOffWhy } from "./keep-alive.ts";
import type { FleetDigest, homeModule } from "./project-load.ts";
import { readState } from "./state.ts";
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
  /** Whether this machine leads the project; null: no lease in use (no inbox store, or claims not on the hub). */
  holds: boolean | null;
  /** Since when this machine has held the lease, which names its term; null: it doesn't, or none is in use. */
  since: string | null;
  /** Whether another machine was read as the project's lead: `notLead` says more than that. */
  away: boolean;
  /** Whether the lease was read and nobody holds it. */
  vacant: boolean;
  /** The project on its store, as this step read it; null: none. */
  target: ReturnType<NonNullable<typeof homeModule>["targetOf"]>;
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

/** Why an answer isn't "this machine leads NAME", or null: it does, or no lease is in use. */
function notHolding(answer: LeadAnswer, name: string, me: string) {
  if (answer === null) return null;
  if ("unknown" in answer) return `${name}'s lead isn't known (${answer.unknown})`;
  if (!("machine" in answer)) return null;
  const take = `${toolCmd.prd} lead take ${name}`;
  return answer.machine
    ? `${answer.machine} leads ${name}, not ${me} (${take} moves it here)`
    : `no machine leads ${name} yet`;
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
 * The lead's notice on a tick that ends before the lead step, its facts unread: a store whose clone is broken can
 * be why (the backlog's switch is in it), and is then told as on any other tick (RISA-5512). A hub that is out has its own.
 */
export function tellUnreadStore(
  p: StepFacts["p"],
  { env, home, hub }: { env: NodeJS.ProcessEnv; home: typeof homeModule; hub: HubCall | null },
  say: Say,
): void {
  const now = nowOf(env);
  if (!home || downSince({ env, now }) !== null) return;
  try {
    const target = home.targetOf(loadConfig({ env }).config, env);
    if (!target) return;
    const at = { now, machine: machineOf(env), project: target.project };
    tellLead(
      home.markerUnread(target.store),
      at,
      reportDoor(p, env, hub),
      readState(p.state).leadNotice,
      say,
    );
  } catch (e) {
    say(`lead: whether the store's marker can be read couldn't be told (${wordsOf(e)})`);
  }
}

/**
 * The lead: this machine takes the project's lease when it is free or lapsed, and renews its own. Another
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
      since: null,
      away: false,
      vacant: false,
      target: null,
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
        if (!mode.dryRun) return home.leadTick({ project, machine: me, work: work.on, ...how });
        // A dry run takes nothing: a lease that is free or lapsed reads as this machine's to take.
        const leads = home.leadsNow(how);
        if (leads === null) return null;
        const row = leads[project];
        if (row?.machine === me || ((!row || row.lapsed) && work.on))
          return { holds: true, since: "", took: false };
        return { holds: false, machine: row?.machine ?? null };
      };
      const answer = ask(name);
      // The answer stands from here: the lease is taken or renewed, so nothing after it that fails makes this
      // machine another than the lead the hub names (RISA-5483).
      now.holds = answer === null ? null : "holds" in answer && answer.holds;
      now.since = answer !== null && "since" in answer && answer.since ? answer.since : null;
      now.away = answer !== null && "machine" in answer && answer.machine !== null;
      now.vacant = answer !== null && "machine" in answer && answer.machine === null;
      now.notLead = notHolding(answer, name, me) ?? (answer === null ? null : now.workOff);
      if (!now.keepsInbox)
        now.inboxWhy = `the inbox keeper is ${keeper ? keeper.main : "no repo"} (the machine config's first \`work: true\` repo with inbox)`;
      else
        try {
          now.inboxWhy = notHolding(ask(home.INBOX_LEAD), home.INBOX_LEAD, me);
        } catch (e) {
          now.inboxWhy = `the inbox's lead couldn't be read (${wordsOf(e)})`;
        }
      // A marker nobody can read lasts until it is mended: told once. A hub that is out has its own notice.
      if (!mode.dryRun && !mode.hubDown)
        orSay("its notice wasn't kept", say, () => {
          const unread = answer && "mend" in answer && answer.mend ? { ...answer, mend: answer.mend } : null;
          const { leadNotice } = readState(p.state);
          const at = { now: g.facts.now, machine: me, project: name };
          tellLead(unread, at, reportDoor(p, env, hub), leadNotice, say);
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
      Object.assign(now, { notLead: why, inboxWhy: why, holds: false });
      say(`lead: ${why}: its release chores and standing sessions wait`);
    }
    return now;
  },
};

/**
 * The tag proposal (self-healing-3): Risa's own repo, on its lead, with the work switch on; its answer first (a
 * yes goes to the live coordinator, else a ship task request), then a new proposal.
 */
/** After the other machines' answers, ANSWERSREAD whether those were read: a yes that waits there is no question to withdraw. */
export const tagProposalStep: Step<{ answersRead: boolean }, void> = {
  name: "tag proposal",
  runs: ({ dryRun, notLead, hubDown }) => !dryRun && !notLead && !hubDown,
  fails: "throws",
  step(facts, { answersRead }, say) {
    const { p, g, env } = facts;
    if (workOffWhy(g.facts.work) || !tagHere(env)) return;
    const { update } = stepDoor(facts);
    const given = { env, out: say, asker: DISPATCH_SESSION, update };
    answerStep(p, g, { ...given, startGraceMs: START_GRACE_MS, signal: facts.handed.signalReport });
    tagStep(p, { ...g, state: readState(p.state) }, { ...given, answersRead });
  },
};

/** The answers given on other machines (attention's answersStep), applied before the pick, so this tick's sees them. Returns whether they were read. */
export const otherAnswersStep: Step<{ fleet: FleetDigest }, boolean> = {
  name: "fleet",
  runs: ({ hubDown, notLead }) => !hubDown && !notLead,
  fails: "said",
  step({ p, g, env, mode }, { fleet }, say) {
    const target = fleet.targetOf(loadConfig({ env }).config, env);
    // No store: no answer waits in one.
    if (!target) return true;
    const { store, project } = target;
    const r = fleet.answersStep({ store, project, asksDir: p.asks, now: g.facts.now, dryRun: mode.dryRun });
    r.lines.forEach(say);
    if (r.applied) g.facts.asks = listAsks(p.asks, { owed: isLateCard });
    return !r.unread;
  },
};
