// What a standing role's prompt (sessions/standing-prompt.ts) is handed of the dispatcher and the fleet.
import { dispatcherHere } from "../dispatch/door.ts";
import { peersOf } from "../fleet/door.ts";
import type { StandingGiven } from "../sessions/door.ts";
import { sharingWith } from "./shared-asks.ts";
import { sharedOf } from "./shared-facts.ts";

/** What GET reads, or MISS with a line on stderr: a prompt does without it. */
function read<T>(what: string, get: () => T, miss: T): T {
  try {
    return get();
  } catch (e) {
    console.error(`prompt: ${what} can't be read: ${e instanceof Error ? e.message : String(e)}`);
    return miss;
  }
}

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
  peers: (main, env) => read("the peers", () => peersOf(main, env), []),
  sharing: (env) => read("the projects that share this chat", () => sharingWith(env), []),
  chat: (main, env) =>
    read(
      "whether it shares a backlog chat",
      () => {
        const shared = sharedOf(main, env);
        return shared.on ? shared.main : null;
      },
      null,
    ),
};
