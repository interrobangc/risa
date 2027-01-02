// The tick's steps in their order (RISA-5075): each a line of a list, with what it is handed of the facts and of
// the earlier results, by name. A step's own condition and what its failure does are in its file (`runs`, `fails`);
// here is what must be there for it to be taken at all. step-list.ts takes them; tick.ts reads the facts between
// the two lists. With the hub down it is the same list: those that start, plan, reopen or ask don't run.
import type { Release } from "../landing/door.ts";
import { accountNameOf, claimsUnread } from "../scheduling/door.ts";
import type { Claims, Pick as DispatchPick } from "../scheduling/door.ts";
import type { SharedBacklog } from "../config/shared-backlog.ts";
import type { check as outageCheck } from "../store/hub-outage.ts";
import { deadLaneStep } from "./dead-lane.ts";
import { sessionsKept } from "../shared/dispatch-names.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import type { KeepOpenFacts } from "./keep-alive.ts";
import { settleLeftStep } from "./launch-left.ts";
import type { FleetDigest, homeModule } from "./project-load.ts";
import { askStep, reopenDeadStep } from "./step-act.ts";
import { awayStep } from "./step-away.ts";
import { answeredStep, dueDefaultsStep, keptAnswersStep, tidyAsksStep } from "./step-asks.ts";
import { jobsStep, landerTickStep, pickupStep } from "./step-children.ts";
import { claimedStep, claimsStep, ranksStep } from "./step-claims.ts";
import type { ClaimsNow, PickFacts, Target } from "./step-claims.ts";
import { contextStep } from "./step-context.ts";
import { cycleStep } from "./step-cycle.ts";
import { digestStep } from "./step-digest.ts";
import { drainStep } from "./step-drain.ts";
import { outageCheckStep, pauseSyncStep, queueStep } from "./step-early.ts";
import type { HubCall } from "./step-early.ts";
import { finishReadStep, finishStep, unfiledStep } from "./step-finish.ts";
import type { Candidate } from "./step-finish.ts";
import { holdStep } from "./step-hold.ts";
import { inboxReportStep, inboxTrustStep, keepAliveStep, spentOf } from "./step-keep-alive.ts";
import type { InboxTrust, Kept } from "./step-keep-alive.ts";
import { keptDownStep } from "./step-kept-down.ts";
import { landIdleStep } from "./step-land-idle.ts";
import { leadAgainStep, leadStep, otherAnswersStep, tagProposalStep } from "./step-lead.ts";
import type { LeadNow } from "./step-lead.ts";
import { idleQueueStep } from "./idle-queue.ts";
import { idleMarksStep, laneIdleStep } from "./step-lane-idle.ts";
import { branchPushStep } from "./step-branch-push.ts";
import { laneAccountsStep, laneClaimsStep } from "./step-lanes.ts";
import { accountStateStep, limitsStep, modelHoldStep, stalledStep, startAccountStep } from "./step-limits.ts";
import type { StartAccount, limitsOf } from "./step-limits.ts";
import type { Line } from "./step-list.ts";
import { loginStep } from "./step-login.ts";
import { machineMoveStep, machineRecordStep } from "./step-machine.ts";
import { countsStep, memoryStep, toldStep } from "./step-memory.ts";
import { noticeStep } from "./step-notice.ts";
import { nextPick } from "../scheduling/door.ts";
import { dryWordsStep, holdWordsStep, nextStep, pickWordsStep } from "./step-pick.ts";
import type { Next, summaryOf } from "./step-pick.ts";
import { pinStep } from "./step-pin.ts";
import type { PinMarks } from "./step-pin.ts";
import { claimStartStep } from "./step-place.ts";
import { sideDownStep } from "./step-side-down.ts";
import type { PickWithout, Started } from "./step-place.ts";
import { endedInboxesStep } from "./step-inboxes.ts";
import { reopenStep } from "./step-reopen.ts";
import { requestsStep } from "./step-requests.ts";
import { actsHere, resumeActsStep, resumeStep, resumingStep } from "./step-resume.ts";
import type { Resumed } from "./step-resume.ts";
import { startStep } from "./step-start.ts";
import { areaLeadsStep } from "./step-area-leads.ts";
import type { LeadsNow } from "./step-area-leads.ts";
import { sharedReadStep, sharedStep } from "./step-shared.ts";
import { seatedStep, seatsStep } from "./step-seats.ts";
import type { SeatsNow } from "./step-seats.ts";
import { stuckStep } from "./step-stuck.ts";
import { servicesStep } from "./step-services.ts";
import { tidyClockStep, tidyStep } from "./step-tidy.ts";
import { unblockStep } from "./step-unblock.ts";
import { untakenStep } from "./step-untaken.ts";
import { watchStep } from "./step-watch.ts";
import type { StepFacts } from "./step.ts";
import { tenderWaitStep } from "./tender-wait-step.ts";
import { watcherStep } from "./watcher.ts";
import type { Watcher } from "./watcher.ts";

