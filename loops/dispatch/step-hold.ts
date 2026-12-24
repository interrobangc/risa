// The pause until an item ships, as a step of the tick (RISA-5075), before the pick: the hub's releases read
// once, and one that carries the item lifts the pause, says so and files a report. Scheduling decides
// (holdLifts).
import type { Release } from "../landing/door.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { thisMachine } from "../store/live-backend.ts";
import { HOLD_SESSION } from "./names.ts";
import { holdLifts, liftPause, pauseProject } from "../scheduling/door.ts";
import type { PauseHubOpts } from "../scheduling/door.ts";
import type { DispatchState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Mode, Say, Step, StepFacts } from "./step.ts";

type Facts = Pick<StepFacts, "p" | "g" | "env" | "handed"> & {
  mode: Pick<Mode, "dryRun" | "paused" | "hubDown">;
};
/** RELEASES: how the hub's are listed. HUB: the hub call a test hands in. */
type Earlier = {
  releases: (opts: { env: NodeJS.ProcessEnv }) => Release[];
  hub?: PauseHubOpts["hub"] | null;
};
type Paused = { at: string; why: string; until: string; hub?: boolean };
/** How the lift went. UNANSWERED: this machine's own got no answer, and the row is gone now. */
type Lifted = { how: ReturnType<typeof liftPause>; unanswered: boolean };

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The release that carries PAUSED's item, or null: none does yet, or they can't be read. */
function releaseFor(paused: Paused, { env }: Facts, { releases }: Earlier, say: Say): Release | null {
  try {
    return holdLifts(paused, releases({ env }));
  } catch (e) {
    say(`pause kept: couldn't read the releases for ${paused.until} (${wordsOf(e)})`);
    return null;
  }
}

/**
 * Lifts the hub's pause on the hub, or null: a line says why it is kept. Only while its row is no newer.
 * One already gone says "none" (the machine that lifted it files the report), unless this machine had begun
 * that lift (`pauseLifting`), its answer lost.
 */
function liftOnHub(
  paused: Paused,
  { g, env }: Facts,
  { hub }: Earlier,
  door: Pick<StepDoor, "update">,
  say: Say,
): Lifted | null {
  try {
    const project = pauseProject(env);
    if (!project || !(hub || hubConfigured(env))) {
      const why = project ? "this machine has no hub configured" : "this project has no name";
      say(`pause kept: it is the hub's, and ${why} to lift it`);
      return null;
    }
    // Noted first: a lift that commits but whose answer is lost still files its report.
    const begun = g.state.pauseLifting === paused.at;
    if (!begun)
      door.update((s) => {
        if (s.paused?.at === paused.at) s.pauseLifting = paused.at;
      });
    const how = liftPause(project, { notAfter: paused.at }, { env, ...(hub ? { hub } : {}) });
    return how === "none" && begun ? { how: "lifted", unanswered: true } : { how, unanswered: false };
  } catch (e) {
    say(`pause kept: couldn't lift it on the hub for ${paused.until} (${wordsOf(e)})`);
    return null;
  }
}

/**
 * Clears PAUSED from the state, only while it is still the one there: a --pause written since stays. What
 * stands then: null, or the pause set here in an outage (`pending`), unsent; undefined: nothing cleared.
 */
function clearPause(paused: Paused, env: NodeJS.ProcessEnv, door: Pick<StepDoor, "update">) {
  let next: DispatchState["paused"] | undefined;
  door.update((s) => {
    if (s.paused?.until !== paused.until || s.paused?.at !== paused.at) return;
    next = s.paused.pending ? { ...s.paused.pending, machine: thisMachine(env) } : null;
    s.paused = next;
    delete s.pauseLifting;
  });
  return next;
}

/** The line of a pause lifted by RELEASE, and its report (null: another machine files it). Pure. */
export function liftWords(
  { why, until }: Pick<Paused, "why" | "until">,
  { project, version: v }: Pick<Release, "project" | "version">,
  { how, unanswered }: Lifted,
  stands: boolean,
): { line: string; report: string | null } {
  const version = `v${String(v).replace(/^v/, "")}`;
  const still = stands ? "; the pause set here in the outage stands" : "";
  if (how === "none")
    return {
      line: `pause cleared: the hub's, for ${until} (in ${version}), was lifted already${still}`,
      report: null,
    };
  const maybe = unanswered
    ? " (this machine's lift got no answer: it may have been lifted elsewhere first)"
    : "";
  return {
    line: `pause lifted: ${until} is in ${version}${maybe}${still}`,
    report: unanswered
      ? `The dispatcher's pause (${why}) is lifted: ${until} is in ${project} ${version}${maybe}.`
      : `The dispatcher's pause (${why}) lifted itself: ${until} is in ${project} ${version}.`,
  };
}

/** On a real tick, paused. What it clears, the facts of this tick show too: the pick reads them. */
export const holdStep: Step<Earlier, void, Facts> = {
  name: "pause",
  runs: ({ dryRun, paused, hubDown }) => !dryRun && paused && !hubDown,
  fails: "throws",
  step(facts, earlier, say) {
    const { g, env } = facts;
    if (!g.state.paused?.until) return;
    const paused = g.state.paused as Paused;
    const release = releaseFor(paused, facts, earlier, say);
    if (!release) return;
    const door = stepDoor(facts);
    const lifted = paused.hub
      ? liftOnHub(paused, facts, earlier, door, say)
      : { how: "lifted" as const, unanswered: false };
    if (!lifted) return;
    if (lifted.how === "newer")
      return say(`pause kept: the hub holds a newer one than that for ${paused.until}`);
    const next = clearPause(paused, env, door);
    if (next === undefined) return;
    g.state.paused = next;
    g.facts.paused = next !== null;
    const { line, report } = liftWords(paused, release, lifted, next !== null);
    say(line);
    if (report === null) return;
    const failed = door.report({ topic: "dispatch", text: report, session: HOLD_SESSION });
    if (failed !== null) say(`pause lifted, but filing its report failed: ${failed}`);
  },
};
