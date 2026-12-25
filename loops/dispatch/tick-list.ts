// The tick's steps in their order (RISA-5075): each a line of a list, with what it is handed of the facts and of
// the earlier results, by name. A step's own condition and what its failure does are in its file (`runs`, `fails`);
// here is what must be there for it to be taken at all. step-list.ts takes them; tick.ts reads the facts between
// the two lists. With the hub down it is the same list: those that start, plan, reopen or ask don't run.
import type { Release } from "../landing/door.ts";
import { accountDrain, accountNameOf } from "../scheduling/door.ts";
import type { Pick as DispatchPick } from "../scheduling/door.ts";
import type { check as outageCheck } from "../store/hub-outage.ts";
import { deadLaneStep } from "./dead-lane.ts";
import { hubConfigured } from "./keep-alive.ts";
import type { KeepOpenFacts } from "./keep-alive.ts";
import { settleLeftStep } from "./launch-left.ts";
import type { FleetDigest, homeModule } from "./project-load.ts";
import { askStep, hotfixStep, reopenDeadStep } from "./step-act.ts";
import { answeredStep, dueDefaultsStep, fallbackStep, keptAnswersStep, tidyAsksStep } from "./step-asks.ts";
import { jobsStep, landerTickStep, pickupStep } from "./step-children.ts";
import { claimedStep, claimsStep, ranksStep } from "./step-claims.ts";
import type { ClaimsNow, PickFacts } from "./step-claims.ts";
import { contextStep } from "./step-context.ts";
import { cycleStep } from "./step-cycle.ts";
import { digestStep } from "./step-digest.ts";
import { drainStep } from "./step-drain.ts";
import { outageCheckStep, pauseSyncStep, queueStep } from "./step-early.ts";
import type { HubCall } from "./step-early.ts";
import { finishStep } from "./step-finish.ts";
import { holdStep } from "./step-hold.ts";
import { homeGateStep, machineMoveStep, otherAnswersStep, tagProposalStep } from "./step-home.ts";
import type { HomeNow } from "./step-home.ts";
import { inboxReportStep, inboxTrustStep, keepAliveStep } from "./step-keep-alive.ts";
import type { InboxTrust, Kept } from "./step-keep-alive.ts";
import { landIdleStep } from "./step-land-idle.ts";
import { laneIdleStep } from "./step-lane-idle.ts";
import { laneAccountsStep, laneClaimsStep } from "./step-lanes.ts";
import { accountStateStep, limitsStep, stalledStep, startAccountStep } from "./step-limits.ts";
import type { StartAccount, limitsOf } from "./step-limits.ts";
import type { Line } from "./step-list.ts";
import { loginStep } from "./step-login.ts";
import { machineRecordStep } from "./step-machine.ts";
import { countsStep, memoryStep, toldStep } from "./step-memory.ts";
import { noticeStep } from "./step-notice.ts";
import { dryWordsStep, holdWordsStep, nextStep, pickWordsStep } from "./step-pick.ts";
import type { Next, summaryOf } from "./step-pick.ts";
import { pinStep } from "./step-pin.ts";
import type { PinMarks } from "./step-pin.ts";
import { homeStartStep, placingStep } from "./step-place.ts";
import type { Placed, PlacingFleet, Started } from "./step-place.ts";
import { helpersStep, pushStep } from "./step-push.ts";
import { reopenStep } from "./step-reopen.ts";
import { requestsStep } from "./step-requests.ts";
import { actsHere, resumeActsStep, resumeStep, resumingStep } from "./step-resume.ts";
import type { Resumed } from "./step-resume.ts";
import { startStep } from "./step-start.ts";
import { stuckStep } from "./step-stuck.ts";
import { tidyClockStep, tidyStep } from "./step-tidy.ts";
import { unblockStep } from "./step-unblock.ts";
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
  home: HomeNow;
  /** The pick's facts. */
  read: PickFacts;
  claims: ClaimsNow;
  resume: Resumed;
  next: Next;
  started: Started;
  placed: Placed;
  /** The choice with a dry run's words. */
  worded: DispatchPick;
  summary: ReturnType<typeof summaryOf>;
  trust: InboxTrust;
  kept: Kept;
  tidied: boolean;
};