/** What the tick was started with, beside its mode: the loop's own, or a test's. */
export type Given = {
  home: typeof homeModule;
  fleet: FleetDigest | null;
  watcher: Watcher | null;
  releases: (opts: { env: NodeJS.ProcessEnv }) => Release[];
  /** Whether RELEASES was handed in: it is read though no hub is configured. */
  releasesGiven: boolean;
  pinMarks: PinMarks;
  /** A test's hub call; null: the store's own. */
  hub: HubCall | null;
  /** Null: no outage check. */
  outage: typeof outageCheck | null;
  toolRoot: string;
};

/** What the steps returned so far, by name. */
export type Results = {
  /** The sessions a cut-off start may have left live. */
  maybeLive: Set<string>;
  limits: ReturnType<typeof limitsOf>;
  opens: StartAccount;
  accountState: KeepOpenFacts;
  lead: LeadNow;
  /** Whose each standing session is to open. */
  seats: SeatsNow;
  /** The open leads of areas; null: they couldn't be read. */
  areaLeads: LeadsNow | null;
  /** The landed topics to finish. */
  landed: Candidate[];
  /** The pick's facts. */
  read: PickFacts;
  claims: ClaimsNow;
  resume: Resumed;
  next: Next;
  /** The accounts that have a lane its claim doesn't show yet; null: the lanes' step failed. */
  unclaimed: string[] | null;
  started: Started;
  /** The choice with a dry run's words. */
  worded: DispatchPick;
  summary: ReturnType<typeof summaryOf>;
  trust: InboxTrust;
  kept: Kept;
  tidied: boolean;
  shared: SharedBacklog;
};

/** What a line of the list reads: what the tick was given, its facts, the results and the lines that acted. */
export type Taken = {
  given: Given;
  p: StepFacts["p"];
  g: StepFacts["g"];
  env: NodeJS.ProcessEnv;
  results: Partial<Results>;
  acted: Set<string>;
};
export type EarlyTaken = Pick<Taken, "given">;

/** The result NAME of a step always taken before the one that asks. */
export function need<K extends keyof Results>({ results }: Pick<Taken, "results">, name: K): Results[K] {
  const r = results[name];
  if (r === undefined) throw new Error(`the tick's list has no ${name} yet`);
  return r as Results[K];
}

/** What the tick does next, as the last step to change it left it. */
export const choiceOf = (t: Pick<Taken, "results">): DispatchPick =>
  t.results.worded ?? t.results.started?.choice ?? need(t, "next").choice;

const nothing = () => ({});
/** Whether the project shares the main backlog chat, and whose; not read this tick (a config that didn't load): as last told. */
const sharedAs = ({ results, g }: Pick<Taken, "results" | "g">): SharedBacklog | null => {
  if (results.shared) return results.shared;
  const { on, main, telling } = g.state.shared ?? {};
  return (telling?.on ?? on) && main ? { on: true, main } : null;
};
const sharedNow = (t: Pick<Taken, "results" | "g">): boolean => sharedAs(t)?.on === true;
const readOf = (t: Taken): PickFacts => t.results.read ?? t.g.facts;
const drainOf = (t: Taken) => ({ drain: need(t, "limits").drain });
const gatesOf = (t: Taken) => {
  const { used, of } = need(t, "seats");
  const seats = Object.fromEntries(Object.entries(of).map(([kind, { why }]) => [kind, why]));
  return { gates: { ...need(t, "claims").gates, ...(used ? { seats } : {}) } };
};
/** Fleet's door, on a machine that picks: any with the project's store, whoever leads. */
const fleetHere = ({ given }: Taken) => (given.home ? given.fleet : null);
/** Fleet's door, for what is done once per project: while this machine leads, or where no lease is in use. */
const fleetLead = ({ given, results }: Taken) =>
  given.home && results.lead?.holds !== false ? given.fleet : null;
