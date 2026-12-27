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
// An ask filed once either has begun is this moment's, not history: it goes to the hub.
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
import { configIn, toolCmd } from "../config/config.ts";
import { HUB_VAR } from "../config/machine.ts";
import { hubEnv } from "../store/live-backend.ts";

type Env = Record<string, string | undefined>;
type Hub = (op: string, args?: any, opts?: any) => any;

/** Whether PROJECT's asks have moved to the hub, from whichever checkout. Throws as CALL does. */
export const movedElsewhere = (project: string, call: Hub): boolean =>
  Boolean(call("asks.state", { project })?.home);

/** DIR's ask ID as its file holds it: null for one gone; `unread` with the cause for one whose text is no JSON. */
export function askIn(dir: string, id: string): { ask: any } | { unread: string } | null {
  try {
    const f = readAskFile(dir, id);
    return f && { ask: f.ask };
  } catch (e) {
    if (e instanceof SyntaxError) return { unread: e.message };
    throw e;
  }
}

/** What was set aside: every id in FOLDER, those of them still open, and those that can't be read, each with why. */
export type Aside = { ids: string[]; open: string[]; unread: { id: string; why: string }[]; folder: string };

function asideIn(folder: string): Aside {
  const ids = askFileIds(folder);
  const open: string[] = [];
  const unread: Aside["unread"] = [];
  for (const id of ids) {
    const read = askIn(folder, id);
    if (!read) continue;
    if ("unread" in read) unread.push({ id, why: read.unread });
    else if (!read.ask?.doneAt && !read.ask?.answeredAt) open.push(id);
  }
  return { ids, open, unread, folder };
}

/**
 * Set DIR's ask files OLD aside and mark it, under its folder lock and each ask's. OLD: the ids the folder held
 * when the caller began, before it asked the hub or waited for the lock, so that one filed since is never among
 * them: it goes to the hub once the folder is marked. A run cut short leaves the folder unmarked; the next one
 * takes the rest, and names what the first set aside too.
 */
export function setAside(
  dir: string,
  old: string[],
  { project, env, hub, waitMs }: { project: string; env: Env; hub?: Hub; waitMs?: number },
): Aside {
  const folder = join(dir, ASIDE);
  const release = takeMoveLock(dir, { waitMs });
  const held: (() => void)[] = [];
  try {
    // Another run marked it while this one waited for the folder.
    if (onHub(dir)) return asideIn(folder);
    for (const id of old) {
      held.push(takeAskLock(dir, id, { waitMs: MOVE_WAIT_MS }));
      const from = join(dir, `${id}.json`);
      // Archived since it was listed.
      if (!existsSync(from)) continue;
      const to = join(folder, `${id}.json`);
      if (existsSync(to))
        throw new AskError(`${to} is there already, and is never written over: move it away`);
      mkdirSync(folder, { recursive: true });
      renameSync(from, to);
    }
    const at = new Date().toISOString();
    updateMarker(dir, () => ({ v: 1, project, at, renumbered: [], sent: [], aside: askFileIds(folder) }));
  } finally {
    for (const r of held) r();
    release();
  }
  for (const id of askFileIds(dir)) {
    const read = askIn(dir, id);
    // One that can't be read stays, and the dispatcher names it as a stray.
    if (read && "ask" in read) sendOwn(dir, read.ask, { env, hub });
  }
  return asideIn(folder);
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
    // Nothing was here: whatever is by now was filed meanwhile, and goes to the hub.
    setAside(dir, [], { project, env, hub });
    return true;
  } catch (e) {
    const name = (e as Error | null)?.name;
    if (!(e instanceof AskError) && name !== "HubDown" && name !== "HubOld") throw e;
    const marked = onHub(dir);
    say(
      marked
        ? `asks: this checkout uses the hub now, but an ask filed in it meanwhile isn't there yet (${(e as Error).message}): run ${toolCmd.prd} asks --move`
        : `asks: can't tell whether ${project}'s asks are on the hub (${(e as Error).message}); this checkout's own files are used`,
    );
    return marked;
  }
}
