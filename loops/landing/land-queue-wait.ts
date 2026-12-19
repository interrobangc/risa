// The landing queue's wait (landing-queue): land.sh reaches it through
// loops/landing/land-queue-cli.ts, risa ship directly. Every call reaches the queue through CALL,
// a function with hubCall's shape (op, args) → result, or a promise of one: by default
// the hub (live-backend.ts defaultHub), or fileCall(env.RISA_LAND_QUEUE_FILE)
// (loops/landing/land-queue-file.ts, a test seam) when that is set.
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
// - waitOut(call, { what, log, env, sleep, now }): CALL for a landing whose CI is green
//   (RISA-4339): while it fails to connect it is asked again every poll for hubWaitMs(env),
//   one LOG line when the wait starts and one when the hub is back; past the bound, the last
//   failure is thrown. The caller asks for the head again after it: a lease lapses meanwhile.
import { loadConfig } from "../config/config.ts";
import { targetOf } from "../fleet/fleet-digest.ts";
import { HubDown, HubOld } from "../store/hub-db.ts";
import { type RetryOpts, retryConnect } from "./hub-retry.ts";
import { fileCall } from "./land-queue-file.ts";
import { keepMs } from "./land-queue.ts";
import { MARKER_FILE, defaultHub, liveBackend, parseMarker } from "../store/live-backend.ts";

/** The options every call takes: the project, and how to reach its queue. */
export type QueueOpts = {
  project: string;
  env?: NodeJS.ProcessEnv;
  call?: Function;
  live?: boolean;
  config?: any;
  store?: any;
};

/** The default poll, in seconds. */
export const POLL_SECONDS = 15;

/** The hub can't answer while the queue is live. */
export class QueueDown extends Error {
  constructor(message: string, opts?: ErrorOptions) {
    super(message, opts);
    this.name = "QueueDown";
  }
}

/** A join refused: the branch is queued from another machine. */
export class QueueRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueueRefused";
  }
}

/** Whether E says the hub can't serve: HubDown or HubOld. */
export const unserved = (e: unknown) =>
  e instanceof HubDown || e instanceof HubOld || ["HubDown", "HubOld"].includes((e as any)?.name);

/** The poll in ms: RISA_LAND_QUEUE_POLL seconds, else POLL_SECONDS. */
export function pollMs(env: NodeJS.ProcessEnv = process.env) {
  const s = Number(env.RISA_LAND_QUEUE_POLL);
  return (env.RISA_LAND_QUEUE_POLL && Number.isFinite(s) && s > 0 ? s : POLL_SECONDS) * 1000;
}

/** How long a landing past its CI waits for a hub that doesn't answer, in minutes. */
export const HUB_WAIT_MINUTES = 20;

/** That wait in ms: RISA_LAND_HUB_WAIT minutes, else HUB_WAIT_MINUTES. */
export function hubWaitMs(env: NodeJS.ProcessEnv = process.env) {
  const m = Number(env.RISA_LAND_HUB_WAIT);
  return (env.RISA_LAND_HUB_WAIT && Number.isFinite(m) && m > 0 ? m : HUB_WAIT_MINUTES) * 60_000;
}

/** CALL, asked again on the poll while the hub can't be reached, up to hubWaitMs. */
export function waitOut(
  call: (op: string, args?: any) => any,
  {
    what = "land: the hub",
    log = stderrLog,
    env = process.env,
    ...retry
  }: Omit<RetryOpts, "delays" | "budgetMs"> & { env?: NodeJS.ProcessEnv } = {},
): (op: string, args?: any) => any {
  const budgetMs = hubWaitMs(env);
  const every = pollMs(env);
  const delays = Array(Math.ceil(budgetMs / every)).fill(every / 1000);
  return (op, args) => {
    let failure = "";
    let waited = false;
    const ask = () => {
      const failed = (e: unknown): never => {
        failure = e instanceof Error ? e.message : String(e);
        throw e;
      };
      try {
        const r = call(op, args);
        return typeof r?.then === "function" ? r.then(undefined, failed) : r;
      } catch (e) {
        return failed(e);
      }
    };
    // retryConnect logs each retry: only the first is said.
    const first = () => {
      if (waited) return;
      waited = true;
      log(`${what} doesn't answer (${failure}): waiting for it, up to ${budgetMs / 60_000} min`);
    };
    const back = (r: any) => {
      if (waited) log(`${what} answers again: the landing carries on`);
      return r;
    };
    const r = retryConnect(ask, { ...retry, log: first, delays, budgetMs });
    return typeof r?.then === "function" ? r.then(back) : back(r);
  };
}

const realSleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stderrLog = (line: string) => void process.stderr.write(`${line}\n`);

/** Whether the landing queue is live for CONFIG: the file seam, else servedFromHub. */
export function queueLive(opts: { config?: Record<string, any>; store?: any; env?: NodeJS.ProcessEnv } = {}) {
  if ((opts.env ?? process.env).RISA_LAND_QUEUE_FILE) return true;
  return servedFromHub(opts);
}

