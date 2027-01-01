// Claim, then start, as a step of the tick (fleet-reconciler, RISA-1333), on every machine with work on: the
// pick's start or plan is asked of this machine (scheduling's mayStartHere), claimed on the project's store, and
// started only on a claim this machine holds. The claim is the only lock between machines. Scheduling decides.
import { dirname, join } from "node:path";
import { branchKinds, loadConfig } from "../config/config.ts";
import { laneCapOf, loadMachineConfig, machineConfigPath, tagsOf } from "../config/machine.ts";
import { needsIn, onlyOn } from "../config/machine-needs.ts";
import { checkoutFit } from "../fleet/door.ts";
import { PlanUnread, publishedPlan as publishedText } from "../planning/door.ts";
import { claimStep, claimsFirst, mayStartHere, needsOf, offering } from "../scheduling/door.ts";
import type { Claims, OtherWith, Pick as DispatchPick, PickFacts } from "../scheduling/door.ts";
import { writeRecord } from "../sessions/door.ts";
import { withLock } from "../shared/lock.ts";
import { behindBeside, givePlace, lanesTaken, takePlace, underAccounts } from "./lane-places.ts";
import type { FleetDigest } from "./project-load.ts";
import { readState } from "./state.ts";
import type { Target } from "./step-claims.ts";
import { reportDoor } from "./step-door.ts";
import type { HubCall } from "./step-early.ts";
import type { StartAccount } from "./step-limits.ts";
import { tellHeldStarts } from "./start-held.ts";
import type { Tried } from "./start-held.ts";
import { removalHolds } from "./start-removal.ts";
import { tellCheckout } from "./step-notice.ts";
import type { Next } from "./step-pick.ts";
import type { Step } from "./step.ts";

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
type Store = Target["store"];
type Claim = Claims["claims"][number];
/** The pick again, on the claims as they are now, with the topics REFUSED here, each with its why, passed over. Throws when the claims can't be read, a hub that is down included. */
export type PickWithout = (refused: NonNullable<PickFacts["refused"]>) => Next;
type Where = {
  fleet: FleetDigest | null;
  /** The project on its store; null: placement off, or no store, and a start goes ahead unclaimed. */
  target: Target | null;
  machine: string;
  account: StartAccount["nameOf"];
  /** Whether a topic's start has an account with room here (step-limits.ts). */
  room: StartAccount["room"];
  /** The account a parked topic's session comes back on. */
  backOn: StartAccount["backOn"];
  pickWithout: PickWithout;
  /** The sessions an earlier launch may have left running, unrecorded (launch-left.ts): none of them comes back now. */
  maybeLive?: Set<string>;
  /** The accounts that have a lane its claim doesn't show yet (step-lanes.ts), so the hub counts one too few there. */
  unclaimed?: string[] | null;
  /** A test's hub call, for the checkout's report; null: the store's own. */
  hub?: HubCall | null;
};

/** What the claim made of the pick: whether its start, plan or return goes ahead here, and the choice now. */
export type Started = { start: boolean; choice: DispatchPick };

/**
 * TOPIC's published plan by the project's config, or null: none. Throws where it can't be told (RISA-5484). FETCH:
 * the store is fetched first.
 */
export const publishedPlan = (
  main: string,
  topic: string,
  env: NodeJS.ProcessEnv = process.env,
  { fetch = true }: { fetch?: boolean } = {},
) => publishedText(loadConfig({ env }).config, main, topic, { env, fetch });

/**
 * The tags TOPIC's published plan needs, or why they can't be told: an unread plan is never one with no needs
 * (RISA-5484). `whole`: no topic's plan can be read, the store having no copy here. FETCH: the store is fetched
 * first; not once a plan was read this tick, or a store that doesn't answer is waited for again for each topic.
 */
function neededBy(
  main: string,
  topic: string,
  { env, fetch }: { env: NodeJS.ProcessEnv; fetch: boolean },
): string[] | { unread: string; whole?: true } {
  try {
    return needsOf(publishedPlan(main, topic, env, { fetch }) ?? "");
  } catch (e) {
    const unread = `its published plan couldn't be read (${wordsOf(e)})`;
    return e instanceof PlanUnread ? { unread } : { unread, whole: true };
  }
}

