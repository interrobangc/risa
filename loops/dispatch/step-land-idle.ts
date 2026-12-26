// The land-idle backstop as a step of the tick (RISA-5075): an orchestrator idle after a
// landing with no rotation since. land-idle.ts gathers and decides; each nudge and report is filed and each
// rotate run through the step's door, a rotate only once the store fetched again says the same (RISA-5272).
import { toolCmd } from "../config/config.ts";
import type { RotationGates } from "./dispatch-context.ts";
import type { Drain } from "../scheduling/door.ts";
import {
  LAND_IDLE_MIN,
  LAND_IDLE_SESSION,
  gatherLandIdle,
  landIdleDecide,
  standingIdleWhy,
} from "./land-idle.ts";
import type { LandIdleAction, LandIdleState } from "./land-idle.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step } from "./step.ts";
import { claimedItemsOf, storeNow, topicItemsNow } from "./topic-items.ts";

/** One land-idle report's text. */
function landIdleText(a: LandIdleAction, idleMin: number) {
  const head =
    a.since === "start"
      ? `${a.session} started at ${a.landedAt}, has landed nothing since and has sat idle ${a.minutes} min (${a.why}).`
      : `${a.session} landed prd/${a.topic} at ${a.landedAt} and has sat idle ${a.minutes} min since with no rotation (${a.why}).`;
  if (a.type === "nudge")
    return `${head} If it stays idle ${2 * idleMin} min, the dispatcher runs ${toolCmd.prd} rotate ${a.topic} to free its lane.`;
  if (a.type === "report-refused")
    return `${toolCmd.prd} rotate ${a.topic}, run by the dispatcher after ${a.session}'s ${a.since === "start" ? "start" : "landing"} at ${a.landedAt}, failed: ${a.line ?? "no output"}. It isn't tried again for this landing: rotate or close it by hand (${toolCmd.prd} rotate ${a.topic}).`;
  return head;
}

const WOULD = { nudge: "report", rotate: "rotate", "report-refused": "report the failed rotate of" };

/** Says what each of ACTIONS would do. */
function sayWould(actions: LandIdleAction[], say: Say) {
  for (const a of actions) say(`land-idle: would ${WOULD[a.type]} ${a.topic} (${a.why})`);
}

/** PREV and NEXT: the entries before and after the decision; an act that failed corrects NEXT's own. */
type Facts = {
  prev: LandIdleState;
  next: LandIdleState;
  idleMin: number;
  /** what stops A's rotate, looked at right before it; null: nothing does */
  look: (a: LandIdleAction) => string | null;
};

/** Runs A's rotate and reports its first line; a failed one is noted, and reported next tick. One the last look stops is decided anew next tick. */
function rotateOne(a: LandIdleAction, { prev, next, idleMin, look }: Facts, door: StepDoor, say: Say) {
  const stops = look(a);
  if (stops) {
    next[a.topic] = prev[a.topic];
    return say(`land-idle: ${a.topic} is left as it is: ${stops}`);
  }
  const { ok, said } = door.rotateIdle(a.topic);
  if (!ok) {
    // Reported once, next tick (report-refused), from the entry.
    const e = next[a.topic];
    if (e) e.failed = said;
    return say(`land-idle: ${toolCmd.prd} rotate ${a.topic} failed: ${said}`);
  }
  const text = `${landIdleText(a, idleMin)} The dispatcher ran ${toolCmd.prd} rotate ${a.topic}: ${said}`;
  const failed = door.report({ topic: a.topic, text, session: LAND_IDLE_SESSION });
  say(`land-idle: rotated ${a.topic}: ${said}${failed === null ? "" : " (its report wasn't filed)"}`);
}

/** Files A's report; one that wasn't filed is tried again next tick. */
function reportOne(a: LandIdleAction, { next, idleMin }: Facts, door: StepDoor, say: Say) {
  const text = landIdleText(a, idleMin);
  const failed = door.report({ topic: a.topic, text, session: LAND_IDLE_SESSION });
  if (failed === null)
    return say(`land-idle: reported ${a.topic} (${a.type === "nudge" ? a.why : "the rotate failed"})`);
  if (a.type === "nudge") delete next[a.topic];
  else delete next[a.topic]?.refusedAt;
  say(`land-idle: filing the report for ${a.topic} failed: ${failed}`);
}

/** Applies ACTIONS in order through DOOR, then writes the entries that changed. Returns whether it acted. */
export function actOnLandIdle(actions: LandIdleAction[], facts: Facts, door: StepDoor, say: Say): boolean {
  const { prev, next } = facts;
  let acted = false;
  for (const a of actions) {
    if (a.type === "rotate") rotateOne(a, facts, door, say);
    else reportOne(a, facts, door, say);
    acted = true;
  }
  if (JSON.stringify(next) !== JSON.stringify(prev)) door.update((s) => void (s.landIdle = next));
  return acted;
}

/** Returns whether it acted. Not while paused or draining. `gates`: what stops a rotation on this machine. */
export const landIdleStep: Step<{ drain: Drain; gates: RotationGates }> = {
  name: "land-idle",
  runs: (mode) => !mode.paused && !mode.hubDown,
  fails: "said",
  step(facts, { drain, gates }, say) {
    if (drain.state !== "normal") return false;
    const { p, g, env, mode } = facts;
    const { main, sessions } = p;
    const claimed = claimedItemsOf(topicItemsNow(main, facts.handed.sendNotices));
    const read = gatherLandIdle({
      main,
      env,
      sessionsDir: sessions,
      records: g.records,
      pickFacts: g.facts,
      claimed,
    });
    const prev = readState(p.state).landIdle ?? {};
    const { actions, state } = landIdleDecide({ ...read, gates }, prev, g.facts.now);
    // The tick's fetch may be minutes old, and another machine may have claimed an item since. A replan's
    // rotate rests on no item.
    const look = ({ topic }: LandIdleAction) => {
      if (!read.topics.find((t) => t.topic === topic)?.standingWhy) return null;
      if (!storeNow(main)) return "the store couldn't be fetched again";
      return standingIdleWhy(g.facts, topic, { claimed, main })
        ? null
        : "it has work now, or its items can't be read";
    };
    const act = { prev, next: state, idleMin: read.idleMin ?? LAND_IDLE_MIN, look };
    if (!mode.dryRun) return actOnLandIdle(actions, act, stepDoor(facts), say);
    sayWould(actions, say);
    return false;
  },
};
