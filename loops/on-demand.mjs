// On-demand backlog sessions (RISA-1169): one backlog session per machine stays
// standing, the front door; every other project's opens when a message needs it.
// Pure: the facts in, the decision out; dispatch.mjs gathers and acts, and
// keep-alive.mjs reads the result (its `onDemand` fact).
//
// The front door: the backlog session of the first repo in the machine config's
// full repo list (with or without an inbox store) whose work switch is on (read as
// home.mjs's inboxKeeper reads it, RISA_WORK_SELF aside, so every shell agrees) and
// whose project's home in the homes file is this machine or unclaimed. A checkout
// stands (keeps its session open as today) when it is the front door, with
// RISA_BACKLOG_ON_DEMAND=off, with no machine config, when the machine config
// doesn't list it, or when its sessions folder has no `backlog` record yet (a
// local send can't route to it). A homes file that can't be read, ahead of this
// checkout, keeps it standing too: the front door can't be told.
//
// The wake: an undelivered message in the checkout's own mailbox
// (messages.mjs ownMailbox) opens its session, and one the last tick didn't see
// (newMail) ends the dispatcher's sleep early, so the open comes within a second.
//
// The idle close (idleDecision): a session the keep-alive opened on demand (its
// keep-alive entry marked `onDemand`) is closed once it is idle: no turn for
// RISA_BACKLOG_IDLE_MIN minutes (30), no call running but a wait, no busy command
// under it, nothing undelivered, no uncommitted backlog file and no open question it
// filed (bye's checks). The mark belongs to the one session it opened: a live
// `backlog` record started within the keep-alive's start grace after the mark's
// `openedAt`. A front door, a named `backlog - <name>` session, one being rotated
// and one opened by hand are never closed.
import { onlyWaits } from "./dispatch-stuck.mjs";
import { START_GRACE_MS } from "./keep-alive.mjs";
import { WORK_VAR, repoEntry, workSwitch } from "./machine.mjs";

/** The variable that keeps every checkout's backlog session standing ("off"). */
export const ON_DEMAND_VAR = "RISA_BACKLOG_ON_DEMAND";

/**
 * @typedef {{ standing: boolean, why: string }} FrontDoor
 * @typedef {{ open: boolean, why: string }} Wake
 */

/**
 * Whether MAIN's backlog session stands (the front door, or on-demand not in play), and why.
 * @param {{ main: string, machineConfig: import("./machine.mjs").Machine | null,
 *   env?: Record<string, string | undefined>, record?: boolean,
 *   configs?: Record<string, Record<string, any> | null | undefined>,
 *   projects?: Record<string, string | null | undefined>,
 *   homes?: Record<string, { machine: string }> | null, me?: string }} facts
 *   RECORD: whether MAIN's sessions folder has a `backlog` record; CONFIGS: each listed
 *   repo's project config, by its path (none: its `work` alone decides); PROJECTS: each
 *   repo's store name, by its path (none: no store, so no home); HOMES: the homes file's
 *   claims (null: unreadable); ME: this machine's name
 * @returns {FrontDoor}
 */
export function frontDoor({
  main,
  machineConfig,
  env = {},
  record = true,
  configs = {},
  projects = {},
  homes = {},
  me = "",
}) {
  const stand = (/** @type {string} */ why) => ({ standing: true, why });
  if (env[ON_DEMAND_VAR] === "off") return stand(`${ON_DEMAND_VAR} is off`);
  if (!machineConfig) return stand("no machine config");
  const self = repoEntry(machineConfig, main);
  if (!self) return stand(`the machine config doesn't list ${main}`);
  if (!record) return stand(`${main} has no backlog session record yet (a local send can't route to it)`);
  const { [WORK_VAR]: _self, ...plain } = env;
  for (const r of machineConfig.repos) {
    const work = workSwitch({
      main: r.path,
      config: configs[r.path] ?? {},
      machine: machineConfig,
      env: plain,
    });
    if (!work.on) continue;
    const project = projects[r.path] ?? null;
    if (project) {
      if (homes === null)
        return r === self
          ? stand("the front door (the homes file can't be read)")
          : stand(`the front door can't be told: the homes file can't be read (${r.path} is ahead)`);
      const holder = homes[project]?.machine;
      if (holder && holder !== me) continue;
    }
    return r === self
      ? stand(`the front door (the machine config's first work repo here)`)
      : { standing: false, why: `the front door is ${r.path}` };
  }
  // Nothing qualifies, this checkout included: its own work switch or home holds it as today.
  return stand("no repo here is the front door");
}

/**
 * Whether an on-demand session opens now: an undelivered message in its mailbox.
 * @param {{ undelivered: number }} facts
 * @returns {Wake}
 */
