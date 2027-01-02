// The services on landed code, as a step of the tick (RISA-6403): a landing from another machine asks for no restart
// here, where the checkout only takes its commits from origin. So each tick, on every machine, a service that opts in
// (`restartOnLand`) and runs older code than the main checkout is restarted as after a landing. Landing decides and
// asks (services-restart.ts); the state keeps the HEAD last settled, so each is asked for, or told of, once.
import { branchKinds, loadConfig } from "../config/config.ts";
import { restartPulled } from "../landing/door.ts";
import { readState, updateState } from "./state.ts";
import type { Step, StepFacts } from "./step.ts";

type Facts = Pick<StepFacts, "env" | "mode"> & { p: Pick<StepFacts["p"], "main" | "state"> };

export const servicesStep: Step<{ restart?: typeof restartPulled }, void, Facts> = {
  name: "services",
  runs: ({ dryRun }) => !dryRun,
  fails: "said",
  step({ p, env }, { restart = restartPulled }, say) {
    const { trunk } = branchKinds(loadConfig({ env }).config);
    const done = restart({ main: p.main, trunk, asked: readState(p.state).servicesOn, env });
    if (!done) return;
    updateState(p.state, (s) => void (s.servicesOn = done.head));
    if (done.said) say(`services: ${done.said}`);
  },
};
