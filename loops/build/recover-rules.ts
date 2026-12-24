// What `down` and `recover` decide, on facts handed in: what a down stops and records, which stale lock may
// go, when a cut-off migrate's marker stays, what waits for the dispatcher's lock, and what follows once the
// machine is back. The scripts (loops/commands/down.sh, recover.sh) carry it out.
import { basename, join } from "node:path";
import { slotFolder } from "./slots.ts";
import type { inventory } from "./inventory.ts";

/** What a `down` stops now: stacks with a running container, dev servers that answer, the shared test Postgres, and the dispatcher. */
export function upNow(inv: ReturnType<typeof inventory>) {
  return {
    stacks: inv.worktrees.filter((w) => w.stack && w.containersUp > 0).map((w) => w.name),
    servers: inv.worktrees.filter((w) => w.webPort && w.serverRunning).map((w) => w.name),
    testDb: !!inv.testDb?.running,
    dispatcher: !!inv.dispatcher?.running,
  };
}

/**
 * The down record: what is up now, merged with a record already there (a
 * second `down`, or one cut off halfway, sees things already stopped).
 * @param at ISO time
 */
export function mergeRecord(
  now: { stacks: string[]; servers: string[]; testDb: boolean; dispatcher?: boolean },
  previous: { stacks?: string[]; servers?: string[]; testDb?: boolean; dispatcher?: boolean } | null,
  at: string,
) {
  const union = (a: string[], b: string[] | undefined) => [...new Set([...(b ?? []), ...a])];
  return {
    at,
    stacks: union(now.stacks, previous?.stacks),
    servers: union(now.servers, previous?.servers),
    testDb: now.testDb || previous?.testDb === true,
    dispatcher: now.dispatcher === true || previous?.dispatcher === true,
  };
}

/** The epoch second of the next HH:MM local time after `nowSecs`. */
export function nextTime(hhmm: string, nowSecs: number) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!m) throw new Error(`not a time: ${hhmm} (HH:MM, 24-hour)`);
  const now = new Date(nowSecs * 1000);
  const t = new Date(now);
  t.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (t.getTime() <= now.getTime()) t.setDate(t.getDate() + 1);
  return Math.round(t.getTime() / 1000);
}

/** The next sleep of a wait until epoch second UNTIL, 0 once it is there: at most STEP, since a laptop asleep doesn't count a sleep's time and the clock is read again. */
export const waitUntil = (until: number, now: number, step: number) =>
  Math.max(0, Math.min(until - now, step));

/**
 * Why the stale lock at PATH, which the inventory named, stays: it is no lock's path, or it is the dispatcher's
 * and its intent to reopen isn't kept, so the lock is the only record that one ran. "" when it may go.
 */
export function mayClearLock(facts: {
  path: string;
  /** the checkout's .loops folder */
  loops: string;
  dispatchLock: string;
  /** the backlog lock's file name */
  backlogLock: string;
  intentKept: boolean;
}): string {
  const { path, loops, dispatchLock } = facts;
  const within = (folder: string) => path.startsWith(`${folder}/`);
  const isLock =
    path === dispatchLock ||
    within(slotFolder(loops)) ||
    within(join(loops, ".migrate")) ||
    (path.includes("/") && basename(path) === facts.backlogLock);
  if (!isLock) return `not a lock path, left alone: ${path}`;
  if (path === dispatchLock && !facts.intentKept)
    return "kept the dispatcher's stale lock: its intent to reopen isn't kept";
  return "";
}

/**
 * What becomes of a stack's migrate marker once its start has ended. A failed start keeps it only when the hook
 * got to its migrate or a cut-off one was marked already: a failure before that is no migrate cut off.
 */
export const stackUpChoice = (facts: {
  up: boolean;
  /** a marker stood before this start */
  marked: boolean;
  /** the hook's `migrating` fact */
  migrating: string;
}): "keep" | "drop" => (!facts.up && (facts.marked || facts.migrating === "yes") ? "keep" : "drop");

/** What didn't recover, as recover.sh names it: these keep the dispatcher shut, and a test Postgres, a stack or a server doesn't. */
export const holdsDispatcher = (failed: string[]) =>
  failed.some((f) => f.startsWith("lock ") || f === "the dispatcher's intent" || f === "dispatcher");

/**
 * What follows once the machine is back: `none` with no session to carry on, `held` while a lock or the
 * dispatcher didn't recover, `list` with --no-agent, else the recovery agent, in this terminal or a background session.
 */
export function afterInfrastructure(facts: {
  sessions: number;
  failed: string[];
  agent: boolean;
  unattended: boolean;
}): "none" | "held" | "list" | "background" | "here" {
  if (!facts.sessions) return "none";
  if (holdsDispatcher(facts.failed)) return "held";
  if (!facts.agent) return "list";
  return facts.unattended ? "background" : "here";
}

/**
 * Whether an unattended recover's report is filed: "" when it is, else what is said in its place. MODE is
 * RISA_RECOVER_REPORT; REASON, why it stopped short, if it did.
 */
export function saysReport(facts: { mode: string; reason: string; failed: string[] }): string {
  if (facts.mode === "off") return "not reported again this incident";
  if (facts.mode === "dispatcher" && !facts.reason && facts.failed.join("\n") === "dispatcher")
    return "the dispatcher alone: the machine's incident reports it";
  return "";
}