/** The claims' store and what is claimed in it, when both were read. */
function claimsHere(t: Taken) {
  const { claimsTarget: target, claimsRead: claims } = need(t, "claims");
  return target && claims ? { target, claims } : null;
}
/** claimsHere, a read of the claims that failed standing as one that knows none of them, the others' least. */
function claimsKnown(t: Taken): { target: Target; claims: Claims } | null {
  const { claimsTarget: target, claimsRead } = need(t, "claims");
  return target && { target, claims: claimsRead ?? claimsUnread() };
}
/** The pick's rows by the claims, in a hub outage too: none is applied for the pick then, and a resume still opens. */
function rowsByClaims(t: Taken) {
  const read = readOf(t);
  const seen = claimsKnown(t);
  const apply = fleetHere(t)?.applyClaims;
  if (!seen || !apply) return read.rows;
  return apply(read, seen.claims, { project: seen.target.project, machine: need(t, "lead").me }).facts.rows;
}
/** The account TOPIC's start opens on by name; with no start to come, the current one's. */
const accountFor = (t: Taken) =>
  t.results.opens?.nameOf ?? (() => accountNameOf(need(t, "limits").acct.account, t.env));
/** The account TOPIC's reopened session launches on. */
const backOnFor = (t: Taken) =>
  t.results.opens?.backOn ?? (() => accountNameOf(need(t, "limits").acct.account, t.env));
/** Whether TOPIC's start has an account with room here; with no start to come, it has. */
const roomFor = (t: Taken) => t.results.opens?.room ?? (() => ({ ok: true, why: null }));
/** Whether a kept kind's own model has its limit spent where it opens, one that can't be read not, which is SAID. */
const spentHere = (t: Taken) => (kind: string, say: (line: string) => void) =>
  spentOf({ p: t.p, g: t.g, env: t.env }, [], say)(kind) !== null;
/** The keep-alive is on, and the inbox's home here. */
const keepsInbox = (t: Taken) => sessionsKept(t.env) && !need(t, "lead").inboxWhy;

// ---- before the facts --------------------------------------------------------------

/** Before the facts, so this tick's see what they changed: an ask filed, a pause, a start that came up after all. */
export const EARLY: Line<EarlyTaken, Results>[] = [
  {
    name: "outage check",
    step: outageCheckStep,
    takes: ({ given: { outage: check } }) => check && { check },
  },
  { name: "asks queue", step: queueStep, takes: ({ given: { hub } }) => ({ hub }) },
  { name: "pause sync", step: pauseSyncStep, takes: ({ given: { hub } }) => ({ hub }) },
  { name: "cut-off starts", step: settleLeftStep, takes: nothing, as: "maybeLive" },
];

// ---- on the facts ------------------------------------------------------------------

/** The lease asked for again before BEFORE, an act of the lead's far into the tick, when its answer is over a minute old (RISA-5482). */
const leadAgain = (before: string): Line<Taken, Results> => ({
  name: `lead before ${before}`,
  step: leadAgainStep,
  takes: ({ given: { home, hub }, results: { lead } }) => (lead ? { home, hub, lead } : null),
  as: "lead",
});

