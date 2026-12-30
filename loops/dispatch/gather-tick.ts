// How a tick reads its facts (cut from tick.ts and tick-steps.ts, RISA-5075), and what it does when the hub that
// holds some of them is down: it reads them again without those, and only running work is tended.
import { onHub as asksOnHub } from "../attention/door.ts";
import { onHub as backlogOnHub } from "../../backlog/door.ts";
import { loadConfig } from "../config/config.ts";
import { downSince, hubConfigured } from "../store/hub-outage.ts";
import { nowOf } from "./cadence.ts";
import { gather } from "./facts.ts";
import type { BacklogHanded } from "./handed.ts";
import { hubOut } from "./loop.ts";
import { readState, updateState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import type { Say, StepFacts } from "./step.ts";
import { topicItemsNow } from "./topic-items.ts";

type Paths = StepFacts["p"];
const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a marked checkout's tick says, once per outage, when its hub is down. */
export const HUB_DOWN_LINE =
  "asks: the hub is down; running work is tended, nothing starts, plans or reopens";
/** The same, for a hub that answers on an older schema (HubOld). */
export const HUB_OLD_LINE =
  "asks: the hub's schema is older than this release (risa db migrate); running work is tended, nothing starts, plans or reopens";
/** The same, on a machine with no hub set: no outage passes by itself then. */
export const NO_HUB_LINE =
  "asks: no hub is set on this machine (hub.url in ~/.risa/machine.json); running work is tended, nothing starts, plans or reopens";
/** What a moved project's tick says, once per outage, when its backlog command found the hub down (fleet-backlog). */
export const BACKLOG_HUB_DOWN_LINE =
  "backlog: the hub is down; running work is tended, nothing starts, plans or reopens";

/**
 * The tick's line for a backlog child's exit 69 (gather's HubDown, `backlog` set):
 * the hub down, BACKLOG_HUB_DOWN_LINE; else (no hub configured here, an old schema) the
 * child's own words, so it names the machine config or the migration, not an outage.
 * said: the child's line
 */
export const backlogOutageLine = (said: string) =>
  /^backlog: the hub is down\b/.test(said)
    ? BACKLOG_HUB_DOWN_LINE
    : `backlog: ${said.replace(/^backlog: /, "")}; running work is tended, nothing starts, plans or reopens`;

/**
 * Whether the project ENV's config names has its backlog on the hub (storage/homes.ts
 * onHub, the switch in the store's clone, no fetch); an unreadable config or store: not.
 */
export function backlogOnHubOf(env: NodeJS.ProcessEnv) {
  try {
    return backlogOnHub(loadConfig({ env }).config, { fetch: false, env });
  } catch (e) {
    console.error(`tick-steps: reading whether the backlog is on the hub failed: ${wordsOf(e)}`);
    return false;
  }
}

/**
 * The heartbeat of a tick whose facts can't be read (RISA-4565): without it a dispatcher that ticks all
 * through an outage reads as stuck past the stale limit, and the watchdog or the tender stops it.
 * A gather that fails with the hub up writes none, so one that keeps failing is still restarted,
 * then asked about.
 */
export const outageBeat = (p: Paths, env: NodeJS.ProcessEnv) =>
  updateState(p.state, (s) => void (s.lastTickAt = nowOf(env)));

function outageLine(e: { name?: string; message: string; backlog?: unknown }, env: NodeJS.ProcessEnv) {
  if (e.backlog === true) return backlogOutageLine(e.message);
  if (e.name === "HubOld") return HUB_OLD_LINE;
  return hubConfigured(env) ? HUB_DOWN_LINE : NO_HUB_LINE;
}

type How = BacklogHanded & {
  dryRun: boolean;
  env: NodeJS.ProcessEnv;
  /** Whether this tick builds the fleet digest, so the one backlog read brings its items too (RISA-3734). */
  digest: (state: DispatchState, now: number) => boolean;
  backlogHub: (env: NodeJS.ProcessEnv) => boolean;
};
/** The facts, and whether they were read without the hub. */
export type TickFacts = { g: StepFacts["g"]; hubDown: boolean };

/**
 * The tick's facts; null when they can't be read, a line saying why. A marked checkout's asks, or a moved
 * project's backlog (fleet-backlog), live on the hub alone: with it down or old (the backlog command's exit
 * 69) they are gathered again without what lives there: no asks (an empty list), no rows, the standing memory
 * left as it is. That is said once per outage (`hubDown`, cleared by the next tick that gathers in full).
 */
export function gatherTick(
  p: Paths,
  { dryRun, env, digest, backlogHub, sendNotices, orderItems }: How,
  say: Say,
): TickFacts | null {
  const narrow = topicItemsNow(p.main, { sendNotices, orderItems });
  const failed = (e: unknown) => {
    say(`nothing: couldn't gather the facts (${wordsOf(e)})`);
    return null;
  };
  try {
    return { g: gather(p, env, { digest, narrow, sendNotices, orderItems }), hubDown: false };
  } catch (e) {
    const out = hubOut(e);
    const asksHub = out && asksOnHub(p.asks);
    const moved = out && backlogHub(env);
    if (!asksHub && !moved) {
      if (!dryRun && (out || downSince({ env, now: nowOf(env) }) !== null)) outageBeat(p, env);
      return failed(e);
    }
    if (dryRun || !readState(p.state).hubDown) say(outageLine(e as Error, env));
    if (!dryRun) {
      updateState(p.state, (s) => void (s.hubDown = true));
      // The heartbeat before a gather that may fail in the outage (RISA-4565).
      outageBeat(p, env);
    }
    try {
      return {
        g: gather(p, env, { asks: !asksHub, backlog: !moved, narrow, sendNotices, orderItems }),
        hubDown: true,
      };
    } catch (again) {
      return failed(again);
    }
  }
}