/**
 * Whether CONFIG's project store serves claims from the hub: the one test of a hub-backed
 * project, read by the landing queue, the landing journal (journal-store.ts), the session
 * requests and the skeptic's records (asks/skeptics.ts).
 * STRICT (the journal's and the skeptic's records'): a store with no read function, or no
 * marker, is not on the hub, but a marker read that throws or text that can't be parsed
 * throws; not strict, both read as not on the hub (liveBackend).
 */
export function servedFromHub({
  config,
  store,
  env = process.env,
  strict = false,
}: { config?: Record<string, any>; store?: any; env?: NodeJS.ProcessEnv; strict?: boolean } = {}): boolean {
  const cfg = config ?? loadConfig({ env }).config;
  const target = targetOf(cfg, env);
  if (!target) return false;
  const s = store ?? target.store;
  if (!strict) return liveBackend(s, "claims") === "hub";
  if (typeof s?.read !== "function") return false;
  return parseMarker(s.read(MARKER_FILE, { fetch: false })).kinds.includes("claims");
}

/** The call by default: the file seam when RISA_LAND_QUEUE_FILE is set, else the hub. */
export const defaultCall = (env: NodeJS.ProcessEnv = process.env) =>
  env.RISA_LAND_QUEUE_FILE ? fileCall(env.RISA_LAND_QUEUE_FILE) : defaultHub(env);

/** The fence's line for a hub that can't answer. */
export const downLine = (project: string, e: unknown) =>
  `land: ${project}'s landing queue is on the hub, and the hub can't be asked (${
    e instanceof Error ? e.message : String(e)
  }): the landing waits for the hub; land again once it answers`;

/** The common options: { live, call, run } where RUN makes one queue call. */
function setup({ project, env = process.env, call, live, config, store }: QueueOpts) {
  const isLive = live ?? queueLive({ config, store, env });
  const c = call ?? defaultCall(env);
  const run = async (op: string, args: any) => {
    try {
      return await c(op, { project, ...args });
    } catch (e) {
      if (unserved(e)) throw new QueueDown(downLine(project, e), { cause: e });
      throw e;
    }
  };
  const edit = (name: string, args: any) => run("landing.edit", { edit: name, args });
  return { live: isLive, edit, run, poll: pollMs(env) };
}

/** Join and wait to be the head. */
export async function enter(
  opts: QueueOpts & {
    branch: string;
    kind?: string;
    hot?: boolean;
    hotBy?: string | null;
    machine: string;
    session?: string | null;
    log?: (line: string) => void;
    sleep?: (ms: number) => Promise<unknown>;
    keep?: { since: string; until: string } | null;
  },
): Promise<{ id: number | null }> {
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
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Keep entry ID for as long as PID lives; then leave. */
export async function hold(
  opts: QueueOpts & { id: number; pid: number; sleep?: (ms: number) => Promise<unknown> },
): Promise<{ gone: boolean }> {
  const { id, pid, sleep = realSleep } = opts;
  const q = setup(opts);
  if (!q.live) return { gone: false };
  for (;;) {
    if (!alive(pid)) {
      try {
        await q.edit("leave", { id });
      } catch {
        // fallback: leaving is best effort; the lease drops the entry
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

/** The place entry ID keeps once it leaves the head on a conflict. */
export async function keepPlace(
  opts: QueueOpts & { id: number; now?: number },
): Promise<{ branch: string; since: string; until: string } | null> {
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

/** One renew: the entry's place. */
export async function place(opts: QueueOpts & { id: number }): Promise<"head" | "waiting" | "gone"> {
  const q = setup(opts);
  if (!q.live) return "head";
  const r = await q.edit("renew", { id: opts.id });
  if (r?.gone) return "gone";
  return r.place === 0 ? "head" : "waiting";
}

/** The head begins its merge. */
export async function commit(
  opts: QueueOpts & { id: number },
): Promise<{ ok: boolean; refused?: string; gone?: boolean }> {
  const q = setup(opts);
  if (!q.live) return { ok: true };
  const r = await q.edit("commit", { id: opts.id });
  if (r?.refused) return { ok: false, refused: r.refused, ...(r.gone ? { gone: true } : {}) };
  return { ok: true };
}

/** Leave the queue. */
export async function leave(opts: QueueOpts & { id: number }): Promise<{ ok: true; left?: boolean }> {
  const q = setup(opts);
  if (!q.live) return { ok: true };
  const r = await q.edit("leave", { id: opts.id });
  return { ok: true, left: Boolean(r?.left) };
}

/** The project's entries in queue order. */
export async function list(opts: QueueOpts): Promise<any[]> {
  const q = setup(opts);
  if (!q.live) return [];
  const r = await q.run("landing.list", {});
  return Array.isArray(r) ? r : [];
}