/**
 * Why OURS, a claim this machine just wrote, must not start (RISA-1782): the claims read once more, its
 * account is over its budget across the fleet and OURS is among the newest over it (scheduling's
 * overBudget). Null: it fits, the account has no budget, or the fleet's door lacks the parts. The claims are
 * read only when some budget exists. Throws what the reads throw.
 */
export function overFleetBudget(
  fleet: Pick<FleetDigest, "budgetsNow" | "claimsNow" | "overBudget">,
  store: Store,
  ours: Claims["claims"][number],
  env: NodeJS.ProcessEnv,
): string | null {
  if (!fleet.budgetsNow || !fleet.claimsNow || !fleet.overBudget || !ours.account) return null;
  const budgets = fleet.budgetsNow({ store, env });
  if (!budgets?.budgets.some((b) => b.account === ours.account)) return null;
  return fleet.overBudget(fleet.claimsNow({ store, env, live: true }), ours, budgets)
    ? `${ours.account} is at its budget across the fleet`
    : null;
}

/**
 * ACCOUNT's lanes across the fleet, for the claim's own write to hold it to (claimTopic's `budget`); null with
 * no account, no budget for it or no budgets read here. Throws what the read throws.
 */
export function budgetLanes(
  fleet: Pick<FleetDigest, "budgetsNow">,
  store: Store,
  account: string | null,
  env: NodeJS.ProcessEnv,
): number | null {
  if (!account || !fleet.budgetsNow) return null;
  return fleet.budgetsNow({ store, env })?.budgets.find((b) => b.account === account)?.lanes ?? null;
}

/** The choice a claim is made for: the pick's start or plan, or a parked topic's return, a start too. Pure. */
export const candidateOf = ({ choice }: Pick<Next, "choice">): DispatchPick | null =>
  claimsFirst(choice) ? choice : null;

/** CHOICE once TOPIC doesn't start here, by WHY. Pure. */
export function notStarted(choice: DispatchPick, topic: string, why: string): DispatchPick {
  return { action: "none", why: `${topic}: ${why}`, ...withReasons(choice, { [topic]: why }) };
}

/** CHOICE's reasons with REFUSED's in place of its own on those topics. Pure. */
const withReasons = (choice: DispatchPick, refused: Record<string, string>) => {
  const ours = Object.entries(refused).map(([topic, why]) => ({ topic, why }));
  return {
    reasons: [...ours, ...choice.reasons.filter((r) => !r.topic || !Object.hasOwn(refused, r.topic))],
  };
};

/**
 * The records of the other machines that work on TARGET's project; none with no fleet or no store. UNREAD is
 * told of each that can't be read (left out, it is none). Throws when none can be.
 */
function othersOn(
  fleet: FleetDigest | null,
  target: Target | null,
  { machine, now, unread }: { machine: string; now: number; unread?: (why: string) => void },
) {
  if (!fleet?.machinesNow || !target) return [];
  const records = fleet.machinesNow({ store: target.store, now, ...(unread ? { unread } : {}) });
  return Object.values(records).filter(
    (r) => r.machine !== machine && r.projects.some((p) => p.project === target.project && p.ready),
  );
}

/** The other machines on this project, and what of the machines' records can't be read. */
type Machines = { others: ReturnType<typeof othersOn>; unread: string[] };
export function machinesOn(
  fleet: FleetDigest | null,
  target: Target | null,
  at: { machine: string; now: number },
): Machines {
  const unread: string[] = [];
  try {
    return { others: othersOn(fleet, target, { ...at, unread: (why) => unread.push(why) }), unread };
  } catch (e) {
    return { others: [], unread: [wordsOf(e)] };
  }
}

/**
 * Which of MACHINES has TAG; null: none. With none found and a record that can't be read, that one may have it:
 * `unread` (RISA-5484).
 */
function otherWith({ others, unread }: Machines, tag: string): OtherWith {
  const other = others.find((r) => r.tags.includes(tag));
  if (other) return other.machine;
  return unread.length ? { unread: `the machines' records couldn't be read: ${unread.join("; ")}` } : null;
}

