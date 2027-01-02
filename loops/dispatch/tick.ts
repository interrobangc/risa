// One tick of the dispatcher (PAGE.md; moved from loops/dispatch.mjs): the steps before the facts, the facts
// (gather-tick.ts), then the steps on them, in tick-list.ts's order; and what it hands back to the loop.
import { keepFleetMode } from "../providers/door.ts";
import "../config/config-or-exit.ts";
import { listReleases } from "../landing/door.ts";
import type { Release } from "../landing/door.ts";
import { check as outageCheck } from "../store/hub-outage.ts";
import { heldHub } from "../store/hub-worker.ts";
import { withHeldHub } from "../store/tick-hub.ts";
import { SEAT_LAUNCH_VAR } from "../store/seat-launch.ts";
import { withTickMemo } from "./facts.ts";
import { backlogOnHubOf, gatherTick, outageBeat } from "./gather-tick.ts";
import type { TickFacts } from "./gather-tick.ts";
import type { Handed } from "./handed.ts";
import { OWN_ROOT } from "./launch-bin.ts";
import { hubOut, undeliveredIds } from "./loop.ts";
import { fleetModule, homeModule } from "./project-load.ts";
import { setOnRun } from "./run.ts";
import type { DispatchState, pathsOf } from "./state.ts";
import type { HubCall } from "./step-early.ts";
import { takeList } from "./step-list.ts";
import { hubPinMarks } from "./step-pin.ts";
import type { EarlyFacts, Say, StepFacts } from "./step.ts";
import type { Tell } from "./tell.ts";
import { EARLY, LIST, choiceOf, need } from "./tick-list.ts";
import type { Given, Results } from "./tick-list.ts";
import type { Watcher } from "./watcher.ts";

type Paths = ReturnType<typeof pathsOf>;

/**
 * One tick: the answers to its asks, the pick, the action, tidy. Returns the
 * lines it printed, the pick and `mail`: the undelivered message ids it saw in its own
 * mailbox (null: unreadable), which the loop's sleep wakes past. With dryRun it only
 * picks and prints. Its gather, resume and finish read the trunk's landing facts once
 * (withTickMemo, RISA-3585). A hub error thrown out of it writes the heartbeat first: the loop
 * rides it out (loop.ts hubOutage), so the dispatcher isn't stuck (RISA-4565).
 * Its hub calls share one connection (tick-hub.ts), closed as it ends.
 * Its commands' heartbeats (step-memory.ts) end with it.
 */
export const tick = (...args: Parameters<typeof tickOnce>) =>
  withHeldHub(heldHub, () =>
    withTickMemo(() => {
      try {
        return tickOnce(...args);
      } catch (e) {
        const [p, { dryRun = false, env = process.env }] = args;
        if (!dryRun && hubOut(e)) outageBeat(p, env);
        throw e;
      } finally {
        setOnRun(null);
      }
    }),
  );

/** What a tick hands back: `summary` is a full tick's (`dispatch --json`). */
type Ticked = {
  lines: string[];
  action: string;
  acted: boolean;
  mail: ReturnType<typeof undeliveredIds>;
  laneCare: boolean;
  summary?: Results["summary"];
};
type Keep = (name: keyof Results, result: unknown) => void;
type On = Pick<StepFacts, "p" | "env" | "every" | "handed" | "tell"> & { dryRun: boolean };

/** ACT run as LAUNCH's (null: nobody's), in each of ENVS: what it calls and starts is the hub's to refuse once that was replaced. */
function actingAs<T>(launch: string | null, envs: NodeJS.ProcessEnv[], act: () => T): T {
  if (launch === null) return act();
  const was = envs.map((env) => env[SEAT_LAUNCH_VAR]);
  for (const env of envs) env[SEAT_LAUNCH_VAR] = launch;
  try {
    return act();
  } finally {
    // Last first, as two of them may be one.
    for (let i = envs.length - 1; i >= 0; i--)
      if (was[i] === undefined) delete envs[i]![SEAT_LAUNCH_VAR];
      else envs[i]![SEAT_LAUNCH_VAR] = was[i];
  }
}

