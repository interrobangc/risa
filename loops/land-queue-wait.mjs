// The landing queue's wait (landing-queue): land.sh reaches it through
// loops/land-queue-cli.mjs, risa ship directly. Every call reaches the queue through CALL,
// a function with hubCall's shape (op, args) → result, or a promise of one: by default
// the hub (live-backend.mjs defaultHub), or fileCall(env.RISA_LAND_QUEUE_FILE)
// (loops/land-queue-file.mjs, a test seam) when that is set.
//
// - queueLive({ config, store, env }): true exactly when the landing fence (landing/land-fence.ts
//   check) would ask the hub of a prd/ branch: the config has an inbox store and its last
//   fetched marker lists `claims`; also true when RISA_LAND_QUEUE_FILE is set.
// - Each call below takes { project, env, call, live } (LIVE defaults to queueLive over the
//   config RISA_CONFIG names); not live, it answers at once, no call made.
//   enter({ branch, kind, hot, hotBy, machine, session, log, sleep }): joins, then renews
//     every RISA_LAND_QUEUE_POLL seconds (15) until the entry is the head; a gone entry
//     joins again (at the back). One LOG line on each join (the place and the head's
//     branch), one on becoming the head. → { id } (not live: { id: null }). A join
//     refused (the branch queued from another machine) throws QueueRefused. KEEP (a
//     keepPlace answer) makes every join ask for that kept place (landing/land-queue.ts join).
//   hold({ id, pid, sleep }): renews on the same poll for as long as PID lives, whatever
//     the place; PID gone: leaves and answers { gone: false }; the entry gone: { gone: true }
//     at once. A hub that can't answer is tried again next poll.
//   keepPlace({ id, now? }): the place entry ID keeps once it leaves the head on a conflict
//     (RISA-2274): { branch, since: its enqueuedAt, until: NOW + keepMs } (ISO), or null when the
//     entry is gone (not live: null).
//   place({ id }): one renew: "head", "waiting" or "gone" (not live: "head").
//   commit({ id }): { ok: true }, or { ok: false, refused, gone? } (not live: { ok: true }).
//   leave({ id }): { ok: true, left } (not live: { ok: true }).
//   list(): the entries in queue order (not live: []).
// - A hub that can't answer (HubDown, HubOld) while live: enter, place, commit, leave and
//   list throw QueueDown, its message the landing fence's wording for a hub that can't be
//   asked.
import { loadConfig } from "./config.mjs";
import { targetOf } from "./fleet-digest.mjs";
import { HubDown, HubOld } from "./hub-db.mjs";
import { fileCall } from "./land-queue-file.mjs";
import { keepMs } from "./landing/land-queue.ts";
import { defaultHub, liveBackend } from "./live-backend.mjs";

/** The default poll, in seconds. */
export const POLL_SECONDS = 15;

/** The hub can't answer while the queue is live. */
export class QueueDown extends Error {
  /** @param {string} message @param {ErrorOptions} [opts] */
  constructor(message, opts) {
    super(message, opts);
    this.name = "QueueDown";
  }
}

/** A join refused: the branch is queued from another machine. */
export class QueueRefused extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "QueueRefused";
  }
}

/** Whether E says the hub can't serve: HubDown or HubOld. @param {unknown} e */
export const unserved = (e) =>
  e instanceof HubDown || e instanceof HubOld || ["HubDown", "HubOld"].includes(/** @type {any} */ (e)?.name);

/** The poll in ms: RISA_LAND_QUEUE_POLL seconds, else POLL_SECONDS. @param {NodeJS.ProcessEnv} env */
export function pollMs(env = process.env) {
  const s = Number(env.RISA_LAND_QUEUE_POLL);
  return (env.RISA_LAND_QUEUE_POLL && Number.isFinite(s) && s > 0 ? s : POLL_SECONDS) * 1000;
}

const realSleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const stderrLog = (/** @type {string} */ line) => void process.stderr.write(`${line}\n`);

/**
 * Whether the landing queue is live for CONFIG.
 * @param {{ config?: Record<string, any>, store?: any, env?: NodeJS.ProcessEnv }} opts
 */
export function queueLive({ config, store, env = process.env } = {}) {
  if (env.RISA_LAND_QUEUE_FILE) return true;
  const cfg = config ?? loadConfig({ env }).config;
  const target = targetOf(cfg, env);
  if (!target) return false;
  return liveBackend(store ?? target.store, "claims") === "hub";
}

/** The call by default: the file seam when RISA_LAND_QUEUE_FILE is set, else the hub. */
export const defaultCall = (/** @type {NodeJS.ProcessEnv} */ env = process.env) =>
  env.RISA_LAND_QUEUE_FILE ? fileCall(env.RISA_LAND_QUEUE_FILE) : defaultHub(env);

/** The fence's line for a hub that can't answer. */
export const downLine = (/** @type {string} */ project, /** @type {unknown} */ e) =>
  `land: ${project}'s landing queue is on the hub, and the hub can't be asked (${
    e instanceof Error ? e.message : String(e)
  }): the landing waits for the hub; land again once it answers`;

/** The common options: { live, call, run } where RUN makes one queue call. */
function setup({ project, env = process.env, call, live, config, store }) {
  const isLive = live ?? queueLive({ config, store, env });
  const c = call ?? defaultCall(env);
  const run = async (/** @type {string} */ op, /** @type {any} */ args) => {
    try {
      return await c(op, { project, ...args });
    } catch (e) {
      if (unserved(e)) throw new QueueDown(downLine(project, e), { cause: e });
      throw e;
    }
  };
  const edit = (/** @type {string} */ name, /** @type {any} */ args) =>
    run("landing.edit", { edit: name, args });
  return { live: isLive, edit, run, poll: pollMs(env) };
}