export function wakeOf({ undelivered }) {
  const n = Math.max(0, Math.floor(undelivered || 0));
  return n > 0
    ? { open: true, why: `${n} message${n === 1 ? "" : "s"} waiting` }
    : { open: false, why: "nothing waiting" };
}

/**
 * Whether the mailbox holds a message the last tick didn't see: any id in UNDELIVERED
 * not in SEEN. @param {Iterable<string>} seen @param {Iterable<string>} undelivered
 */
export function newMail(seen, undelivered) {
  const known = new Set(seen);
  for (const id of undelivered) if (!known.has(id)) return true;
  return false;
}

/** The variable that sets the idle close's minutes, and its default. */
export const IDLE_VAR = "RISA_BACKLOG_IDLE_MIN";
export const DEFAULT_IDLE_MIN = 30;
/** A record may start this much before the mark's `openedAt` (a start time cut to the second). */
const START_SLACK_MS = 5_000;
const MIN = 60_000;

/** The idle close's minutes from ENV (RISA_BACKLOG_IDLE_MIN; default 30). */
export function idleMinOf(/** @type {Record<string, string | undefined>} */ env = {}) {
  const v = Number(env[IDLE_VAR]);
  return env[IDLE_VAR] && Number.isFinite(v) && v > 0 ? v : DEFAULT_IDLE_MIN;
}

const asTime = (/** @type {unknown} */ t) =>
  typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) : NaN;

/**
 * @typedef {{ action: "close" | "none", why: string }} IdleDecision
 */

/**
 * Whether the dispatcher closes an on-demand backlog session now, and why (the first thing
 * that holds it). Pure.
 * @param {{ entry?: { onDemand?: boolean, openedAt?: number } | null,
 *   record?: { name: string, live: boolean, started?: string | number | null, rotating?: boolean } | null,
 *   standing: boolean, heartbeat?: { lastStart?: string | null, lastEnd?: string | null,
 *     stoppedAt?: string | null, running?: Record<string, { tool?: string | null, command?: string }> } | null,
 *   busy: boolean, undelivered: number | null, dirty?: string[], openAsks?: { id: string }[],
 *   now: number, idleMin?: number }} facts ENTRY: the backlog kind's keep-alive entry; RECORD:
 *   the `backlog` session record; HEARTBEAT: its own (heartbeat.mjs); BUSY: a command but a wait
 *   under its claude (dispatch-stuck.mjs busyUnder); UNDELIVERED: its mailbox's undelivered
 *   messages (null: unreadable); DIRTY: its uncommitted backlog files; OPENASKS: the questions
 *   it filed still awaiting an answer
 * @returns {IdleDecision}
 */
export function idleDecision({
  entry,
  record,
  standing,
  heartbeat,
  busy,
  undelivered,
  dirty = [],
  openAsks = [],
  now,
  idleMin = DEFAULT_IDLE_MIN,
}) {
  const none = (/** @type {string} */ why) => ({ action: /** @type {const} */ ("none"), why });
  if (!entry?.onDemand) return none("not opened on demand");
  if (standing) return none("it stands (the front door, or on demand is off)");
  if (!record?.live) return none("no live backlog session");
  if (record.name !== "backlog") return none(`a named session (${record.name}), never closed`);
  const started = asTime(record.started);
  const openedAt = typeof entry.openedAt === "number" ? entry.openedAt : NaN;
  if (Number.isNaN(started) || Number.isNaN(openedAt))
    return none("another session: its start or the on-demand open's time is unknown");
  if (started < openedAt - START_SLACK_MS || started - openedAt > START_GRACE_MS)
    return none(
      "another session: it didn't start within the start grace after the on-demand open (opened by hand?)",
    );
  if (record.rotating) return none("being rotated");
  if (!heartbeat) return none("no heartbeat of its own yet");
  const calls = Object.values(heartbeat.running ?? {}).filter((c) => !onlyWaits(c?.command));
  if (calls.length) return none(`a call running (${calls[0]?.tool ?? "?"})`);
  const turns = [heartbeat.lastStart, heartbeat.lastEnd, heartbeat.stoppedAt]
    .map(asTime)
    .filter((t) => !Number.isNaN(t));
  if (!turns.length) return none("no turn of its own yet");
  const idle = now - Math.max(...turns);
  const n = Math.max(0, Math.floor(idle / MIN));
  if (idle < idleMin * MIN) return none(`idle ${n} of ${idleMin} min`);
  if (busy) return none("a busy command under it");
  if (undelivered === null) return none("its mailbox can't be read");
  if (undelivered > 0)
    return none(`${undelivered} undelivered message${undelivered === 1 ? "" : "s"} in its mailbox`);
  if (dirty.length) return none(`an uncommitted backlog file (${dirty.join(", ")})`);
  if (openAsks.length) return none(`an open question it filed (${openAsks.map((a) => a.id).join(", ")})`);
  return { action: "close", why: `idle ${n} min` };
}