/** Whether MACHINE is among MACHINES; `unread`: not there, and a record that can't be read may be its. */
const worksHere = ({ others, unread }: Machines, machine: string) =>
  others.some((r) => r.machine === machine) || (unread.length ? { unread: unread.join("; ") } : false);

/**
 * Claim, then start (scheduling's claimStep). Before any claim the checkout is asked (fleet's checkoutFit): its
 * trunk fetched and fast-forwarded to origin's, and a checkout that can't be takes no new work, said in a line
 * and reported once (step-notice.ts tellCheckout); its lanes are tended as before. Then the pick's start or plan
 * claims its topic first; a claim another
 * machine holds, a store that gives no answer, or a start that doesn't fit this machine (the lane cap, a tag
 * another working machine has, no account with room) starts nothing here. A claim just written is checked
 * against its account's budget across the fleet once more (RISA-1782, overFleetBudget): over it, or unchecked,
 * the claim is dropped and nothing starts. A topic refused for a reason of its own doesn't hold up the rest
 * (RISA-5466): the pick is made again without it, until one starts, none is left, or the machine as a whole can
 * take none (its lane cap, the load, a hub that can't claim, a store no plan can be read from).
 *
 * A parked topic's return (RISA-6014) is claimed as a start is: this machine's cap, and the budget of the account its
 * session launches on. Its worktree is here already, so neither the checkout nor its plan's tags are asked, and its
 * claim stays this machine's when it is refused. What its row asks of a machine (RISA-6299) is asked of both: its
 * needs, and the one machine it is kept for. A plan is written anywhere.
 *
 * Under a cap the count and what takes the place are one step, under a lock every project of this machine takes: a
 * return's launch mark, which counts as a lane, or a start's place (lane-places.ts), as its session has no record till
 * its worktree is made. So no two projects' starts or returns share the last lane (RISA-6164).
 */
