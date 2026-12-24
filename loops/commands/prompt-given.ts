// What a standing role's prompt (sessions/standing-prompt.ts) is handed of the dispatcher and the fleet.
import { dispatcherHere } from "../dispatch/door.ts";
import { peersOf } from "../fleet/door.ts";
import type { StandingGiven } from "../sessions/door.ts";

export const standingGiven: StandingGiven = {
  dispatcherPid: (main) => {
    // Its own check: a zombie counts as running, another user's process doesn't.
    const alive = (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch {
        // fallback: a dead dispatcher's lock, so none runs.
        return false;
      }
    };
    const here = dispatcherHere(main, { alive });
    return here.alive ? String(here.pid) : null;
  },
  peers: (main, env) => {
    try {
      return peersOf(main, env);
    } catch (e) {
      console.error(`prompt: the peers can't be read: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  },
};
