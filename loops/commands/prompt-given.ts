// What a standing role's prompt (sessions/standing-prompt.ts) is handed of the dispatcher and the fleet.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { peersOf } from "../fleet/door.ts";
import type { StandingGiven } from "../sessions/door.ts";

export const standingGiven: StandingGiven = {
  dispatcherPid: (main) => {
    try {
      const pid = readFileSync(join(main, ".loops", ".dispatch.lock"), "utf8").trim();
      if (!/^\d+$/.test(pid)) return null;
      process.kill(Number(pid), 0);
      return pid;
    } catch {
      // fallback: no lock, or one a dead dispatcher left, so none runs.
      return null;
    }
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
