// The choice between the picks (RISA-5075): the project's (pick.ts), a resume that is due, and on a machine away
// from the project's home the pick over its claimed lanes alone. Pure: the tick hands in what it read.
import { pick } from "./pick.ts";
import type { Pick, PickFacts } from "./pick-facts.ts";

/** What the choice reads beside the pick's facts. */
export type NextHow = {
  /** The dead session a resume opens this tick, or null. */
  resume: { session: string; worktree: string; why: string } | null;
  /** The topics this machine claims. */
  lanes: string[];
  /** Why the project's own picks wait here: another machine is its home; else empty. */
  homeBlocked: string | null | undefined;
  /** The facts over the claimed lanes alone (awayFacts). */
  away?: (facts: PickFacts, o: { lanes: string[] }) => PickFacts;
};

/**
 * What the tick does next. pickReasons: the pick's own reasons, before a resume or the home gate rewrites
 * them; laneCare: it is a claimed lane's, which another machine's home doesn't hold; behindLoad: the pick the
 * load gate alone holds at the project's home, for the fleet to offer (RISA-5122), else null. behindLock: why
 * no account here can run it, when the fleet is locked to an account this machine doesn't list (the drain's
 * `unlisted`, RISA-2660): behindLoad is then the start the pick would make but for that, and only a start,
 * so the home offers it to a machine that lists the account; else null.
 */
export function nextPick(facts: PickFacts, { resume, lanes, homeBlocked, away }: NextHow) {
  let choice: Pick = pick(facts);
  // The pick's own reasons, before the home gate rewrites them: the dead lanes' (dead-lane.ts).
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
  // Away from the home with claimed lanes (fleet-placement-2): the pick over those lanes alone
  // (awayFacts); its reopen or reopen ask of a claimed topic passes the home gate, as does the
  // resume of a claimed lane's session. laneCare: the tick takes one (placement waits on it).
  let laneCare = false;
  const laneSession = (s: string | undefined) => lanes.some((t) => s === `prd-${t}` || s === `plan-${t}`);
  if (homeBlocked && lanes.length) {
    if (choice.action === "resume" && laneSession(choice.session)) laneCare = true;
    else if (away) {
      const lane = pick(away(facts, { lanes }));
      if ((lane.action === "reopen" || lane.action === "ask") && lane.topic && lanes.includes(lane.topic)) {
        laneCare = true;
        const held = choice.action !== "none" && choice.topic && choice.topic !== lane.topic;
        choice = {
          ...lane,
          reasons: [
            ...lane.reasons,
            ...(held ? [{ topic: choice.topic, why: `waits: ${homeBlocked}` }] : []),
          ],
        };
      }
    }
  }
  // Another machine's home: the pick's start, plan, reopen, ask or resume waits.
  if (homeBlocked && !laneCare && choice.action !== "none")
    choice = {
      action: "none",
      why: homeBlocked,
      reasons: [
        ...(choice.topic ? [{ topic: choice.topic, why: `waits: ${homeBlocked}` }] : []),
        ...choice.reasons,
      ],
    };

  const unlisted = facts.drain?.unlisted ?? null;
  const held = (facts.busy || unlisted !== null) && !homeBlocked && choice.action === "none";
  const open =
    unlisted !== null && facts.drain ? { drain: { ...facts.drain, state: "normal" as const } } : {};
  const behind = held ? pick({ ...facts, busy: false, ...open }) : null;
  if (unlisted === null) return { choice, pickReasons, laneCare, behindLoad: behind, behindLock: null };
  const behindLoad = behind?.action === "start" ? behind : null;
  return { choice, pickReasons, laneCare, behindLoad, behindLock: behindLoad ? unlisted : null };
}
