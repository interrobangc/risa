// The lander's runner (fix-lander, PRD _The steps_ and the tick of _The switch_): it reads the
// facts, asks loops/build/lander-plan.ts `nextSteps` what to do, runs each step's handler and writes
// the record after every step (build/lander-store.ts), so a kill leaves every finished step
// written. It decides nothing itself: the handlers do what a step says and report.
//
//   gatherFacts(wave, deps)        the facts nextSteps reads, from the machine and git
//   stepWave(topic, deps)          one step of the topic's wave, under its lock (no wait)
//   doJob(topic, kind, deps)       a job step's parts, each under the lock (a minute's wait)
//   tickAll(deps)                  stepWave for each marker on the machine, and the session mark
//                                  (PRD _The switch_); no marker and no mark: nothing at all
//
// Two facts only the commands can gather are handed in, by the lander's front
// (loops/commands/lander-front.ts), and have no default here: `watch` (the watch's action per slice)
// and `dispatcher` ({ running, why }: a live, ticking dispatcher here). `main` throws without them.
//
// The seams: loops/build/lander-{state,wake,review,land,start}.ts each export `steps` (handlers run
// in the tick, by step kind), `jobSteps` (kinds run as a job: a list of `{ name, run }` parts)
// and `commands` (`node lander.ts <name> …`). A step with no handler is left as it is, with one
// step line saying so (`unrecognised`).
//
// By subject: lander-deps.ts (the effects and their defaults), lander-facts.ts (gatherFacts),
// lander-handlers.ts, lander-step.ts (stepWave, doJob), lander-tick.ts (tickAll); this module keeps the
// seams and the command, and passes their names on.
//
// Effects are injected (DEPS): `run(args, { cwd })` runs this release's own bin/risa (beside the folder
// this module is in), never `risa` from the path; `job` starts, lists and stops jobs; `agent`
// starts a side session; `hub` is the store's hub options; `now()`; `env`; `log(line)`.
//
//   node lander.ts step <topic>
//   node lander.ts do <topic> <kind>          exit 75 when a part can't get the lock
//   node lander.ts tick [--drain <state>] [--dry-run]
//   node lander.ts <seam command> …
import { HubDown } from "../store/hub-db.ts";
import { JOB_KINDS } from "./lander-plan.ts";
import { defaultDeps, RowUnread } from "./lander-deps.ts";
import type { Deps } from "./lander-deps.ts";
import { doJob, stepWave } from "./lander-step.ts";
import { tickAll, tickLine } from "./lander-tick.ts";
import { LockBusy, OtherMachine } from "./lander-store.ts";
import * as landSeam from "./lander-land.ts";
import * as reviewSeam from "./lander-review.ts";
import * as startSeam from "./lander-start.ts";
import * as stateSeam from "./lander-state.ts";
import * as wakeSeam from "./lander-wake.ts";

/** The seams, in a fixed order. */
export const SEAMS = [stateSeam, wakeSeam, reviewSeam, landSeam, startSeam];

// ---- the command ---------------------------------------------------------------------------

const USAGE =
  "usage: lander.ts step <topic> | do <topic> <kind> | tick [--drain <state>] [--dry-run] | <seam command> …";

/**
 * The CLI: returns the exit. OVER must hand in `watch` and `dispatcher` (the front's two facts):
 * without either it throws, before anything runs.
 */
export async function main(argv: string[], over: Partial<Deps> = {}) {
  for (const fact of ["watch", "dispatcher"] as const)
    if (typeof over[fact] !== "function")
      throw new Error(`lander: main was handed no ${fact}: loops/commands/lander-front.ts hands it in`);
  const [cmd, ...rest] = argv;
  const deps = defaultDeps(over);
  try {
    if (cmd === "step" && rest[0]) {
      for (const line of await stepWave(rest[0], deps)) deps.log(line);
      return 0;
    }
    if (cmd === "do" && rest[0] && rest[1]) return await doJob(rest[0], rest[1], deps);
    if (cmd === "tick") {
      const i = rest.indexOf("--drain");
      deps.drain = i >= 0 ? (rest[i + 1] ?? null) : null;
      deps.dryRun = rest.includes("--dry-run");
      return await tickAll(deps);
    }
    const command = cmd ? Object.assign({}, ...deps.seams.map((s) => s.commands ?? {}))[cmd] : null;
    if (command) return (await command(rest, deps)) ?? 0;
  } catch (e) {
    if (e instanceof HubDown || e instanceof LockBusy || e instanceof RowUnread) {
      deps.log(tickLine(rest[0] ?? "?", e));
      return 0;
    }
    if (e instanceof OtherMachine) {
      deps.log(e.message);
      return 1;
    }
    throw e;
  }
  process.stderr.write(`${USAGE}\n`);
  return 2;
}

export { JOB_KINDS };
export { FRONT, RISA_BIN, RowUnread, configOf, defaultDeps, jobFact, namedJobIds } from "./lander-deps.ts";
export type { Deps, RunOut } from "./lander-deps.ts";
export { gatherFacts } from "./lander-facts.ts";
export { HANDLERS } from "./lander-handlers.ts";
export { PART_LOCK_MS, doJob, stepWave } from "./lander-step.ts";
export { tickAll } from "./lander-tick.ts";
