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
import { cannotOpen, machineWithRoom, offering } from "./lead-offer.ts";
import type { Opens } from "./lead-offer.ts";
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

type Given = Opens & {
  home: typeof homeModule;
  hub: HubCall | null;
  /** The machines' records; null: placement off, so no other machine is known. */
  fleet: FleetDigest | null;
  /** The time as it is now, not the tick's (tests' seam). */
  clock?: () => number;
};

/** Another machine that can open PROJECT's sessions by its record; null: none, or records that can't be read (said). */
function roomElsewhere(
  fleet: FleetDigest | null,
  {
    store,
    ...at
  }: {
    store: Parameters<NonNullable<FleetDigest["machinesNow"]>>[0]["store"];
    project: string;
    machine: string;
    now: number;
  },
  say: (line: string) => void,
): string | null {
  if (!fleet?.machinesNow) return null;
  try {
    return machineWithRoom(fleet.machinesNow({ store, now: at.now }), at);
  } catch (e) {
    say(
      `lead: the machines' records couldn't be read (${e instanceof Error ? e.message : String(e)}): ${at.machine} keeps ${at.project}'s lead`,
    );
    return null;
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
    say(
      `lead: whether the store's marker can be read couldn't be told (${e instanceof Error ? e.message : e})`,
    );
  }
}

/**
 * The lead: this machine takes the project's lease when it is free or lapsed, and renews its own. Another
 * machine's lead stops only what is done once per project and the standing sessions' keep-alive; topics start,
 * plan, resume and rotate on every machine with work on. The inbox session's lease is the inbox keeper's alone.
 * A machine that can't open the project's sessions gives the lease up for one that can (lead-offer.ts, RISA-5481).
 * A dry run takes nothing: it reads who leads.
 */
export const leadStep: Step<Given, LeadNow> = {
  name: "lead",
  runs: () => true,
  fails: "throws",
  step(facts, { home, hub, fleet, drain, logins, clock = Date.now }, say) {
    const { p, g, env, mode } = facts;
    const { now: at } = g.facts;
    const me = machineOf(env);
    const now: LeadNow = { notLead: null, workOff: null, inboxWhy: null, holds: null, me, keepsInbox: false };
    if (!home) return now;
    try {
      const { config } = loadConfig({ env });
      const target = home.targetOf(config, env);
      if (!target) return now;
      const { store, project: name } = target;
      // The work switch read with RISA_WORK_SELF aside, so a dispatcher and a shell agree (RISA-1078).
      const { [WORK_VAR]: _self, ...plain } = env;
      const work = workSwitch({ main: p.main, config, env: plain });
      now.workOff = workOffWhy(work);
      const keeper = home.inboxKeeper({ env });
      now.keepsInbox = keeper !== null && real(keeper.main) === real(p.main);
      const ask = (project: string, edit: "take" | "renew" | "offer" = "take"): LeadAnswer => {
        const how = { store, env, log: say, ...(hub ? { hub } : {}) };
        if (!mode.dryRun) return home.leadTick({ project, machine: me, work: work.on, edit, ...how });
        // A dry run takes nothing: a lease that is free or lapsed reads as this machine's to take.
        const leads = home.leadsNow(how);
        if (leads === null) return null;
        const row = leads[project];
        if (row?.machine === me || ((!row || row.lapsed) && work.on && edit === "take"))
          return { holds: true, since: "", took: false };
        return { holds: false, machine: row?.machine ?? null };
      };
      // A lease given up a moment ago is left for another machine; one held again (a user's take) is kept.
      const left = g.state.lead?.offeredAt;
      let offeredAt = offering(left, at) ? left : undefined;
      let offered = offeredAt === undefined ? null : "another machine";
      let answer = ask(name, offered ? "renew" : "take");
      // A marker nobody can read lasts until it is mended: told once. A hub that is out has its own notice.
      if (!mode.dryRun && !mode.hubDown) {
        const unread = answer && "mend" in answer && answer.mend ? { ...answer, mend: answer.mend } : null;
        const { leadNotice } = readState(p.state);
        tellLead(unread, { now: at, machine: me, project: name }, reportDoor(p, env, hub), leadNotice, say);
      }
      // Why a session of the project that is down can't open here.
      const cannot = work.on ? cannotOpen(facts, { drain, logins }) : null;
      if (cannot && !mode.dryRun && answer && "since" in answer) {
        const other = roomElsewhere(fleet, { store, project: name, machine: me, now: at }, say);
        if (other) {
          // Written first: a lease given up with nothing written would be taken straight back.
          stepDoor(facts).update((s) => void (s.lead = { ...s.lead, offeredAt: clock() }));
          answer = ask(name, "offer");
          // Still held: the hub keeps a lease this young here. Else the wait runs from the answer, by a clock
          // read then: the machine may have slept since the tick's own time.
          if (!answer || !("since" in answer)) [offeredAt, offered] = [clock(), other];
        }
      }
      now.holds = answer === null ? null : "holds" in answer && answer.holds;
      now.notLead = notHolding(answer, name, me) ?? (answer === null ? null : now.workOff);
      if (offered && answer && "machine" in answer && answer.machine === null)
        now.notLead = `${name}'s lead is left for ${offered}: its sessions couldn't open on ${me}${cannot ? ` (${cannot})` : ""}`;
      if (!now.keepsInbox)
        now.inboxWhy = `the inbox keeper is ${keeper ? keeper.main : "no repo"} (the machine config's first \`work: true\` repo with inbox)`;
      else now.inboxWhy = notHolding(ask(home.INBOX_LEAD), home.INBOX_LEAD, me);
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
        stepDoor(facts).update((s) => {
          s.lead = {
            pid: process.pid,
            holds: now.holds,
            said,
            ...(offeredAt === undefined ? {} : { offeredAt }),
          };
          delete (s as Record<string, unknown>).home;
          delete (s as Record<string, unknown>).homeHeld;
          delete (s as Record<string, unknown>).offer;
        });
    } catch (e) {
      const why = `the lead couldn't be read (${e instanceof Error ? e.message : String(e)})`;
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
    const { store, project } = target;
    const r = fleet.answersStep({ store, project, asksDir: p.asks, now: g.facts.now, dryRun: mode.dryRun });
    r.lines.forEach(say);
    if (r.applied) g.facts.asks = listAsks(p.asks, { owed: isLateCard });
  },
};
