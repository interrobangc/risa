// This machine's dispatcher as scheduling's pause takes it (RISA-5075): the pause's part of its state, its lock
// and its log. The one place that hands them over; scheduling decides, and never knows the files.
import { pauseCommand as command, syncPause as sync } from "../scheduling/door.ts";
import type { PauseHere, PausedDispatcher } from "../scheduling/door.ts";
import { HUB_RESUMED, lastResume } from "./resume-line.ts";
import { lockHolder, pathsOf, readState, setPauseHere } from "./state.ts";
import { logEntry } from "./log.ts";

/** The pause in the state file STATE. */
const copyIn = (state: string): PauseHere => ({
  read: () => readState(state),
  update: (fn) => void setPauseHere(state, fn),
  resumedLine: HUB_RESUMED,
});

/** The dispatcher of the checkout at MAIN. */
function dispatcherAt(main: string, env: NodeJS.ProcessEnv): PausedDispatcher {
  const p = pathsOf(main, env);
  return {
    ...copyIn(p.state),
    holder: () => lockHolder(p.lock),
    log: (lines, now) => logEntry(p, lines, now),
    lastResume: () => lastResume(p.log),
  };
}

/** Scheduling's `syncPause` on the state file STATE: the lines to log. */
export const syncPause = ({ state, ...o }: Omit<Parameters<typeof sync>[0], "here"> & { state: string }) =>
  sync({ ...o, here: copyIn(state) });

/** Scheduling's `pauseCommand` on the dispatchers of this machine: its exit code and lines. */
export const pauseCommand = (o: Omit<Parameters<typeof command>[0], "at">) =>
  command({ ...o, at: (main) => dispatcherAt(main, o.env ?? process.env) });
