// The landing line's wait: how a landing joins the line, holds its place, commits and leaves.
//
// - Each call below takes { project, live, call, down, env }, its owner's: CALL is how the line's
//   store is asked, (op, args) → result or a promise of one (landing.edit and landing.list, on the
//   hub or line-file.ts's); LIVE whether there is a line at all: not live, it answers at once, no
//   call made; DOWN the words for a store that can't answer.
//   enter({ branch, kind, hot, hotBy, machine, session, log, sleep }): joins, then renews
//     every RISA_LAND_QUEUE_POLL seconds (15) until the entry is the head; a gone entry
//     joins again (at the back). One LOG line on each join (the place and the head's
//     branch), one on becoming the head. → { id } (not live: { id: null }). A join
//     refused (the branch queued from another machine) throws QueueRefused. KEEP (a
//     keepPlace answer) makes every join ask for that kept place (line.ts join).
//   hold({ id, pid, held, sleep }): renews on the same poll for as long as PID lives (or HELD,
//     when the caller hands it in, says the turn is still in use), whatever the place; over: leaves and answers { gone: false }; the entry gone: { gone: true }
//     at once. A hub that can't answer is tried again next poll.
//   keepPlace({ id, now? }): the place entry ID keeps once it leaves the head on a conflict
//     (RISA-2274): { branch, since: its enqueuedAt, until: NOW + keepMs } (ISO), or null when the
//     entry is gone (not live: null).
//   place({ id }): one renew: "head", "waiting" or "gone" (not live: "head").
//   commit({ id }): { ok: true }, or { ok: false, refused, gone? } (not live: { ok: true }).
//   leave({ id }): { ok: true, left } (not live: { ok: true }).
//   list(): the entries in queue order (not live: []).
// - A hub that can't answer (HubDown, HubOld) while live: enter, place, commit, leave and
//   list throw QueueDown, its message DOWN's.
import { unserved } from "../store/hub-db.ts";
import { waitTurn } from "./core.ts";
import { keepMs } from "./line.ts";

/** The options every call takes: the project, whether it has a line, and how to reach it. */
export type QueueOpts = {
  project: string;
  live: boolean;
  call: Function;
  down: (project: string, e: unknown) => string;
  env?: NodeJS.ProcessEnv;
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

/** The poll in ms: RISA_LAND_QUEUE_POLL seconds, else POLL_SECONDS. */
export function pollMs(env: NodeJS.ProcessEnv = process.env) {
  const s = Number(env.RISA_LAND_QUEUE_POLL);
  return (env.RISA_LAND_QUEUE_POLL && Number.isFinite(s) && s > 0 ? s : POLL_SECONDS) * 1000;
}

const realSleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stderrLog = (line: string) => void process.stderr.write(`${line}\n`);

/** The common options: { live, edit, run, poll } where RUN makes one queue call. */
function setup({ project, env = process.env, call, live, down }: QueueOpts) {
  const run = async (op: string, args: any) => {
    try {
      return await call(op, { project, ...args });
    } catch (e) {
      if (unserved(e)) throw new QueueDown(down(project, e), { cause: e });
      throw e;
    }
  };
  const edit = (name: string, args: any) => run("landing.edit", { edit: name, args });
  return { live, edit, run, poll: pollMs(env) };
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
  const { project, branch, kind, hot = false, hotBy = null, machine, session = null } = opts;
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
  let id: number | null = null;
  const ended = await waitTurn<{ id: number | null }>({
    pollMs: q.poll,
    sleep,
    attempt: async () => {
      const renewed = id === null ? null : await q.edit("renew", { id });
      const r = !renewed || renewed.gone ? await join() : renewed;
      id = r.id;
      return r.place === 0 ? { id } : null;
    },
  });
  // No time limit: the wait ends only with the turn.
  if (ended.end !== "turn") throw new Error(`land: ${branch} left ${project}'s landing queue unasked`);
  log(`land: ${branch} is the head of ${project}'s landing queue: main is this landing's`);
  return ended.turn;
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
  opts: QueueOpts & {
    id: number;
    pid: number;
    held?: () => boolean;
    sleep?: (ms: number) => Promise<unknown>;
  },
): Promise<{ gone: boolean }> {
  const { id, pid, held = () => alive(pid), sleep = realSleep } = opts;
  const q = setup(opts);
  if (!q.live) return { gone: false };
  for (;;) {
    if (!held()) {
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
