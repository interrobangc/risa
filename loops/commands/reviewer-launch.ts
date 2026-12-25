// How a reviewer (review/door.ts runSkeptic) is started on this machine: the machine config's program and
// model for the `skeptic` role, the hook a one-shot run is given, and an environment that is no session's.
import { MachineConfigError, loadMachineConfig, permissionModeOf } from "../config/machine.ts";
import { type ReviewerLaunch, SkepticError } from "../review/door.ts";
import { withoutSession } from "../providers/door.ts";
import { CONTEXT_LINK, DEFAULT_HOOK, ONE_SHOT_TURN_LINE, programFor } from "../sessions/door.ts";

/** What makes a hook or a `risa` command act as the session, or the job, it runs in. */
const PARENT_SESSION = [
  "RISA_SESSION",
  "RISA_SESSION_NAME",
  "RISA_SESSION_PID",
  "RISA_SESSION_ID",
  "RISA_JOB_ID",
  "RISA_CONTEXT_HOOK",
];

const machineHere = () => {
  try {
    return loadMachineConfig();
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    throw new SkepticError(`machine config: ${e.problems.join("; ")}`);
  }
};

/** This machine's launch of a reviewer; a machine config that doesn't load is a SkepticError. */
export function reviewerLaunch(): ReviewerLaunch {
  const machine = machineHere();
  // The child is no Risa session: its hooks and `risa` calls must not act as the one that runs it.
  // RISA_NO_SESSION: it runs in the parent's checkout, and without the marker callerSession
  // would take it for the session whose record names that dir.
  const env: NodeJS.ProcessEnv = { ...withoutSession(process.env), RISA_NO_SESSION: "1" };
  for (const name of PARENT_SESSION) delete env[name];
  return {
    ...programFor({ role: "skeptic", machine }),
    permissionMode: permissionModeOf(machine),
    hook: DEFAULT_HOOK,
    hookLink: CONTEXT_LINK,
    turnLine: ONE_SHOT_TURN_LINE,
    env,
  };
}
