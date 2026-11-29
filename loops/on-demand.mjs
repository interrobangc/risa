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