/** What is brought up to date in the facts before the pick reads them. */
const BEFORE: Line<Taken, Results>[] = [
  { name: "memory", step: memoryStep, takes: nothing },
  { name: "coordinator", step: toldStep, takes: nothing },
  { name: "shared backlog read", step: sharedReadStep, takes: nothing, as: "shared" },
  { name: "hold", step: holdStep, takes: ({ given: { releases, hub } }) => ({ releases, hub }) },
  { name: "due defaults", step: dueDefaultsStep, takes: nothing },
  { name: "asks tidy", step: tidyAsksStep, takes: nothing },
  { name: "answers", step: answeredStep, takes: nothing },
  { name: "counts", step: countsStep, takes: nothing },
  { name: "keep-alive answers", step: keptAnswersStep, takes: nothing },
  { name: "tidy clock", step: tidyClockStep, takes: nothing },
  { name: "limits", step: limitsStep, takes: ({ given: { fleet } }) => ({ fleet }), as: "limits" },
  {
    name: "start account",
    step: startAccountStep,
    takes: (t) => ({ fleet: t.given.fleet, acct: need(t, "limits").acct }),
    as: "opens",
  },
  { name: "model limits", step: modelHoldStep, takes: (t) => ({ opens: need(t, "opens") }) },
  {
    name: "login",
    step: loginStep,
    takes: (t) => ({ logins: need(t, "limits").acct.logins, other: need(t, "opens").other }),
  },
  { name: "account state", step: accountStateStep, takes: nothing, as: "accountState" },
  {
    name: "lead",
    step: leadStep,
    takes: ({ given: { home, hub } }) => ({ home, hub }),
    as: "lead",
    held: "lead",
  },
  {
    name: "seats",
    step: seatsStep,
    takes: (t) => ({ home: t.given.home, hub: t.given.hub, lead: need(t, "lead") }),
    as: "seats",
  },
  { name: "machine move", step: machineMoveStep, takes: ({ given }) => ({ list: given.releases }) },
  { name: "tag proposal", step: tagProposalStep, takes: nothing, once: true },
  {
    name: "move notice",
    step: noticeStep,
    takes: (t) => ({ notLead: need(t, "lead").holds === false, hub: t.given.hub }),
  },
];

/** The pick, and what the fleet's store and a resume make of it. The lead's and the claims' words follow the pick's. */
const PICK: Line<Taken, Results>[] = [
  // First: a topic it finds unread is so to the resume and the pick (RISA-5617).
  { name: "finish facts", step: finishReadStep, takes: drainOf, as: "landed" },
  {
    name: "watcher",
    step: watcherStep,
    takes: (t) => ({ home: Boolean(t.given.home), watcher: t.given.watcher }),
    held: "lead",
  },
  {
    name: "other machines' answers",
    step: otherAnswersStep,
    takes(t) {
      const fleet = fleetLead(t);
      return fleet?.answersStep ? { fleet } : null;
    },
    once: true,
    held: "lead",
  },
  {
    name: "ranks",
    step: ranksStep,
    takes(t) {
      const fleet = fleetHere(t);
      if (!fleet?.applyRanks || !fleet.ranksNow) return null;
      return { fleet, account: need(t, "limits").acct.account };
    },
    as: "read",
    held: "lead",
  },
  {
    name: "claims",
    step: claimsStep,
    takes: (t) => ({ fleet: t.given.fleet, home: t.given.home, at: need(t, "lead") }),
    as: "claims",
    held: "lead",
  },
  {
    name: "claimed",
    step: claimedStep,
    takes(t) {
      const fleet = fleetHere(t);
      const read = claimsKnown(t);
      if (!fleet || !read) return null;
      const { target, claims } = read;
      return { fleet, read: readOf(t), claims, project: target.project, machine: need(t, "lead").me };
    },
    as: "read",
    held: "lead",
  },
  { name: "area leads", step: areaLeadsStep, takes: ({ given: { hub } }) => ({ hub }), as: "areaLeads" },
  {
    name: "resume",
    step: resumeStep,
    takes: (t) => ({
      drain: need(t, "limits").resumeDrain,
      acct: need(t, "limits").acct,
      rows: rowsByClaims(t),
      leads: t.results.areaLeads?.open ?? null,
    }),
    as: "resume",
    held: "resume",
  },
  {
    name: "resuming",
    step: resumingStep,
    takes: ({ results }) => ({ resume: results.resume ?? null }),
    as: "resume",
  },
  { name: "stalled", step: stalledStep, takes: nothing },
  {
    name: "pick",
    step: nextStep,
    takes: (t) => ({
      read: readOf(t),
      resume: need(t, "resume"),
      lanes: need(t, "claims").lanes,
    }),
    as: "next",
  },
  // Before the claim: a parked topic's return is claimed on the account its session launches on after the move.
  {
    name: "lane accounts",
    step: laneAccountsStep,
    takes(t) {
      const known = claimsKnown(t);
      const claimed = known && { ...known, machine: need(t, "lead").me, read: readOf(t) };
      return { fleet: t.given.fleet, acct: need(t, "limits").acct, claimed, backOn: backOnFor(t) };
    },
    as: "unclaimed",
  },
  {
    // On every machine: the claim is the only lock. No store, or placement off: the start goes ahead unclaimed.
    name: "claim start",
    step: claimStartStep,
    takes(t) {
      const { fleet } = t.given;
      const target = need(t, "claims").claimsTarget;
      const here = {
        machine: need(t, "lead").me,
        account: accountFor(t),
        room: roomFor(t),
        backOn: backOnFor(t),
      };
      const how = { resume: null, lanes: need(t, "claims").lanes, workOff: null };
      const project = target?.project ?? "";
      // The claims are read anew: another machine may have claimed since the tick's start, and its lane counts,
      // whatever the topic was refused for. A hub that is down throws, and the step starts nothing more (RISA-5611).
      const pickWithout: PickWithout = (refused) => {
        const read = readOf(t);
        const claims = target ? fleet?.claimsNow?.({ store: target.store, live: true }) : null;
        const seen = fleet?.applyClaims?.(read, claims, { project, machine: here.machine });
        return nextPick({ ...(seen?.facts ?? read), refused }, how);
      };
      // The list keeps no result of a step that failed: the lanes' step always runs before this one, so none is its failure.
      const { maybeLive, unclaimed = null } = t.results;
      const next = need(t, "next");
      return { fleet, target, next, pickWithout, maybeLive, unclaimed, hub: t.given.hub, ...here };
    },
    as: "started",
    held: "lead",
  },
  {
    name: "hold words",
    step: holdWordsStep,
    takes: (t) => ({ choice: choiceOf(t), read: readOf(t) }),
    as: "worded",
  },
  {
    name: "pick words",
    step: pickWordsStep,
    takes: (t) => ({ choice: choiceOf(t), read: readOf(t), auto: need(t, "limits").auto }),
    as: "summary",
    opens: true,
  },
];

