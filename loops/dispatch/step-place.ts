// What the fleet makes of the pick, as steps of the tick (RISA-5075): at the project's home the start is claimed, or
// offered when this machine can't run it; away from it, one of the queue's offers is placed here (place.ts).
// Scheduling decides both.
import { laneCapOf, loadMachineConfig } from "../config/machine.ts";
import type { Claims, Offer, Pick as DispatchPick } from "../scheduling/door.ts";
import { runningLanes } from "../sessions/door.ts";
import { budgetLanes, overFleetBudget, placeStep, publishedPlan } from "./place.ts";
import type { FleetDigest } from "./project-load.ts";
import type { Target } from "./step-claims.ts";
import { stepDoor } from "./step-door.ts";
import type { StartAccount } from "./step-limits.ts";
import type { Next } from "./step-pick.ts";
import type { Step } from "./step.ts";

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
type Fleet = FleetDigest & Required<Pick<FleetDigest, "homeStep" | "claimIn">>;
type Where = {
  target: Target;
  machine: string;
  account: StartAccount["nameOf"];
  /** Whether a topic's start has an account with room here (step-limits.ts). */
  room: StartAccount["room"];
};

/** What the home made of the pick: whether it starts here, what is offered instead, and the choice now. */
export type Started = { start: boolean; offer: Offer | null; choice: DispatchPick };

/**
 * The start the home claims or offers: the pick's own, or the one the load gate held. A lone urgent item's
 * hotfix is held by the gate and the lane cap as a start is (RISA-1743). Pure.
 */
export const candidateOf = ({
  choice,
  behindLoad,
}: Pick<Next, "choice" | "behindLoad">): DispatchPick | null =>
  choice.action === "start" || choice.action === "hotfix" ? choice : behindLoad;

/** CHOICE once the home doesn't start CANDIDATE, by WHY. Pure. */
export function notStarted(choice: DispatchPick, topic: string, why: string): DispatchPick {
  const ours = choice.action === "start" || choice.action === "hotfix";
  const reasons = [{ topic, why }, ...choice.reasons.filter((r) => r.topic !== topic)];
  return { action: "none", why: ours ? `${topic}: ${why}` : choice.why, reasons };
}

/**
 * The home's start (scheduling's homeStep): it claims first, a refused claim skips it naming the holder; one this
 * machine can't run (the gate, the machine's lane cap, no account with room) is the digest's offer while its plan is on origin's trunk.
 * A claim just written is checked against its account's budget across the fleet once more (RISA-1782,
 * overFleetBudget): over it, or unchecked, the claim is dropped and nothing starts.
 */
export const homeStartStep: Step<Where & { fleet: Fleet; next: Next }, Started | null> = {
  name: "fleet",
  runs: ({ homeBlocked, hubDown }) => !homeBlocked && !hubDown,
  fails: "throws",
  step(facts, { fleet, target, machine, account, room, next }, say) {
    const { p, g, env, mode } = facts;
    const { now } = g.facts;
    const { project, store } = target;
    const { dryRun } = mode;
    const { choice } = next;
    const candidate = candidateOf(next);
    let started: ReturnType<Fleet["homeStep"]>;
    let written: Claims["claims"][number] | null = null;
    try {
      const m = loadMachineConfig({ env });
      const at = new Date(now).toISOString();
      const claim = (topic: string) => {
        const ours = { project, topic, machine, account: account(topic), at };
        if (dryRun) return { holder: { ...ours, renewedAt: at, state: "running" as const } };
        // The account's budget goes with the claim: its write refuses one lane too many (RISA-1782).
        const got = fleet.claimIn(store, { ...ours, budget: budgetLanes(fleet, store, ours.account, env) });
        written = got.holder?.machine === machine ? got.holder : null;
        return got;
      };
      const published = (topic: string) => publishedPlan(p.main, topic, env);
      const laneRoom = { cap: laneCapOf(m), running: runningLanes(m, { now }) };
      const offered = g.state.offer ?? null;
      const { gate } = g;
      started = fleet.homeStep({
        project,
        machine,
        choice: candidate,
        offered,
        gate,
        laneRoom,
        // Asked before any claim, and of a start alone: a hotfix opens as any session does. Under a fleet lock
        // on an account this machine doesn't list, none here has room: the start is only offered.
        account: next.behindLock
          ? { ok: false, why: next.behindLock }
          : candidate?.action === "start" && candidate.topic
            ? room(candidate.topic)
            : null,
        published,
        claim,
        now,
      });
    } catch (e) {
      say(`fleet: ${wordsOf(e)}; no claim or offer`);
      return null;
    }
    const ours = written as Claims["claims"][number] | null;
    if (started.start && ours && fleet.dropIn) {
      let over: string | null;
      try {
        over = overFleetBudget(fleet, store, ours, env);
      } catch (e) {
        over = `its account's budget across the fleet couldn't be checked (${wordsOf(e)})`;
      }
      if (over) {
        let dropped = "its claim dropped";
        try {
          fleet.dropIn(store, { project, topic: ours.topic, machine, by: machine });
        } catch (e) {
          dropped = `dropping its claim failed (${wordsOf(e)})`;
        }
        const line = `fleet: ${project}/${ours.topic} not started: ${over}; ${dropped}`;
        started = { start: false, offer: started.offer, why: over, lines: [...started.lines, line] };
      }
    }
    const { start, why, offer, lines } = started;
    for (const l of lines) say(dryRun ? l.replace(/^fleet: claimed/, "fleet: would claim") : l);
    if (!dryRun && JSON.stringify(offer) !== JSON.stringify(g.state.offer ?? null))
      stepDoor(facts).update((s) => {
        if (offer) s.offer = offer;
        else delete s.offer;
      });
    const topic = candidate?.topic;
    return { start, offer, choice: topic && !start && why ? notStarted(choice, topic, why) : choice };
  },
};

/** The topic placed here this tick, its claim this machine's, and the choice: its start. */
export type Placed = { topic: string | null; choice: DispatchPick };
/** Fleet's parts with all the placing takes. */
export type PlacingFleet = Required<FleetDigest>;

/**
 * The placement (scheduling's placeTick), away from the home with no brake on: the queue's first offer this machine
 * can run, when it is this project's. With no account that has room here (the tick's pick) it runs none, and the
 * offer stays for another machine.
 */
export const placingStep: Step<Where & { fleet: PlacingFleet; choice: DispatchPick }, Placed> = {
  name: "fleet",
  runs: ({ paused, hubDown }) => !paused && !hubDown,
  fails: "throws",
  step({ p, g, env, mode }, { fleet, target, machine, choice: before, account, room }, say) {
    let choice = before;
    const start = (topic: string, why: string) => {
      choice = { action: "start", topic, why, reasons: before.reasons.filter((r) => r.topic !== topic) };
    };
    const how = { fleet, target, machine, gate: g.gate, env, now: g.facts.now, dryRun: mode.dryRun };
    try {
      const topic = placeStep(p, { ...how, account, room, start, out: say });
      return { topic, choice };
    } catch (e) {
      say(`fleet: ${wordsOf(e)}; nothing placed`);
      return { topic: null, choice };
    }
  },
};
