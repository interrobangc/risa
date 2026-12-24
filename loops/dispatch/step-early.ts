// The steps before the tick reads its facts (RISA-5075): the hub outage check, the asks queued while the hub was
// down, and the hub's pause. The starts cut off part way are launch-left.ts's.
import { drainQueue, onHub as asksOnHub, queueEntries } from "../attention/door.ts";
import { loadConfig, storeNameOf } from "../config/config.ts";
import type { check as outageCheck } from "../store/hub-outage.ts";
import { thisMachine } from "../store/live-backend.ts";
import { nowOf } from "./cadence.ts";
import { syncPause } from "./pause-here.ts";
import type { EarlyFacts, Step } from "./step.ts";

/** A call to the hub, as a test hands one in. */
export type HubCall = (op: string, args?: any) => any;

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The hub outage check (store/hub-outage.ts check, RISA-1460), in every checkout: a raise or a clear is one
 * line, as the watchdog says it; an error is one line. Nothing else reads its result.
 */
export const outageCheckStep: Step<{ check: typeof outageCheck }, void, EarlyFacts> = {
  name: "hub",
  runs: ({ dryRun }) => !dryRun,
  fails: "said",
  step({ env }, { check }, say) {
    try {
      const o = check({ env, now: nowOf(env) });
      if (o.raised)
        say(
          `hub: down since ${o.state?.since}, ${o.state?.failures} checks failed: starts and landings wait`,
        );
      if (o.cleared) say("hub: back");
    } catch (e) {
      say(`hub: couldn't check (${wordsOf(e)})`);
    }
  },
};

/**
 * Files a marked checkout's queued asks (attention's drainQueue, through HUB or the store's own), before the
 * facts, so this tick's pick sees them (RISA-1826): one line naming each q<n> and its a<n>, one per refusal.
 * Nothing queued: no hub call. A down or old hub: no line, the gather says it. A dry run files nothing and
 * says what it would.
 */
export const queueStep: Step<{ hub: HubCall | null }, void, EarlyFacts> = {
  name: "asks",
  runs: () => true,
  fails: "throws",
  step({ p, env, mode }, { hub }, say) {
    if (!asksOnHub(p.asks)) return;
    try {
      if (mode.dryRun) {
        const waiting = queueEntries(p.asks).filter((q) => !q.hubId && q.refused == null);
        if (waiting.length)
          say(`asks: would file ${waiting.length} queued (${waiting.map((q) => q.id).join(", ")})`);
        return;
      }
      // A test's fixed clock pins every entry; otherwise the drain reads the clock per entry (RISA-1867).
      const r = drainQueue(p.asks, {
        env,
        hub: hub ?? undefined,
        ...(env.RISA_CLOCK_FILE ? { now: nowOf(env) } : {}),
      });
      if (r.filed.length)
        say(
          `asks: filed ${r.filed.length} queued (${r.filed.map((f) => `${f.from} as ${f.to}`).join(", ")})`,
        );
      for (const x of r.refused) say(`asks: ${x.id} refused by the hub (${x.message})`);
    } catch (e) {
      say(`asks: couldn't file the queued asks (${wordsOf(e)})`);
    }
  },
};

/** The project's name on the hub, or null: none, or its config doesn't load (its pause stays as it is). */
function pauseProject(env: NodeJS.ProcessEnv) {
  try {
    return storeNameOf(loadConfig({ env }).config) ?? null;
  } catch (e) {
    console.error(`tick: the project config didn't load: ${wordsOf(e)}`);
    return null;
  }
}

/** The hub's pause into the state, before the facts are read, those of a hub that is down too (scheduling's syncPause). */
export const pauseSyncStep: Step<{ hub: HubCall | null }, void, EarlyFacts> = {
  name: "pause",
  runs: ({ dryRun }) => !dryRun,
  fails: "throws",
  step({ p, env }, { hub }, say) {
    syncPause({
      state: p.state,
      project: pauseProject(env),
      machine: thisMachine(env),
      env,
      opts: hub ? { hub } : {},
    }).forEach(say);
  },
};