/** The topic claimed this tick: the start or plan the claim step let through. */
const claimedNow = (t: Taken) => {
  const { started } = t.results;
  return started?.start ? (choiceOf(t).topic ?? null) : null;
};

/** What the project's digest is built from, while this machine leads. */
const digestTakes = (t: Taken) => {
  const fleet = fleetLead(t);
  if (!fleet) return null;
  const { account } = need(t, "limits").acct;
  const built = { fleet, machine: need(t, "lead").me, choice: choiceOf(t), account };
  return {
    ...built,
    toolRoot: t.given.toolRoot,
    read: readOf(t),
    caps: readOf(t).caps,
    term: need(t, "lead").since,
  };
};

/** Beside the pick, never in its way: the store's records, the lanes, and the sessions that are up. */
const BESIDE: Line<Taken, Results>[] = [
  leadAgain("the digest"),
  // Each machine's own copy, whoever leads.
  { name: "away mode", step: awayStep, takes: ({ given: { hub } }) => ({ hub }) },
  {
    // Before the digest, whose last one says what an earlier lead told. Not read this tick (its config didn't
    // load): nothing is known to have changed, and what an earlier lead told is still taken over.
    name: "shared backlog",
    step: sharedStep,
    takes(t) {
      const built = digestTakes(t);
      return built && { ...built, shared: t.results.shared ?? null };
    },
    once: true,
  },
  { name: "digest", step: digestStep, takes: digestTakes, once: true },
  {
    // The inbox keeper's dispatcher only, whoever leads.
    name: "machine record",
    step: machineRecordStep,
    takes(t) {
      const { me: machine, keepsInbox: keeper } = need(t, "lead");
      const { fleet, home } = t.given;
      return fleet?.machineStep && home && keeper ? { fleet, machine } : null;
    },
  },
  {
    name: "unblock",
    step: unblockStep,
    takes: (t) => ({ home: Boolean(t.given.home), holds: need(t, "lead").holds }),
    once: true,
  },
  {
    name: "lane claims",
    step: laneClaimsStep,
    takes(t) {
      const read = claimsHere(t);
      if (!read) return null;
      const { rows, worktrees } = t.g.facts;
      const { me: machine, holds } = need(t, "lead");
      const here = { machine, lead: holds !== false, rows, worktrees, read: readOf(t) };
      const accounts = { account: accountFor(t), backOn: backOnFor(t) };
      return { fleet: t.given.fleet, ...read, ...here, claimed: claimedNow(t), ...accounts };
    },
  },
  // On every machine, paused or not: a lost machine's topic work is on origin within a tick (RISA-4171).
  { name: "branch push", step: branchPushStep, takes: (t) => ({ hub: t.given.hub }) },
  // Past the pick, whose checkout gate may have brought the checkout level just now.
  { name: "services", step: servicesStep, takes: () => ({}) },
  { name: "pickup", step: pickupStep, takes: nothing },
  { name: "drain", step: drainStep, takes: (t) => need(t, "limits"), acts: true },
  { name: "jobs", step: jobsStep, takes: nothing },
  { name: "lander", step: landerTickStep, takes: drainOf },
  {
    name: "swap reopen",
    step: reopenStep,
    takes(t) {
      const { drain, acct } = need(t, "limits");
      const { waits } = need(t, "resume").decision;
      return { drain: t.g.facts.drain ?? drain, current: acct.account, waits };
    },
    acts: true,
  },
  { name: "idle marks", step: idleMarksStep, takes: nothing },
  { name: "context", step: contextStep, takes: gatesOf, acts: true },
  { name: "stuck", step: stuckStep, takes: gatesOf, acts: true },
  { name: "ended inboxes", step: endedInboxesStep, takes: nothing },
  // Before the finish: one that couldn't be filed this tick waits for a later one (RISA-5675).
  { name: "finish reports", step: unfiledStep, takes: nothing },
  {
    name: "finish",
    step: finishStep,
    takes: (t) => (t.results.landed ? { ...drainOf(t), candidates: t.results.landed } : null),
    acts: true,
  },
  // After the finish had its ticks (RISA-4392).
  {
    name: "dead lanes",
    step: deadLaneStep,
    takes: (t) => ({ reasons: need(t, "next").pickReasons, read: readOf(t), claimed: claimedNow(t) }),
  },
  { name: "side sessions", step: sideDownStep, takes: nothing },
  // Told once, by the machine that leads.
  leadAgain("the idle queue"),
  {
    name: "idle queue",
    step: idleQueueStep,
    takes: (t) => ({ read: readOf(t), choice: choiceOf(t) }),
    once: true,
  },
  {
    name: "untaken mail",
    step: untakenStep,
    takes: (t) => ({
      project: need(t, "lead").target?.project ?? null,
      shared: sharedNow(t),
      hub: t.given.hub,
    }),
    once: true,
  },
  { name: "land-idle", step: landIdleStep, takes: (t) => ({ ...drainOf(t), ...gatesOf(t) }), acts: true },
  // After land-idle: a standing topic with nothing runnable is its to close (RISA-5240).
  { name: "lane-idle", step: laneIdleStep, takes: (t) => ({ ...drainOf(t), ...gatesOf(t) }), acts: true },
  { name: "inbox trust", step: inboxTrustStep, takes: (t) => (keepsInbox(t) ? {} : null), as: "trust" },
  {
    name: "inbox report",
    step: inboxReportStep,
    takes: ({ results }) => results.trust ?? null,
    acts: true,
  },
  { name: "tender wait", step: tenderWaitStep, takes: nothing, acts: true },
];