export const claimStartStep: Step<Where & { next: Next }, Started> = {
  name: "fleet",
  runs: ({ workOff, hubDown }) => !workOff && !hubDown,
  fails: "throws",
  step(
    facts,
    { fleet, target, machine, account, room, backOn, next, pickWithout, maybeLive, unclaimed, hub = null },
    say,
  ) {
    const { p, g, env, mode } = facts;
    const { now } = g.facts;
    const { dryRun } = mode;
    const { choice } = next;
    const candidate = candidateOf(next);
    // One left by an earlier tick, cut off between its claim and its start.
    if (!dryRun) givePlace(env, p.sessions);
    if (!candidate?.topic) return { start: false, choice };
    /** Why the checkout takes no new work now, asked once, before the first start or plan; null: it does. */
    let checkout: string | null | undefined;
    const checkoutHolds = (): string | null =>
      checkout === undefined ? (checkout = askCheckout()) : checkout;
    const askCheckout = (): string | null => {
      // A dry run fetches and forwards nothing: it reads the claim as it would be made.
      if (dryRun) return null;
      const fit = checkoutFit(p.main, branchKinds(loadConfig({ env }).config).trunk);
      const why = "why" in fit ? fit.why : null;
      const door = reportDoor(p, env, hub);
      tellCheckout(why, { now, machine, main: p.main }, door, readState(p.state).checkoutNotice, say);
      if (why !== null) {
        say(`checkout: ${why}: no new work here`);
        return `checkout: ${why}: no new work here`;
      }
      // The pick was made from the checkout as it stood: what the fast-forward brought (a topic done, a hold, a
      // dependency) isn't in it. Nothing is claimed on it; the next tick picks from the forwarded checkout.
      if ("forwarded" in fit && fit.forwarded) {
        const forwarded = "the checkout was just brought level with origin's trunk: picked again next tick";
        say(`checkout: ${forwarded}`);
        return forwarded;
      }
      return null;
    };
    const project = target?.project ?? "";
    let machines: Machines | undefined;
    const known = () => (machines ??= machinesOn(fleet, target, { machine, now }));
    const othersHave = (tag: string) => otherWith(known(), tag);
    const whoOffers = (tag: string) => offering({ records: known().others, unread: known().unread }, tag);
    /** What TOPIC's row, as the pick read it, asks of a machine. */
    const marksOf = (topic: string) => {
      const flags = g.facts.rows.find((r) => r.topic === topic)?.flags ?? [];
      const kept = onlyOn(flags);
      const only = kept && kept !== machine ? { machine: kept, works: () => worksHere(known(), kept) } : null;
      return { must: needsIn(flags), only, whoOffers };
    };
    let planRead = false;
    const needs = (topic: string) => {
      const needed = neededBy(p.main, topic, { env, fetch: !planRead });
      if (Array.isArray(needed)) planRead = true;
      return needed;
    };
    const refused: Record<string, string> = {};
    const tried: Tried[] = [];
    /** The step's end, a hold of a fault kept and told first. */
    const ended = (as: Started): Started => {
      if (!dryRun) tellHeldStarts(facts, tried, machine, say);
      return as;
    };
    let [picked, trying]: [DispatchPick, DispatchPick] = [choice, candidate];
    for (;;) {
      const topic = trying.topic!;
      const holds = trying.action === "reopen" ? null : checkoutHolds();
      if (holds !== null) return ended({ start: false, choice: notStarted(picked, topic, holds) });
      const { start, why, whole, fault } = tryHere(trying);
      tried.push({ topic, why, whole, fault });
      if (start || !why) return ended({ start, choice: picked });
      if (whole || Object.hasOwn(refused, topic))
        return ended({ start: false, choice: notStarted(picked, topic, why) });
      refused[topic] = why;
      let again: DispatchPick;
      try {
        again = pickWithout(refused).choice;
      } catch (e) {
        const unread = `${why}; no other is started, as the claims couldn't be read again (${wordsOf(e)})`;
        say(`fleet: ${topic}: ${unread}`);
        return ended({ start: false, choice: notStarted(picked, topic, unread) });
      }
      picked = { ...again, ...withReasons(again, refused) };
      const then = candidateOf({ choice: picked });
      if (then) {
        trying = then;
        continue;
      }
      // None is left: the first one's reason is the choice's, the others' are among the pick's own.
      const first = candidate.topic;
      return ended({
        start: false,
        choice: picked.action === "none" ? notStarted(picked, first, refused[first]!) : picked,
      });
    }

    /** CANDIDATE, a start, a plan or a return, asked of this machine and claimed; WHOLE: a no to every topic. */
    function tryHere(
      candidate: DispatchPick,
    ): Pick<ReturnType<typeof claimStep>, "start" | "why" | "whole" | "fault"> {
      let started: ReturnType<typeof claimStep>;
      let written: Claim | null = null;
      const returns = candidate.action === "reopen";
      const session = `prd-${candidate.topic}`;
      // Its last start's worktree is still going: rm's last steps would take the new one's slot and record.
      const going = removalHolds(
        p.state,
        returns ? session : `${candidate.action === "plan" ? "plan" : "prd"}-${candidate.topic}`,
      );
      if (going) return { start: false, why: going };
      // Before any place or claim: the mark of that launch stands, neither renewed nor taken off.
      if (returns && maybeLive?.has(session))
        return {
          start: false,
          why: `its last launch may have left a session running (${session}), which can't be told yet; the dispatcher's log says why`,
          fault: true,
        };
      let slot = false;
      const slotBack = () => {
        if (slot && returns) writeRecord(p.sessions, session, { launchingAt: undefined });
        else if (slot) givePlace(env, p.sessions);
        slot = false;
      };
      try {
        const m = loadMachineConfig({ env });
        const at = new Date(now).toISOString();
        const claimIn = fleet?.claimIn;
        const claim =
          target && fleet && claimIn
            ? (topic: string) => {
                const ours = {
                  project,
                  topic,
                  machine,
                  account: returns
                    ? backOn(topic)
                    : account(topic, candidate.action === "plan" ? "plan" : "prd"),
                  at,
                  kind: candidate.action === "plan" ? ("plan" as const) : ("lane" as const),
                };
                if (dryRun) return { holder: { ...ours, renewedAt: at, state: "running" as const } };
                // The account's budget goes with the claim: its write refuses one lane too many (RISA-1782).
                const got = underAccounts(env, () => {
                  const budget = budgetLanes(fleet, target.store, ours.account, env);
                  // One lane too few is counted there: no place is taken till that lane's claim is through (RISA-6204).
                  // Null: this project's lanes couldn't be gone through. The machine's other projects mark their own (RISA-6261).
                  const behind = () =>
                    unclaimed === null ||
                    [...(unclaimed ?? []), ...behindBeside(env, p.sessions)].includes(ours.account ?? "");
                  if (budget !== null && ours.account && behind())
                    return { holder: null, behind: ours.account };
                  return claimIn(target.store, { ...ours, budget });
                });
                written = got.holder?.machine === machine ? got.holder : null;
                return got;
              }
            : null;
        const cap = laneCapOf(m);
        const running = () =>
          cap === null ? 0 : lanesTaken(env, m, { sessions: p.sessions, name: session });
        const fits = (action: string, topic: string) =>
          mayStartHere({
            topic,
            cap,
            running: running(),
            ...marksOf(topic),
            needs: () => (action === "start" ? needs(topic) : []),
            has: tagsOf(m, env),
            othersHave,
            account: action === "start" ? room(topic) : null,
          });
        // A plan takes no lane and has no plan text yet: only a start is held by the cap, a tag or an account.
        const may = ({ action, topic }: { action: string; topic: string }) => {
          if (action === "plan") return { ok: true } as const;
          const file = machineConfigPath(env);
          const got = fits(action, topic);
          if (!got.ok || dryRun) return got;
          const mark = () => writeRecord(p.sessions, session, { launchingAt: new Date().toISOString() });
          if (cap === null || !file) {
            // No place to take, but a return cut off is found by its mark (launch-left.ts).
            slot = returns;
            if (slot) mark();
            return got;
          }
          // Under the lock the count alone, again: what a start needs may take a fetch.
          const taken = () => {
            const room = mayStartHere({ cap, running: running() });
            slot = room.ok;
            if (slot && returns) mark();
            else if (slot) takePlace(env, p.sessions, session);
            return room;
          };
          return withLock(join(dirname(file), ".lane-place.lock"), taken, { what: "the machine's lanes" });
        };
        started = claimStep({ project, machine, choice: candidate, may, claim });
      } catch (e) {
        slotBack();
        say(`fleet: ${wordsOf(e)}; no claim, so nothing starts`);
        return { start: false, why: `its claim couldn't be made (${wordsOf(e)})`, whole: true, fault: true };
      }
      const ours = written as Claim | null;
      if (started.start && ours && fleet?.dropIn && target) {
        let over: string | null;
        let whole = false;
        try {
          over = overFleetBudget(fleet, target.store, ours, env);
        } catch (e) {
          over = `its account's budget across the fleet couldn't be checked (${wordsOf(e)})`;
          whole = true;
        }
        if (over) {
          let dropped = returns ? "its claim counts on no account again" : "its claim dropped";
          try {
            const held = { project, topic: ours.topic, machine };
            const got =
              returns && fleet.renewIn
                ? fleet.renewIn(target.store, {
                    ...held,
                    at: new Date(now).toISOString(),
                    account: null,
                    kind: "rest",
                  })
                : fleet.dropIn(target.store, { ...held, by: machine });
            // `false`: the hub gave no answer, and the claim may stand.
            if (got.written === false) throw new Error("the hub gave no answer");
          } catch (e) {
            dropped = `${returns ? "taking its claim off the account" : "dropping its claim"} failed (${wordsOf(e)})`;
            whole = true;
          }
          const line = `fleet: ${project}/${ours.topic} not started: ${over}; ${dropped}`;
          started = {
            start: false,
            why: over,
            ...(whole ? { whole: true, fault: true } : {}),
            lines: [...started.lines, line],
          };
        }
      }
      if (!started.start) slotBack();
      for (const l of started.lines) say(dryRun ? l.replace(/^fleet: claimed/, "fleet: would claim") : l);
      return started;
    }
  },
};