/** Takes the list on the facts READ, each step's mode as the steps before it left it. */
function onFacts(
  { dryRun, ...on }: On,
  { g, hubDown }: TickFacts,
  { given, results, keep, say }: { given: Given; results: Partial<Results>; keep: Keep; say: Say },
) {
  const facts = (): StepFacts => {
    const limited = results.limits?.limited === true;
    const notLead = results.lead?.notLead ?? null;
    const workOff = results.lead?.workOff ?? null;
    return { ...on, g, mode: { dryRun, paused: g.facts.paused, limited, notLead, workOff, hubDown } };
  };
  const taken = (acted: Set<string>) => ({ given, p: on.p, g, env: on.env, results, acted });
  const once = <T>(act: () => T): T => actingAs(results.lead?.launch ?? null, [on.env, process.env], act);
  return takeList(LIST, { facts, taken, keep, say, once });
}

function tickOnce(
  p: Paths,
  {
    handed,
    dryRun = false,
    env = process.env,
    say = (l) => console.log(l),
    every = 60,
    home = homeModule,
    fleet = fleetModule,
    watcher = null,
    releases = listReleases,
    pinMarks = hubPinMarks,
    hub = null,
    outage = outageCheck,
    backlogHub = backlogOnHubOf,
    toolRoot = OWN_ROOT,
    // The coordinator's mailbox (RISA-2257): a send to this project's own unless given.
    tell = null,
  }: {
    /** What the program that started it hands it. */
    handed: Handed;
    dryRun?: boolean;
    env?: NodeJS.ProcessEnv;
    say?: Say;
    every?: number;
    home?: typeof homeModule;
    fleet?: typeof fleetModule;
    watcher?: Watcher | null;
    releases?: (opts: { env: NodeJS.ProcessEnv }) => Release[];
    pinMarks?: typeof hubPinMarks;
    hub?: HubCall | null;
    outage?: typeof outageCheck | null;
    backlogHub?: typeof backlogOnHubOf;
    toolRoot?: string;
    tell?: Tell | null;
  },
): Ticked {
  const lines: string[] = [];
  const out = (l: string) => void lines.push(l);
  // Listed first, so every return hands them back (the wake, runLoop's `woken`).
  const mail = undeliveredIds(p.main, env);
  /** The tick ended early: its lines said, nothing acted. */
  const ended = () => {
    lines.forEach((l) => say(l));
    return { lines, action: "none", acted: false, mail, laneCare: false };
  };
  const releasesGiven = releases !== listReleases;
  const given: Given = { home, fleet, watcher, releases, releasesGiven, pinMarks, hub, outage, toolRoot };
  const results: Partial<Results> = {};
  const keep: Keep = (name, result) => void Object.assign(results, { [name]: result });

  // A dry run reads no hub: it goes by no fleet account mode, as it goes by no pause of the hub's.
  if (dryRun) keepFleetMode(env, null);
  const early: EarlyFacts = { p, env, mode: { dryRun } };
  if (takeList(EARLY, { facts: () => early, taken: () => ({ given }), keep, say: out }).ended) return ended();
  // The digest's items come with the one backlog read when its step will build: due, and this
  // machine the lead at the last tick (RISA-3734). A guess this tick proves wrong costs one read.
  const digest = (state: DispatchState, at: number) =>
    Boolean(fleet && home && state.lead?.holds !== false && fleet.digestBuilds?.(state.fleet, at));
  const read = gatherTick(
    p,
    { dryRun, env, digest, backlogHub, sendNotices: handed.sendNotices, orderItems: handed.orderItems },
    out,
  );
  if (read === null) return ended();
  const did = onFacts({ p, env, every, handed, tell, dryRun }, read, { given, results, keep, say: out });
  if (did.ended) return ended();

  lines.forEach((l) => say(l));
  const { action } = choiceOf({ results });
  const { laneCare } = need({ results }, "next");
  const { summary } = results;
  return {
    lines,
    action: results.tidied ? "tidy" : action,
    acted: !dryRun && (action !== "none" || did.acted.size > 0),
    mail,
    laneCare: laneCare && !(dryRun && read.hubDown),
    ...(summary ? { summary } : {}),
  };
}