/** The lines whose act the tidy waits for: they open or end a session. */
export const TIDY_WAITS = ["keep-alive", "release cycle", "session watch", "session requests", "resume acts"];
/** CHOICE's line of the acts: taken when it is one of ACTIONS. */
const picked = (t: Taken, ...actions: DispatchPick["action"][]) => {
  const choice = choiceOf(t);
  return actions.includes(choice.action) ? { choice } : null;
};

/** What is opened, ended or filed: the kept sessions, the requests, the resume, then the pick. */
const ACTS: Line<Taken, Results>[] = [
  {
    name: "seated",
    step: seatedStep,
    takes(t) {
      const { drain, acct } = need(t, "limits");
      const spent = spentHere(t);
      return {
        ...{ home: t.given.home, hub: t.given.hub, lead: need(t, "lead"), seats: need(t, "seats") },
        ...{ drain, logins: acct.logins, spent },
      };
    },
  },
  leadAgain("the keep-alive"),
  {
    name: "keep-alive",
    step: keepAliveStep,
    takes(t) {
      const { drain, acct } = need(t, "limits");
      const inboxHeld = need(t, "lead").inboxWhy || (t.results.trust?.untrusted ?? null);
      return {
        drain,
        logins: acct.logins,
        inboxHeld,
        tick: need(t, "accountState"),
        away: need(t, "lead").away,
        seats: need(t, "seats"),
        shared: sharedNow(t),
        leads: t.results.areaLeads?.kept ?? [],
      };
    },
    as: "kept",
    acts: true,
  },
  // Each opening before it may have taken minutes.
  leadAgain("the kept down"),
  {
    // On what the keep-alive decided of each session, and nothing else.
    name: "kept down",
    step: keptDownStep,
    takes(t) {
      const { decisions } = t.results.kept ?? {};
      if (!decisions) return null;
      const { me: machine, holds, target } = need(t, "lead");
      const { used, of } = need(t, "seats");
      return {
        ...{ ...drainOf(t), decisions, project: target?.project ?? null, machine },
        ...{ seats: of, leads: used || holds === true },
      };
    },
    acts: true,
  },
  leadAgain("the release cycle"),
  {
    name: "release cycle",
    step: cycleStep,
    takes: (t) => ({ ...drainOf(t), shared: sharedNow(t), seats: need(t, "seats") }),
    acts: true,
  },
  leadAgain("the session watch"),
  // The start watch first: its confirm and fail run through a usage limit and a work switch that is off.
  { name: "session watch", step: watchStep, takes: nothing, acts: true, once: true },
  leadAgain("the session requests"),
  {
    name: "session requests",
    step: requestsStep,
    takes: ({ results }) => ({ opening: results.kept?.opening ?? [] }),
    acts: true,
    once: true,
  },
  { name: "dry words", step: dryWordsStep, takes: nothing },
  {
    name: "resume acts",
    step: resumeActsStep,
    takes(t) {
      const { action, session } = choiceOf(t);
      const opens = need(t, "next").laneCare && action === "resume" ? (session ?? null) : null;
      return { acts: actsHere(need(t, "resume").decision.acts, need(t, "lead").workOff, opens) };
    },
    acts: true,
  },
  {
    name: "start",
    step: startStep,
    takes(t) {
      const start = picked(t, "start", "plan");
      if (!start) return null;
      const { choice } = start;
      const { fleet } = t.given;
      const target = need(t, "claims").claimsTarget;
      // A claim written this tick is given back when its start fails.
      const ours = t.results.started?.start && fleet && target;
      const placed = ours ? { fleet, target, machine: need(t, "lead").me } : null;
      return { choice, account: need(t, "opens"), placed };
    },
  },
  {
    name: "reopen",
    step: reopenDeadStep,
    takes(t) {
      const reopen = picked(t, "reopen");
      return reopen && { ...reopen, maybeLive: t.results.maybeLive ?? new Set<string>() };
    },
  },
  { name: "ask", step: askStep, takes: (t) => picked(t, "ask") },
  {
    name: "tidy",
    step: tidyStep,
    takes: (t) => ({ action: choiceOf(t).action, busy: TIDY_WAITS.some((name) => t.acted.has(name)) }),
    as: "tidied",
    acts: true,
  },
  leadAgain("the word of a new release"),
  {
    // A machine with no hub has no releases to read.
    name: "new release",
    step: pinStep,
    takes(t) {
      const { releases, releasesGiven, pinMarks } = t.given;
      return releasesGiven || hubConfigured(t.env) ? { list: releases, marks: pinMarks } : null;
    },
    once: true,
  },
];

/** On the facts, in order. */
export const LIST: Line<Taken, Results>[] = [...BEFORE, ...PICK, ...BESIDE, ...ACTS];
