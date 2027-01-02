// The release cycle as a step of the tick (RISA-1559, RISA-5075): a managed tender or coordinator on an older release
// whose prompt changed is ended and reopened on the release this project launches on (sessions' release-cycle.ts).
import { dirname } from "node:path";
import { cycleLandings, cycleTarget } from "./cycle-facts.ts";
import type { Drain } from "../scheduling/door.ts";
import { cycleSessions, cycledEntry } from "../sessions/door.ts";
import { isSessionSeat } from "../fleet/door.ts";
import { keptKinds, sessionsKept } from "../shared/dispatch-names.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { launchBin } from "./launch-bin.ts";
import { run } from "./run.ts";
import { readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { SeatsNow } from "./step-seats.ts";
import type { Step } from "./step.ts";

/** Not while the work switch is off, as the keep-alive opens nothing then. Returns whether it cycled one. */
export const cycleStep: Step<{ drain: Drain; shared: boolean; seats: SeatsNow }> = {
  name: "release-cycle",
  runs: ({ dryRun, paused, hubDown }) => !dryRun && !paused && !hubDown,
  fails: "said",
  step(facts, { drain, shared, seats }, say) {
    const { p, g, env } = facts;
    const { now, work } = g.facts;
    if (work?.on === false || drain.state !== "normal" || !sessionsKept(env)) return false;
    const { update } = stepDoor(facts);
    const cycled = cycleSessions({
      main: p.main,
      // An unpinned repo's: the release the link runs, not this dispatcher's own folder.
      root: cycleTarget({ main: p.main, fallback: dirname(launchBin({ main: p.main, env })), env }),
      work,
      // The keep-alive's start grace for a reopened kind; put back when its reopen fails.
      opening: (kind) => {
        const before = readState(p.state).keepAlive?.[kind];
        update((s) => {
          s.keepAlive = cycledEntry(s.keepAlive, kind, now);
        });
        return () =>
          update((s) => {
            s.keepAlive = { ...s.keepAlive };
            if (before) s.keepAlive[kind] = before;
            else delete s.keepAlive[kind];
          });
      },
      sessions: p.sessions,
      ...cycleLandings({ main: p.main, env, landingDir: p.landing }),
      env,
      // Each goes by its own seat: one another machine has is cycled there.
      kinds: keptKinds(env, { hub: hubConfigured(env), shared }).filter(
        (kind) => !isSessionSeat(kind) || seats.of[kind].why === null,
      ),
      out: say,
      run,
    });
    return cycled.some((a) => a.action === "cycle");
  },
};
