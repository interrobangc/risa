// A checkout whose project's asks are on the hub already, moved there from another one, while its own folder is
// still in files (RISA-5641): it reads and files where nobody looks. Its old asks are this checkout's history, so
// they are never sent: as open ones they would come back to the user.
//
//   markAside(dir, …)   the folder marked on the hub, its ask files named in the marker as `aside`
//   finishAside(dir)    each ask file the marker names renamed into ASIDE beside them, none deleted
//   markMoved(dir, …)   an unmarked folder that holds no ask marked when its project's are on the hub: nothing is
//                       lost by it, so it needs nobody's word
//   unseenFrom(dir)     the project, when one that does hold asks is behind so: what files there is refused
//
// The marker comes first and says in one write both that the folder is on the hub and which files are old, so a run
// cut short anywhere leaves nothing to guess: the next one finishes the renames. An ask filed as the folder goes
// over is sent by its own create, which waits for the folder lock once its file is linked (asks-store.ts).
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { configIn } from "../config/config.ts";
import { HUB_VAR } from "../config/machine.ts";
import { hubEnv, thisMachine } from "../store/live-backend.ts";
import { AskError } from "./ask-record.ts";
import { DRAIN_CALL_MS } from "./asks-queue.ts";
import {
  ASIDE,
  MOVE_WAIT_MS,
  asksProjectOf,
  highestNumber,
  limitedCall,
  onHub,
  readMarker,
  takeMoveLock,
  updateMarker,
  withAskLock,
} from "./asks-store.ts";

type Env = Record<string, string | undefined>;
type Hub = (op: string, args?: any, opts?: any) => any;
/** How many old ask files a checkout set aside, and the folder they are in. */
export type Aside = { count: number; folder: string };

/**
 * Mark DIR on the hub, its ask files IDS named as old, with its folder lock held. The hub first counts past every
 * number used here, so that none it gives out later is one refused here as an old ask's. A marker that is there
 * already, written by a run that took this one for dead, stands.
 */
export function markAside(
  dir: string,
  ids: string[],
  { call, project, machine }: { call: Hub; project: string; machine: string },
) {
  call("asks.import", { project, machine, home: true, asks: [], highest: highestNumber(dir) });
  const at = new Date().toISOString();
  updateMarker(dir, (m) => (m.at ? m : { v: 1, project, at, renumbered: [], sent: [], aside: ids }));
}

/** Rename into ASIDE what DIR's marker names as old and is still in the folder. Null for a folder whose own asks were sent. */
export function finishAside(dir: string): Aside | null {
  const ids: string[] | undefined = readMarker(dir)?.aside;
  if (!ids) return null;
  const folder = join(dir, ASIDE);
  if (ids.length) mkdirSync(folder, { recursive: true });
  for (const id of ids)
    // Its lock: a change begun before the folder was marked writes its file first.
    withAskLock(
      dir,
      id,
      () => {
        const from = join(dir, `${id}.json`);
        const to = join(folder, `${id}.json`);
        if (!existsSync(from)) return;
        if (existsSync(to)) throw new AskError(`${to} is there already: move one of the two ${id}.json away`);
        renameSync(from, to);
      },
      { waitMs: MOVE_WAIT_MS },
    );
  return { count: ids.length, folder };
}

/** Whether E is a hub out of reach or behind, or a folder another process holds: the next command tries again. */
const passes = (e: unknown) =>
  e instanceof AskError || ["HubDown", "HubOld"].includes((e as Error | null)?.name ?? "");

/** Whether DIR, in files, is a configured checkout's with a hub to ask, where its project's asks may be. */
const mayBeBehind = (dir: string, env: Env) =>
  !onHub(dir) && Boolean(hubEnv(env)[HUB_VAR]) && Boolean(configIn(dirname(dirname(dir))));

/** What the hub says, within a tick's limit, of where PROJECT's asks are. */
function asksHome(env: Env, hub: Hub | undefined, project: string) {
  const limited = limitedCall(env, hub);
  const call: Hub = (op, args) => limited(op, args, { timeoutMs: DRAIN_CALL_MS });
  return { call, home: Boolean(call("asks.state", { project })?.home) };
}

const sayUnknown = (say: (line: string) => void, project: string, e: unknown) =>
  say(
    `asks: can't tell whether ${project}'s asks are on the hub (${(e as Error).message}); this checkout's own files are used`,
  );

/**
 * The project whose asks are on the hub while DIR, which holds old ones of its own, is still in files: one filed
 * here reaches nobody (RISA-6350). Null where it is seen, and, SAY told, where the hub gives no answer.
 */
export function unseenFrom(
  dir: string,
  {
    env = process.env,
    hub,
    say = (line: string) => console.error(line),
  }: { env?: Env; hub?: Hub; say?: (line: string) => void } = {},
): string | null {
  if (!mayBeBehind(dir, env) || highestNumber(dir) === 0) return null;
  const project = asksProjectOf(dir, env);
  try {
    return asksHome(env, hub, project).home ? project : null;
  } catch (e) {
    if (!passes(e)) throw e;
    sayUnknown(say, project, e);
    return null;
  }
}

/**
 * Mark DIR when it holds no ask, archive included, and its project's asks are on the hub; whether it did. A hub
 * that gives no answer leaves it in files, as it was, and SAY is told. Asks the hub nothing for a marked folder,
 * one that holds asks, one with no hub or one outside a configured checkout.
 */
export function markMoved(
  dir: string,
  {
    env = process.env,
    hub,
    say = (line: string) => console.error(line),
  }: { env?: Env; hub?: Hub; say?: (line: string) => void } = {},
): boolean {
  if (!mayBeBehind(dir, env) || highestNumber(dir) > 0) return false;
  const project = asksProjectOf(dir, env);
  try {
    const { call, home } = asksHome(env, hub, project);
    if (!home) return false;
    const release = takeMoveLock(dir);
    try {
      // One filed here meanwhile stays in files, for `asks --move`.
      if (onHub(dir) || highestNumber(dir) > 0) return onHub(dir);
      markAside(dir, [], { call, project, machine: thisMachine(env) });
      return true;
    } finally {
      release();
    }
  } catch (e) {
    if (!passes(e)) throw e;
    sayUnknown(say, project, e);
    return false;
  }
}