/**
 * Join and wait to be the head.
 * @param {{ project: string, branch: string, kind?: string, hot?: boolean, hotBy?: string | null,
 *   machine: string, session?: string | null, env?: NodeJS.ProcessEnv, call?: Function,
 *   live?: boolean, config?: any, store?: any, log?: (line: string) => void,
 *   sleep?: (ms: number) => Promise<unknown>, keep?: { since: string, until: string } | null }} opts
 * @returns {Promise<{ id: number | null }>}
 */
export async function enter(opts) {
  const { project, branch, kind = "land", hot = false, hotBy = null, machine, session = null } = opts;
  const kept = opts.keep ? { since: opts.keep.since, keptUntil: opts.keep.until } : {};
  const { log = stderrLog, sleep = realSleep } = opts;
  const q = setup(opts);
  if (!q.live) return { id: null };
  const join = async () => {
    const r = await q.edit("join", {
      branch,
      kind,
      machine,
      session,
      hot,
      hotBy: hot ? hotBy : null,
      ...kept,
    });
    if (r?.refused) throw new QueueRefused(`land: ${r.refused}`);
    let head = branch;
    if (r.place > 0) head = (await q.run("landing.list", {}))?.[0]?.branch ?? "?";
    log(
      `land: ${branch} joined ${project}'s landing queue at place ${r.place}` +
        (r.place > 0 ? ` (head: ${head})` : " (the head)"),
    );
    return r;
  };
  let r = await join();
  for (;;) {
    if (r.place === 0) {
      log(`land: ${branch} is the head of ${project}'s landing queue: main is this landing's`);
      return { id: r.id };
    }
    await sleep(q.poll);
    const id = r.id;
    const renewed = await q.edit("renew", { id });
    r = renewed?.gone ? await join() : renewed;
  }
}

/** Whether PID is a live process (one we may not signal is live too). */
const alive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};

/**
 * Keep entry ID for as long as PID lives; then leave.
 * @param {{ project: string, id: number, pid: number, env?: NodeJS.ProcessEnv, call?: Function,
 *   live?: boolean, config?: any, store?: any, sleep?: (ms: number) => Promise<unknown> }} opts
 * @returns {Promise<{ gone: boolean }>}
 */
export async function hold(opts) {
  const { id, pid, sleep = realSleep } = opts;
  const q = setup(opts);
  if (!q.live) return { gone: false };
  for (;;) {
    if (!alive(pid)) {
      try {
        await q.edit("leave", { id });
      } catch {
        // The lease drops it.
      }
      return { gone: false };
    }
    try {
      if ((await q.edit("renew", { id }))?.gone) return { gone: true };
    } catch (e) {
      if (!(e instanceof QueueDown)) throw e;
    }
    await sleep(q.poll);
  }
}

/**
 * The place entry ID keeps once it leaves the head on a conflict.
 * @param {{ project: string, id: number, now?: number, env?: NodeJS.ProcessEnv, call?: Function,
 *   live?: boolean, config?: any, store?: any }} opts
 * @returns {Promise<{ branch: string, since: string, until: string } | null>}
 */
export async function keepPlace(opts) {
  const q = setup(opts);
  if (!q.live) return null;
  const r = await q.run("landing.list", {});
  const entry = (Array.isArray(r) ? r : []).find((e) => Number(e.id) === Number(opts.id));
  if (!entry) return null;
  const now = opts.now ?? Date.now();
  return {
    branch: entry.branch,
    since: entry.enqueuedAt,
    until: new Date(now + keepMs(opts.env)).toISOString(),
  };
}

/**
 * One renew: the entry's place.
 * @param {{ project: string, id: number, env?: NodeJS.ProcessEnv, call?: Function, live?: boolean,
 *   config?: any, store?: any }} opts
 * @returns {Promise<"head" | "waiting" | "gone">}
 */
export async function place(opts) {
  const q = setup(opts);
  if (!q.live) return "head";
  const r = await q.edit("renew", { id: opts.id });
  if (r?.gone) return "gone";
  return r.place === 0 ? "head" : "waiting";
}

/**
 * The head begins its merge.
 * @param {{ project: string, id: number, env?: NodeJS.ProcessEnv, call?: Function, live?: boolean,
 *   config?: any, store?: any }} opts
 * @returns {Promise<{ ok: boolean, refused?: string, gone?: boolean }>}
 */
export async function commit(opts) {
  const q = setup(opts);
  if (!q.live) return { ok: true };
  const r = await q.edit("commit", { id: opts.id });
  if (r?.refused) return { ok: false, refused: r.refused, ...(r.gone ? { gone: true } : {}) };
  return { ok: true };
}

/**
 * Leave the queue.
 * @param {{ project: string, id: number, env?: NodeJS.ProcessEnv, call?: Function, live?: boolean,
 *   config?: any, store?: any }} opts
 * @returns {Promise<{ ok: true, left?: boolean }>}
 */
export async function leave(opts) {
  const q = setup(opts);
  if (!q.live) return { ok: true };
  const r = await q.edit("leave", { id: opts.id });
  return { ok: true, left: Boolean(r?.left) };
}

/**
 * The project's entries in queue order.
 * @param {{ project: string, env?: NodeJS.ProcessEnv, call?: Function, live?: boolean,
 *   config?: any, store?: any }} opts
 * @returns {Promise<any[]>}
 */
export async function list(opts) {
  const q = setup(opts);
  if (!q.live) return [];
  const r = await q.run("landing.list", {});
  return Array.isArray(r) ? r : [];
}
