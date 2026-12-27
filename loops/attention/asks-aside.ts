// A checkout whose project's asks are on the hub already, moved there from another one, while its own folder is
// still in files (RISA-5641): it reads and files where nobody looks. Its old ask files are never sent: they are
// history of this checkout alone, and as open questions they would come back to the user.
//
//   movedElsewhere(project, call)  whether PROJECT's asks have had their first move (asks.state)
//   setAside(dir, …)               the folder marked on the hub, its old ask files renamed into ASIDE beside them,
//                                  unsent and none deleted; the archive stays where it is, unread
//   markMoved(dir, …)              an unmarked folder that holds no ask, archive included, marked when its project
//                                  has moved: nothing is lost by it, so it needs nobody's word
//
// An ask filed while setAside holds the folder is this moment's, not history: it goes to the hub.
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { AskError } from "./ask-record.ts";
import { DRAIN_CALL_MS } from "./asks-queue.ts";
import {
  ASIDE,
  MOVE_WAIT_MS,
  askFileIds,
  asksProjectOf,
  highestNumber,
  limitedCall,
  onHub,
  readAskFile,
  sendOwn,
  takeAskLock,
  takeMoveLock,
  updateMarker,
} from "./asks-store.ts";
import { configIn } from "../config/config.ts";
import { HUB_VAR } from "../config/machine.ts";
import { hubEnv } from "../store/live-backend.ts";

type Env = Record<string, string | undefined>;
type Hub = (op: string, args?: any, opts?: any) => any;

/** Whether PROJECT's asks have moved to the hub, from whichever checkout. Throws as CALL does. */
export const movedElsewhere = (project: string, call: Hub): boolean =>
  Boolean(call("asks.state", { project })?.home);

/** DIR's ask ID as its file holds it; null for one gone or whose text is no JSON. */
export function askIn(dir: string, id: string): any {
  try {
    return readAskFile(dir, id)?.ask ?? null;
  } catch (e) {
    // A file that can't be parsed is history like the rest: set aside by its name.
    if (e instanceof SyntaxError) return null;
    throw e;
  }
}

/** Where ID's file goes in ASIDE: under its own name, else the next free one, never over another. */
function freeName(aside: string, id: string) {
  let to = join(aside, `${id}.json`);
  for (let k = 2; existsSync(to); k++) to = join(aside, `${id}.${k}.json`);
  return to;
}

/**
 * Set DIR's ask files aside and mark it, under its folder lock and each ask's: returns their ids and those of
 * them still open. A run cut short leaves the folder unmarked, its rest for the next run.
 */
export function setAside(
  dir: string,
  { project, env, hub, waitMs }: { project: string; env: Env; hub?: Hub; waitMs?: number },
): { ids: string[]; open: string[]; folder: string } {
  const folder = join(dir, ASIDE);
  const from = Date.now();
  const release = takeMoveLock(dir, { waitMs });
  const held: (() => void)[] = [];
  const ids: string[] = [];
  const open: string[] = [];
  try {
    // Another run marked it while this one waited for the folder.
    if (onHub(dir)) return { ids, open, folder };
    for (const id of askFileIds(dir)) {
      held.push(takeAskLock(dir, id, { waitMs: MOVE_WAIT_MS }));
      const ask = askIn(dir, id);
      if (Date.parse(ask?.askedAt ?? "") >= from) continue;
      mkdirSync(folder, { recursive: true });
      renameSync(join(dir, `${id}.json`), freeName(folder, id));
      ids.push(id);
      if (ask && !ask.doneAt && !ask.answeredAt) open.push(id);
    }
    const at = new Date().toISOString();
    // By the folder, so that those of a run cut short are named too.
    updateMarker(dir, () => ({ v: 1, project, at, renumbered: [], sent: [], aside: askFileIds(folder) }));
  } finally {
    for (const r of held) r();
    release();
  }
  for (const id of askFileIds(dir)) {
    const ask = askIn(dir, id);
    if (ask) sendOwn(dir, ask, { env, hub });
  }
  return { ids, open, folder };
}

/**
 * Mark DIR when it holds no ask and its project's asks are on the hub; whether it did. A hub that gives no answer
 * leaves it in files, as it was, and says so (SAY). Asks the hub nothing for a marked folder, one that holds
 * asks, one with no hub or one outside a configured checkout.
 */
export function markMoved(
  dir: string,
  {
    env = process.env,
    hub,
    say = (line: string) => console.error(line),
  }: { env?: Env; hub?: Hub; say?: (line: string) => void } = {},
): boolean {
  if (onHub(dir) || !hubEnv(env)[HUB_VAR] || !configIn(dirname(dirname(dir))) || highestNumber(dir) > 0)
    return false;
  const limited = limitedCall(env, hub);
  const call: Hub = (op, args) => limited(op, args, { timeoutMs: DRAIN_CALL_MS });
  const project = asksProjectOf(dir, env);
  try {
    if (!movedElsewhere(project, call)) return false;
    setAside(dir, { project, env, hub });
    return true;
  } catch (e) {
    const name = (e as Error | null)?.name;
    if (!(e instanceof AskError) && name !== "HubDown" && name !== "HubOld") throw e;
    say(
      `asks: can't tell whether ${project}'s asks are on the hub (${(e as Error).message}); this checkout's own files are used`,
    );
    return onHub(dir);
  }
}
