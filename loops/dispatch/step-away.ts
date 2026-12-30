// Away mode's copy on this machine (RISA-5788) as a step of the tick: read off the hub each round, on every
// machine whoever leads, so that the guard goes by the last setting even with the hub down.
import { refreshAway } from "../sessions/door.ts";
import type { HubCall } from "./step-early.ts";
import type { Step, StepFacts } from "./step.ts";

/** HUB: a test's. DIR: a test's folder of the copy. */
export const awayStep: Step<
  { hub: HubCall | null; dir?: string },
  void,
  Pick<StepFacts, "env"> & { mode: { dryRun: boolean; hubDown: boolean } }
> = {
  name: "away mode",
  runs: ({ dryRun, hubDown }) => !dryRun && !hubDown,
  fails: "said",
  step: ({ env }, { hub, dir }) => void refreshAway({ env, hub, dir }),
};
