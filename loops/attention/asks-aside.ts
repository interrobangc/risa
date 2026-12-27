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
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

/** DIR's ask ID as its file holds it: null for one gone; `unread` with the cause for one that can't be read. */
export function askIn(dir: string, id: string): { ask: any } | { unread: string } | null {
  try {
    const f = readAskFile(dir, id);
    return f && { ask: f.ask };
  } catch (e) {
    return { unread: (e as Error).message };
  }
}

/** One ask file and what is wrong with it. */
type Fault = { id: string; why: string };
/**
 * What was set aside: every file in FOLDER by its name, those of them still open, and those that can't be read;
 * `unsent`: what was filed meanwhile and isn't on the hub yet.
 */
export type Aside = { ids: string[]; open: string[]; unread: Fault[]; unsent: Fault[]; folder: string };

/** The names in FOLDER without their `.json`, by number: a<n>, and a<n>.<k> for one whose name was taken. */
function namesIn(folder: string): string[] {
  const names: string[] = existsSync(folder) ? readdirSync(folder) : [];
  const parts = (n: string) => n.slice(1).split(".").map(Number);
  return names
    .flatMap((n) => /^(a\d+(?:\.\d+)?)\.json$/.exec(n)?.[1] ?? [])
    .sort((x, y) => {
      const [[a = 0, i = 0], [b = 0, j = 0]] = [parts(x), parts(y)];
      return a - b || i - j;
    });
}

function asideIn(folder: string, unsent: Fault[] = []): Aside {
  const ids = namesIn(folder);
  const open: string[] = [];
  const unread: Fault[] = [];
  for (const id of ids) {
    const read = askIn(folder, id);
    if (!read) continue;
    if ("unread" in read) unread.push({ id, why: read.unread });
    else if (!read.ask?.doneAt && !read.ask?.answeredAt) open.push(id);
  }
  return { ids, open, unread, unsent, folder };
}

/** Where ID's file goes in FOLDER: under its own name, else the next free one, never over another. */
function freeName(folder: string, id: string) {
  let to = join(folder, `${id}.json`);
  for (let k = 2; existsSync(to); k++) to = join(folder, `${id}.${k}.json`);
  return to;
}

/** The file in an asks folder that holds the ids a move of it began with, for as long as it runs. */
const BEGAN = ".move-began.json";

/**
 * The ask files a move of DIR begins with, written down before anything else is done, so that one filed later is
 * told from them though the move is cut short: a later run takes the ids an earlier one left. `over` drops them
 * once a run ends by itself: DONE with the folder marked, else only where this run wrote them and
 * set none aside.
 */
export function beginMove(dir: string): { old: string[]; over: (done: boolean) => void } {
  const file = join(dir, BEGAN);
  const old = askFileIds(dir);
  let mine = false;
  if (old.length) {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(old));
    try {
      // Whole or not there, and never over an earlier run's.
      linkSync(tmp, file);
      mine = true;
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e;
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  const over = (done: boolean) => {
    if (done || (mine && !existsSync(join(dir, ASIDE)))) rmSync(file, { force: true });
  };
  return { old: !mine && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : old, over };
}

/**
 * Set DIR's ask files OLD aside and mark it, under its folder lock and each ask's. OLD: the ids the folder held
 * when the move began (beginMove), so that one filed since is never among them: it goes to the hub once the folder
 * is marked, or is named in `unsent`. Names all that was set aside, by a run cut short before it too.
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
    if (old.length) mkdirSync(folder, { recursive: true });
    for (const id of old) {
      held.push(takeAskLock(dir, id, { waitMs: MOVE_WAIT_MS }));
      const from = join(dir, `${id}.json`);
      // Archived since it was listed, or set aside by the run cut short.
      if (existsSync(from)) renameSync(from, freeName(folder, id));
    }
    const at = new Date().toISOString();
    updateMarker(dir, () => ({ v: 1, project, at, renumbered: [], sent: [], aside: askFileIds(folder) }));
  } finally {
    for (const r of held) r();
    release();
  }
  return asideIn(folder, sendFiled(dir, { env, hub }));
}

/** Send what was filed in DIR while it was being marked; those that couldn't be, each with why: they stay as strays. */
function sendFiled(dir: string, opts: { env: Env; hub?: Hub }): Fault[] {
  return askFileIds(dir).flatMap((id) => {
    const read = askIn(dir, id);
    if (!read) return [];
    if ("unread" in read) return [{ id, why: read.unread }];
    try {
      sendOwn(dir, read.ask, opts);
      return [];
    } catch (e) {
      // Whatever it is, it is told with what was set aside, which no later run would name.
      return [{ id, why: (e as Error).message }];
    }
  });
}

/** Whether E is a hub out of reach or behind, or a file another holds: another try may do. */
const canWait = (e: unknown) =>
  e instanceof AskError || ["HubDown", "HubOld"].includes((e as Error | null)?.name ?? "");

/** An ask filed as the checkout went over to the hub that isn't there yet, in a line. */
export const unsentLine = ({ id, why }: Fault) =>
  `asks: ${id}, filed here meanwhile, isn't on the hub yet (${why}): run ${toolCmd.prd} asks --move`;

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
    setAside(dir, [], { project, env, hub }).unsent.map(unsentLine).forEach(say);
    return true;
  } catch (e) {
    if (!canWait(e)) throw e;
    say(
      `asks: can't tell whether ${project}'s asks are on the hub (${(e as Error).message}); this checkout's own files are used`,
    );
    return false;
  }
}
