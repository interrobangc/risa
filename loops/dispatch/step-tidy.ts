// The tidy as a step of the tick (RISA-5075): `tidy --yes`, once an hour, on a tick that did nothing else. Its
// clock starts with the first tick that finds none.
import { releaseCommand } from "../sessions/door.ts";
import type { Pick as DispatchPick } from "../scheduling/door.ts";
import { tidyDue } from "./cadence.ts";
import { launchBin } from "./launch-bin.ts";
import { resultOf, run } from "./run.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { Step } from "./step.ts";

/** A state with no tidy yet counts from this tick. */
export const tidyClockStep: Step<object, void> = {
  name: "tidy",
  runs: ({ dryRun, hubDown }) => !dryRun && !hubDown,
  fails: "throws",
  step(facts) {
    if (facts.g.state.lastTidy !== undefined) return;
    stepDoor(facts).update((s) => void (s.lastTidy ??= facts.g.facts.now));
  },
};

/** ACTION: the pick's. BUSY: whether the tick did anything beside it that the tidy waits for. */
type Earlier = { action: DispatchPick["action"]; busy: boolean };

/** Returns whether it ran. */
export const tidyStep: Step<Earlier> = {
  name: "tidy",
  runs: ({ dryRun, paused, hubDown }) => !dryRun && !paused && !hubDown,
  fails: "throws",
  step(facts, { action, busy }, say) {
    const { p, g, env, mode } = facts;
    const { now } = g.facts;
    if (busy || !tidyDue(readState(p.state), now, { action, paused: mode.paused })) return false;
    const tool = releaseCommand(launchBin({ main: p.main, env }), "tidy-cli.ts");
    const r = run("node", [tool, "--yes"], { cwd: p.main });
    stepDoor(facts).update((s) => void (s.lastTidy = now));
    say(`tidy --yes: ${resultOf(r)}`);
    return true;
  },
};
