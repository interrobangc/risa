// coordinator-live: whether a coordinator, the main backlog session or a tender is live (agent-roles).
// Each has a record under its own name, of the kind of that name.
//
// Over sessions already read (whoIsLive for the three, or one of them), or of a records folder, that one
// record read (coordinatorLiveIn, backlogLiveIn, tenderLiveIn: one process lookup each). Each role may sit on another
// machine than this one (lead-handover), whose records aren't here: roleUp and rolesElsewhere ask the hub's seats too.
// Who shares one local mailbox with another (a wait, the reports held for the tender) goes by the records alone.
import { createRequire } from "node:module";
import { configIn, loadConfig } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { steadyState } from "./liveness.ts";
import type { liveState } from "./liveness.ts";
import { sessionFacts } from "./session-facts.ts";

/** The coordinator's record name and kind. */
export const COORDINATOR = "coordinator";
/** The main backlog session's record name and kind: the asks' go-between. */
const GO_BETWEEN = "backlog";
const TENDER = "tender";

type Seen = { name: string; kind?: string; live: boolean };
const isUp = (sessions: Seen[], name: string): boolean =>
  sessions.some((s) => s.name === name && s.kind === name && s.live);

/** The record names whoIsLive judges by. */
export const HOLDERS = [GO_BETWEEN, TENDER, COORDINATOR];
/** The three who take an ask before the user, as attention is handed them. Pure. */
export const whoIsLive = (sessions: Seen[]) => ({
  goBetween: isUp(sessions, GO_BETWEEN),
  tender: isUp(sessions, TENDER),
  coordinator: isUp(sessions, COORDINATOR),
});

const liveIn =
  (name: string, state?: typeof liveState) =>
  (dir: string, now: number = Date.now()): boolean => {
    try {
      return isUp(sessionFacts(dir, { names: [name], now, state }).seats, name);
    } catch (e) {
      console.error(`coordinator-live: the ${name}'s record wasn't read: ${(e as Error).message}`);
      return false;
    }
  };

/**
 * Whether a coordinator is live in the records folder DIR; unreadable: none. The mailbox's one-reader
 * test (`messages --wait`).
 */
export const coordinatorLiveIn = liveIn(COORDINATOR);
/** Whether the main backlog session is live in the records folder DIR; unreadable: none. */
export const backlogLiveIn = liveIn(GO_BETWEEN);
/** Whether a tender is live in the records folder DIR; unreadable: none. */
export const tenderLiveIn = liveIn(TENDER);

type Env = Record<string, string | undefined>;
type HubCall = (op: string, args?: any) => any;
const require = createRequire(import.meta.url);
/** The seats load only where they are asked: every command loads this module. */
const fleet = (): typeof import("../fleet/door.ts") => require("../fleet/door.ts");

/** The roles whose seat, of SEATS (the hub's list), another machine than the one of ENV sits in and beats for. Pure. */
export const sittingElsewhere = (
  seats: readonly { role: string; machine: string | null; lapsed: boolean }[],
  env: Env = process.env,
): ReadonlySet<string> => {
  const me = machineName(env);
  return new Set(seats.filter((s) => s.machine && s.machine !== me && !s.lapsed).map((s) => s.role));
};

/** How long what the hub said of a project's seats is believed: a watch or a tender asks on each of its passes. */
const SEATS_KEPT_MS = 30_000;
/** What the hub last said, by main checkout and machine. */
const kept = new Map<string, { at: number; roles: ReadonlySet<string> }>();

/**
 * sittingElsewhere for the project of the main checkout MAIN, asked of the hub at most each SEATS_KEPT_MS (each time by
 * a HUB given); none where there are no seats, or they can't be read. Never throws.
 */
export function rolesElsewhere(
  main: string,
  { env = process.env, hub }: { env?: Env; hub?: HubCall } = {},
): ReadonlySet<string> {
  if (hub) return askedElsewhere(main, env, hub);
  const key = `${machineName(env)}\0${main}`;
  const last = kept.get(key);
  if (last && performance.now() - last.at < SEATS_KEPT_MS) return last.roles;
  const roles = askedElsewhere(main, env);
  kept.set(key, { at: performance.now(), roles });
  return roles;
}

function askedElsewhere(main: string, env: Env, hub?: HubCall): ReadonlySet<string> {
  try {
    const path = configIn(main);
    if (!path) return new Set();
    const { config } = loadConfig({ path, env, peer: true });
    const { seatsNow, seatsUsed, targetOf } = fleet();
    const project = targetOf(config, env)?.project;
    if (!project || (!hub && !seatsUsed(config, env))) return new Set();
    const r = seatsNow(project, { env, ...(hub ? { hub } : {}) });
    return "unknown" in r ? new Set() : sittingElsewhere(r.seats, env);
  } catch (e) {
    console.error(`coordinator-live: who sits on other machines isn't known: ${(e as Error).message}`);
    return new Set();
  }
}

/**
 * Whether ROLE (a record name of HOLDERS) works in the project of the main checkout MAIN, on any machine: live in the
 * records folder DIR, else its seat beats on another machine.
 */
export const roleUp = (
  role: string,
  main: string,
  { dir, now, ...asking }: { dir: string; now?: number; env?: Env; hub?: HubCall },
): boolean => liveIn(role)(dir, now) || rolesElsewhere(main, asking).has(role);

/** coordinatorLiveIn as STATE judges it, for one who asks on and on; undefined: as liveState does. */
export const coordinatorLiveBy = (state?: typeof liveState) => liveIn(COORDINATOR, state);

/**
 * coordinatorLiveIn and tenderLiveIn for one `messages --wait`, which asks on each pass, and the `state` they
 * judge by, for its pickups: a running session's program is asked once in a while only (liveness.ts steadyState,
 * RISA-5646).
 */
export const holdersWatch = () => {
  const state = steadyState();
  return { state, coordinator: coordinatorLiveBy(state), tender: liveIn(TENDER, state) };
};
export type HoldersWatch = ReturnType<typeof holdersWatch>;
