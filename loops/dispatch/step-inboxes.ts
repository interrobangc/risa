// The inbox sessions that have ended, as a step of the tick (RISA-5727): each leaves its program's list.
import { removeEndedInboxes } from "../sessions/door.ts";
import type { Step } from "./step.ts";

/** It never counts as acting. */
export const endedInboxesStep: Step = {
  name: "ended inboxes",
  runs: (mode) => !mode.dryRun && !mode.hubDown,
  fails: "said",
  step({ p }, _earlier, say) {
    removeEndedInboxes(p.sessions, say);
    return false;
  },
};