/** What a line of the list reads: what the tick was given, its facts, the results and the lines that acted. */
export type Taken = {
  given: Given;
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
  t.results.worded ?? t.results.placed?.choice ?? t.results.started?.choice ?? need(t, "next").choice;

const nothing = () => ({});
const readOf = (t: Taken): PickFacts => t.results.read ?? t.g.facts;
const drainOf = (t: Taken) => ({ drain: need(t, "limits").drain });
const gatesOf = (t: Taken) => ({ gates: need(t, "claims").gates });
/** Fleet's door, while this machine holds the project's home. */
const fleetHere = ({ given, results }: Taken) =>
  given.home && results.home?.holds === true ? given.fleet : null;
/** The claims' store and what is claimed in it, when both were read. */
function claimsHere(t: Taken) {
  const { claimsTarget: target, claimsRead: claims } = need(t, "claims");
  return target && claims ? { target, claims } : null;
}
/** The account TOPIC's start opens on by name; with no start to come, the current one's. */
const accountFor = (t: Taken) =>
  t.results.opens?.nameOf ?? (() => accountNameOf(need(t, "limits").acct.account, t.env));
/** Whether TOPIC's start has an account with room here; with no start to come, it has. */
const roomFor = (t: Taken) => t.results.opens?.room ?? (() => ({ ok: true, why: null }));
/** The keep-alive is on, and the inbox's home here. */
const keepsInbox = (t: Taken) => t.env.RISA_KEEP_SESSIONS !== "off" && !need(t, "home").homeInbox;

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

/** What is brought up to date in the facts before the pick reads them. */
const BEFORE: Line<Taken, Results>[] = [
  { name: "memory", step: memoryStep, takes: nothing },
  { name: "coordinator", step: toldStep, takes: nothing },
  { name: "hold", step: holdStep, takes: ({ given: { releases, hub } }) => ({ releases, hub }) },
  { name: "due defaults", step: dueDefaultsStep, takes: nothing },
  { name: "asks tidy", step: tidyAsksStep, takes: nothing },
  { name: "ask fallback", step: fallbackStep, takes: nothing },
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
  {
    name: "login",
    step: loginStep,
    takes: (t) => ({ logins: need(t, "limits").acct.logins, other: need(t, "opens").other }),
  },
  { name: "account state", step: accountStateStep, takes: nothing, as: "accountState" },
  { name: "home", step: homeGateStep, takes: ({ given: { home } }) => ({ home }), as: "home", held: "home" },
  { name: "machine move", step: machineMoveStep, takes: ({ given }) => ({ list: given.releases }) },
  { name: "tag proposal", step: tagProposalStep, takes: nothing },
  {
    name: "move notice",
    step: noticeStep,
    takes: (t) => ({ away: need(t, "home").away, hub: t.given.hub }),
  },
];

/** The pick, and what the fleet's store and a resume make of it. The home's words follow the pick's. */
const PICK: Line<Taken, Results>[] = [
  {
    name: "watcher",
    step: watcherStep,
    takes(t) {
      const { holds, homeRead } = need(t, "home");
      return { home: Boolean(t.given.home), holds, homeRead, watcher: t.given.watcher };
    },
    held: "home",
  },
  {
    name: "other machines' answers",
    step: otherAnswersStep,
    takes(t) {
      const fleet = fleetHere(t);
      return fleet?.answersStep ? { fleet } : null;
    },
    held: "home",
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
    held: "home",
  },
  {
    name: "claims",
    step: claimsStep,
    takes: (t) => ({ fleet: t.given.fleet, home: t.given.home, at: need(t, "home") }),
    as: "claims",
    held: "home",
  },
  {
    name: "claimed",
    step: claimedStep,
    takes(t) {
      const fleet = fleetHere(t);
      const read = claimsHere(t);
      if (!fleet || !read) return null;
      const { target, claims } = read;
      return { fleet, read: readOf(t), claims, project: target.project, machine: need(t, "home").homeMe };
    },
    as: "read",
    held: "home",
  },
  {
    name: "resume",
    step: resumeStep,
    takes: (t) => ({ drain: need(t, "limits").resumeDrain, lanes: need(t, "claims").gates.lanes }),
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
      away: t.given.fleet?.awayFacts,
    }),
    as: "next",
  },
  {
    name: "home start",
    step: homeStartStep,
    takes(t) {
      const fleet = fleetHere(t);
      const target = need(t, "claims").claimsTarget;
      if (!fleet?.homeStep || !fleet.claimIn || !target) return null;
      const machine = need(t, "home").homeMe;
      const account = accountFor(t);
      return { fleet, target, machine, next: need(t, "next"), account, room: roomFor(t) };
    },
    as: "started",
    held: "home",
  },
  {
    name: "placing",
    step: placingStep,
    takes(t) {
      const fleet = placingFleet(t);
      const target = claimsHere(t)?.target;
      if (!fleet || !target) return null;
      const here = { machine: need(t, "home").homeMe, account: accountFor(t), room: roomFor(t) };
      return { fleet, target, choice: choiceOf(t), ...here };
    },
    as: "placed",
    held: "home",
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

/** Fleet's door, when a start may be placed here: away from the home, nothing draining, no claimed lane cared for. */
function placingFleet(t: Taken): PlacingFleet | null {
  const { fleet } = t.given;
  const { loginHeld } = t.g.facts;
  const drain = accountDrain(t.g.facts, "prd");
  if (!need(t, "home").away || need(t, "next").laneCare) return null;
  if ((drain?.state ?? "normal") !== "normal" || loginHeld?.prd) return null;
  const { placeTick, queueNow, hereOf, claimIn, dropIn, readinessOf } = fleet ?? {};
  return placeTick && queueNow && hereOf && claimIn && dropIn && readinessOf ? (fleet as PlacingFleet) : null;
}

/** The topic whose lane is claimed this tick: the one placed here, else the home's start. */
const claimedNow = (t: Taken) => {
  const { placed, started } = t.results;
  return placed?.topic ?? (started?.start ? (choiceOf(t).topic ?? null) : null);
};

/** Beside the pick, never in its way: the store's records, the lanes, and the sessions that are up. */
const BESIDE: Line<Taken, Results>[] = [
  {
    name: "digest",
    step: digestStep,
    takes(t) {
      const fleet = fleetHere(t);
      if (!fleet) return null;
      const { account } = need(t, "limits").acct;
      const offer = t.results.started?.offer ?? null;
      const built = { fleet, machine: need(t, "home").homeMe, choice: choiceOf(t), account, offer };
      return { ...built, toolRoot: t.given.toolRoot, caps: readOf(t).caps };
    },
  },
  {
    // The inbox keeper's dispatcher only, home held or not.
    name: "machine record",
    step: machineRecordStep,
    takes(t) {
      const { homeMe: machine, keepsInbox: keeper } = need(t, "home");
      const { fleet, home } = t.given;
      return fleet?.machineStep && home && keeper ? { fleet, machine } : null;
    },
  },
  {
    name: "unblock",
    step: unblockStep,
    takes: (t) => ({ home: Boolean(t.given.home), holds: need(t, "home").holds }),
  },
  {
    name: "lane accounts",
    step: laneAccountsStep,
    takes: (t) => ({ fleet: t.given.fleet, acct: need(t, "limits").acct }),
  },
  {
    name: "lane claims",
    step: laneClaimsStep,
    takes(t) {
      const read = claimsHere(t);
      if (!read) return null;
      const { rows, worktrees } = t.g.facts;
      const { homeMe: machine, holds } = need(t, "home");
      const here = { machine, home: holds === true, rows, worktrees };
      return { fleet: t.given.fleet, ...read, ...here, claimed: claimedNow(t), account: accountFor(t) };
    },
  },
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
  { name: "context", step: contextStep, takes: gatesOf, acts: true },
  { name: "stuck", step: stuckStep, takes: gatesOf, acts: true },
  { name: "push helpers", step: helpersStep, takes: nothing },
  { name: "push", step: pushStep, takes: (t) => ({ logins: need(t, "limits").acct.logins }), acts: true },
  { name: "finish", step: finishStep, takes: drainOf, acts: true },
  // After the finish had its ticks (RISA-4392).
  { name: "dead lanes", step: deadLaneStep, takes: (t) => ({ reasons: need(t, "next").pickReasons }) },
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
    name: "keep-alive",
    step: keepAliveStep,
    takes(t) {
      const { drain, acct } = need(t, "limits");
      const inboxHeld = need(t, "home").homeInbox || (t.results.trust?.untrusted ?? null);
      return { drain, logins: acct.logins, inboxHeld, tick: need(t, "accountState") };
    },
    as: "kept",
    acts: true,
  },
  { name: "release cycle", step: cycleStep, takes: drainOf, acts: true },
  // The start watch first: its confirm and fail run through a usage limit and another machine's home.
  { name: "session watch", step: watchStep, takes: nothing, acts: true },
  {
    name: "session requests",
    step: requestsStep,
    takes: ({ results }) => ({ opening: results.kept?.opening ?? [] }),
    acts: true,
  },
  { name: "dry words", step: dryWordsStep, takes: nothing },
  {
    name: "resume acts",
    step: resumeActsStep,
    takes(t) {
      const { action, session } = choiceOf(t);
      const opens = need(t, "next").laneCare && action === "resume" ? (session ?? null) : null;
      return { acts: actsHere(need(t, "resume").decision.acts, need(t, "home").homeBlocked, opens) };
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
      const { logins } = need(t, "limits").acct;
      const loggedOut = Boolean(logins?.of(choice.action === "start" ? "prd" : "plan").out);
      const { fleet } = t.given;
      const target = need(t, "claims").claimsTarget;
      const ours = t.results.placed?.topic === choice.topic && fleet && target;
      const placed = ours ? { fleet, target, machine: need(t, "home").homeMe } : null;
      return { choice, account: need(t, "opens"), loggedOut, placed };
    },
  },
  { name: "hotfix", step: hotfixStep, takes: (t) => picked(t, "hotfix") },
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
  {
    // Last: its worktree's setup never delays a start. A machine with no hub has no releases to read.
    name: "pin bump",
    step: pinStep,
    takes(t) {
      const { releases, releasesGiven, pinMarks } = t.given;
      if (t.results.tidied || !(releasesGiven || hubConfigured(t.env))) return null;
      return { list: releases, marks: pinMarks };
    },
    acts: true,
  },
];

/** On the facts, in order. */
export const LIST: Line<Taken, Results>[] = [...BEFORE, ...PICK, ...BESIDE, ...ACTS];
