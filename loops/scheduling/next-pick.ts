// The choice between the picks (RISA-5075): the project's (pick.ts) and a resume that is due. Pure: the tick
// hands in what it read. Every machine with work on picks for itself; nothing here knows of another machine.
import { pick } from "./pick.ts";
import type { Pick, PickFacts } from "./pick-facts.ts";

/** What the choice reads beside the pick's facts. */
export type NextHow = {
  /** The dead session a resume opens this tick, or null. */
  resume: { session: string; worktree: string; why: string } | null;
  /** The topics this machine holds a running claim for. */
  lanes: string[];
  /** Why nothing starts here: this machine's work switch is off; else empty. */
  workOff: string | null | undefined;
};

/**
 * What the tick does next. pickReasons: the pick's own reasons, before a resume or the work switch rewrites
 * them; laneCare: with work off, it is the resume of a lane this machine claims, which the switch doesn't hold;
 * behindLoad: the pick the load gate alone holds, else null. behindLock: why no account here can run it, when
 * the fleet is locked to an account this machine doesn't list (the drain's `unlisted`, RISA-2660): behindLoad
 * is then the start the pick would make but for that, and only a start; else null.
 */
export function nextPick(facts: PickFacts, { resume, lanes, workOff }: NextHow) {
  let choice: Pick = pick(facts);
  // The pick's own reasons, before the work switch rewrites them: the dead lanes' (dead-lane.ts).
  const pickReasons = choice.reasons;
  // A resume takes the tick's action: the pick's waits a tick.
  if (resume)
    choice = {
      action: "resume",
      session: resume.session,
      worktree: resume.worktree,
      why: resume.why,
      reasons: [
        ...(choice.topic && choice.action !== "none"
          ? [{ topic: choice.topic, why: `waits a tick: the resume of ${resume.session} goes first` }]
          : []),
        ...choice.reasons,
      ],
    };
  // Work off here: nothing starts, plans, reopens or asks. Only the resume of a session whose topic this
  // machine holds a running claim for passes (laneCare): the lane is this machine's, whatever the switch says.
  const laneSession = (s: string | undefined) => lanes.some((t) => s === `prd-${t}` || s === `plan-${t}`);
  const laneCare = Boolean(workOff) && choice.action === "resume" && laneSession(choice.session);
  if (workOff && !laneCare && choice.action !== "none")
    choice = {
      action: "none",
      why: workOff,
      reasons: [
        ...(choice.topic ? [{ topic: choice.topic, why: `waits: ${workOff}` }] : []),
        ...choice.reasons,
      ],
    };

  const unlisted = facts.drain?.unlisted ?? null;
  const held = (facts.busy || unlisted !== null) && !workOff && choice.action === "none";
  const open =
    unlisted !== null && facts.drain ? { drain: { ...facts.drain, state: "normal" as const } } : {};
  const behind = held ? pick({ ...facts, busy: false, ...open }) : null;
  if (unlisted === null) return { choice, pickReasons, laneCare, behindLoad: behind, behindLock: null };
  const behindLoad = behind?.action === "start" ? behind : null;
  return { choice, pickReasons, laneCare, behindLoad, behindLock: behindLoad ? unlisted : null };
}
