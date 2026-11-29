// The landing queue: the PRD landings that share one CI run (a batch) when the project
// sets land.batchWindow. One JSON file, <dir>/queue.json, holds
//
//   windows  the batches not yet settled, oldest first, each { stamp, opensAt,
//            closesAt, members }: a member is { branch, tip, msg, tier, pr, pid,
//            joinedAt }, in join order
//   fallen   `branch@tip` of each member a batch fell back on: that tip lands alone
//            next time (a new tip of the branch may batch again)
//
// and each settled batch's outcome is <dir>/<stamp>.json: { stamp, sha?, run?, tier?,
// members: [{ branch, tip, outcome: "land"|"fallback", why? }] }. Writing an outcome
// drops its window from the queue. The dir is RISA_BATCH_DIR, else the main checkout's
// .loops/.batch. Queue writes run under the backlog lock module's lock (<dir>/queue.lock)
// and are atomic (a temp file renamed in).
//
// The rules are pure: eligible, join, windowState, closeTakes, leaderOf, leave,
// outcomeFor and recordOutcome; the file layer and the CLI only call them.
//
//   node land-batch.mjs join <branch> tip=… [msg=… tier=… pr=… pid=…]
//       joins the open window (or opens one: RISA_BATCH_WINDOW_MS, else
//       land.batchWindow's minutes); prints stamp=, opensAt=, closesAt= lines
//   node land-batch.mjs wait <branch> [stamp]
//       polls every RISA_BATCH_POLL_MS (15000); prints `lead` once the window has
//       closed, every earlier batch is settled and this member is its oldest live
//       one (the leader, or the next when the leader is gone), else the outcome
//       once written: `land <stamp>` or `fallback <why>`
//   node land-batch.mjs leave <branch>            drops it from the queue; left=1|0
//   node land-batch.mjs outcome <stamp> [branch]  the outcome as key=value lines
//       (with a branch, that member's: outcome=, why=); exit 1 when none is written
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { withLock } from "../backlog/lock.mjs";
import { batchWindow, loadConfig } from "./config.mjs";
import { isMain } from "./is-main.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * @typedef {{ branch: string, tip: string, msg?: string, tier?: string, pr?: string,
 *   pid?: number, joinedAt: string }} Member
 * @typedef {{ stamp: string, opensAt: string, closesAt: string, members: Member[] }} Window
 * @typedef {{ windows: Window[], fallen: string[] }} Queue
 * @typedef {{ branch: string, tip?: string, outcome: "land"|"fallback", why?: string }} MemberOutcome
 * @typedef {{ stamp: string, sha?: string, run?: string, tier?: string, members: MemberOutcome[] }} Outcome
 */

/** How many fallen-back tips the queue keeps (the newest). */
const FALLEN_KEPT = 200;

/** An empty queue. @returns {Queue} */
export const emptyQueue = () => ({ windows: [], fallen: [] });

/** A queue's shape made whole (a missing or damaged file reads as empty). @param {any} q @returns {Queue} */
const whole = (q) => ({
  windows: Array.isArray(q?.windows) ? q.windows : [],
  fallen: Array.isArray(q?.fallen) ? q.fallen : [],
});

/**
 * Whether a landing may join a batch: a `prd/` branch on the PR path, not forced,
 * not landing fixes, synced, not a throwaway, and not a tip a batch fell back on.
 * @param {{ branch?: string, tip?: string, path?: string, force?: boolean, fixes?: boolean,
 *   unsynced?: boolean, throwaway?: boolean }} landing
 * @param {Queue} [queue]
 * @param {string} [prdPrefix] the PRD branches' prefix (branches.prefixes.prd)
 */
export function eligible(landing, queue = emptyQueue(), prdPrefix = "prd/") {
  const { branch, tip, path, force, fixes, unsynced, throwaway } = landing;
  if (!branch || !tip || !branch.startsWith(prdPrefix) || path !== "pr") return false;
  if (force || fixes || unsynced || throwaway) return false;
  return !whole(queue).fallen.includes(`${branch}@${tip}`);
}

/** A window's stamp from its opening time: 20261129T101500Z. @param {number} ms */
const stampOf = (ms) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");

/**
 * Join MEMBER to the open window, or open one of WINDOWMS when none is open (a join at
 * or after the last window's close opens the next, queued after it). A branch already
 * queued is moved: its older entry goes.
 * @param {Queue} queue
 * @param {Omit<Member, "joinedAt"> & { joinedAt?: string }} member
 * @param {number} now ms
 * @param {number} windowMs
 * @returns {{ queue: Queue, window: Window }}
 */
export function join(queue, member, now, windowMs) {
  const q = leave(whole(queue), member.branch);
  const entry = { ...member, joinedAt: member.joinedAt ?? new Date(now).toISOString() };
  const last = q.windows.at(-1);
  if (last && now < Date.parse(last.closesAt)) {
    const window = { ...last, members: [...last.members, entry] };
    return { queue: { ...q, windows: [...q.windows.slice(0, -1), window] }, window };
  }
  let stamp = stampOf(now);
  for (let n = 2; q.windows.some((w) => w.stamp === stamp); n++) stamp = `${stampOf(now)}-${n}`;
  const window = {
    stamp,
    opensAt: new Date(now).toISOString(),
    closesAt: new Date(now + windowMs).toISOString(),
    members: [entry],
  };
  return { queue: { ...q, windows: [...q.windows, window] }, window };
}

/** The window STAMP, else the newest one. @param {Queue} queue @param {string} [stamp] */
const windowOf = (queue, stamp) =>
  stamp === undefined ? whole(queue).windows.at(-1) : whole(queue).windows.find((w) => w.stamp === stamp);

/**
 * Whether the window STAMP (else the newest) is open at NOW; no window is closed.
 * @param {Queue} queue
 * @param {number} now ms
 * @param {string} [stamp]
 * @returns {"open"|"closed"}
 */
export function windowState(queue, now, stamp) {
  const w = windowOf(queue, stamp);
  return w && now < Date.parse(w.closesAt) ? "open" : "closed";
}

/**
 * The members a close takes from the window STAMP (else the oldest), in join order: a
 * dead pid or a tip that moved is dropped, with why. Nothing while an earlier window has
 * no outcome (it is still in the queue), or while the window is open at NOW (when given).
 * @param {Queue} queue
 * @param {{ alive: (pid: number|undefined) => boolean, tipOf: (branch: string) => string|null|undefined,
 *   stamp?: string, now?: number }} facts
 * @returns {{ stamp: string|null, members: Member[], dropped: { branch: string, why: string }[], waiting?: string }}
 */
export function closeTakes(queue, { alive, tipOf, stamp, now }) {
  const windows = whole(queue).windows;
  const at = stamp === undefined ? 0 : windows.findIndex((w) => w.stamp === stamp);
  const w = windows[at];
  if (!w) return { stamp: stamp ?? null, members: [], dropped: [], waiting: "no such window" };
  if (at > 0)
    return {
      stamp: w.stamp,
      members: [],
      dropped: [],
      waiting: `batch ${windows[0].stamp} has no outcome yet`,
    };
  if (now !== undefined && now < Date.parse(w.closesAt))
    return { stamp: w.stamp, members: [], dropped: [], waiting: "the window is still open" };
  /** @type {Member[]} */
  const members = [];
  /** @type {{ branch: string, why: string }[]} */
  const dropped = [];
  for (const m of w.members) {
    const tip = tipOf(m.branch);
    if (!alive(m.pid)) dropped.push({ branch: m.branch, why: `its land (pid ${m.pid}) is gone` });
    else if (tip !== m.tip)
      dropped.push({
        branch: m.branch,
        why: `its tip moved (${m.tip.slice(0, 7)} → ${tip ? tip.slice(0, 7) : "none"})`,
      });
    else members.push(m);
  }
  return { stamp: w.stamp, members, dropped };
}

/**
 * The batch's leader: its oldest live member, or null.
 * @param {Member[]} members
 * @param {(pid: number|undefined) => boolean} alive
 */
export function leaderOf(members, alive) {
  const live = members.filter((m) => alive(m.pid));
  live.sort((a, b) => Date.parse(a.joinedAt) - Date.parse(b.joinedAt));
  return live[0] ?? null;
}

/**
 * The queue without BRANCH; a window left empty goes too.
 * @param {Queue} queue
 * @param {string} branch
 * @returns {Queue}
 */
export function leave(queue, branch) {
  const q = whole(queue);
  const windows = q.windows
    .map((w) => ({ ...w, members: w.members.filter((m) => m.branch !== branch) }))
    .filter((w) => w.members.length > 0);
  return { ...q, windows };
}

/**
 * BRANCH's part of a batch's outcome: `{ outcome: "land", stamp }`, `{ outcome:
 * "fallback", why }`, or null when no outcome is written yet.
 * @param {Outcome|null|undefined} outcome
 * @param {string} branch
 * @returns {{ outcome: "land", stamp: string } | { outcome: "fallback", why: string } | null}
 */
export function outcomeFor(outcome, branch) {
  if (!outcome) return null;
  const m = (outcome.members ?? []).find((x) => x.branch === branch);
  if (!m) return { outcome: "fallback", why: `batch ${outcome.stamp}'s outcome doesn't name ${branch}` };
  if (m.outcome === "land") return { outcome: "land", stamp: outcome.stamp };
  return { outcome: "fallback", why: m.why || `batch ${outcome.stamp} fell back` };
}

/**
 * The queue once OUTCOME is written: its window gone, each member it fell back on kept
 * as fallen back (that tip lands alone next time).
 * @param {Queue} queue
 * @param {Outcome} outcome
 * @returns {Queue}
 */
export function recordOutcome(queue, outcome) {
  const q = whole(queue);
  const fell = (outcome.members ?? [])
    .filter((m) => m.outcome !== "land" && m.tip)
    .map((m) => `${m.branch}@${m.tip}`);
  const fallen = [...q.fallen.filter((f) => !fell.includes(f)), ...fell].slice(-FALLEN_KEPT);
  return { windows: q.windows.filter((w) => w.stamp !== outcome.stamp), fallen };
}

// ---- files -----------------------------------------------------------------------

/** The main checkout: RISA_MAIN (lib.sh's), else the first worktree of this file's repo. */
const mainCheckout = (env = process.env) =>
  env.RISA_MAIN ||
  execFileSync("git", ["-C", HERE, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");

/** The queue's folder: RISA_BATCH_DIR, else the main checkout's .loops/.batch. */
export const batchDir = (env = process.env) =>
  env.RISA_BATCH_DIR || joinPath(mainCheckout(env), ".loops", ".batch");

const queueFile = (/** @type {string} */ dir) => joinPath(dir, "queue.json");
const lockDir = (/** @type {string} */ dir) => joinPath(dir, "queue.lock");

/** Write JSON to FILE atomically. @param {string} file @param {unknown} value */
function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, file);
}

/** JSON in FILE, or null. @param {string} file */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The queue in DIR (empty when there is none). @param {string} dir @returns {Queue} */
export const readQueue = (dir) => whole(readJson(queueFile(dir)));

/** Write the queue in DIR, under the lock. @param {string} dir @param {Queue} queue */
export function writeQueue(dir, queue) {
  mkdirSync(dir, { recursive: true });
  withLock(lockDir(dir), () => writeJson(queueFile(dir), whole(queue)));
}

/**
 * Read, change and write the queue in DIR under one hold of the lock; gives FN's result.
 * @template T
 * @param {string} dir
 * @param {(queue: Queue) => { queue: Queue, result: T }} fn
 * @returns {T}
 */
export function updateQueue(dir, fn) {
  mkdirSync(dir, { recursive: true });
  return withLock(lockDir(dir), () => {
    const { queue, result } = fn(readQueue(dir));
    writeJson(queueFile(dir), whole(queue));
    return result;
  });
}

/** Write a batch's outcome (<dir>/<stamp>.json), then drop its window. @param {string} dir @param {Outcome} outcome */
export function writeOutcome(dir, outcome) {
  writeJson(joinPath(dir, `${outcome.stamp}.json`), outcome);
  updateQueue(dir, (q) => ({ queue: recordOutcome(q, outcome), result: undefined }));
}

/** The outcome of batch STAMP, or null. @param {string} dir @param {string} stamp @returns {Outcome|null} */
export const readOutcome = (dir, stamp) => readJson(joinPath(dir, `${stamp}.json`));

/** Whether PID is a live process. @param {number|undefined} pid */
export function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
}

// ---- the CLI ---------------------------------------------------------------------

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** key=value arguments as an object. @param {string[]} pairs */
const fieldsOf = (pairs) =>
  Object.fromEntries(
    pairs.flatMap((p) => {
      const i = p.indexOf("=");
      return i > 0 ? [[p.slice(0, i), p.slice(i + 1)]] : [];
    }),
  );

/** The window's length in ms: RISA_BATCH_WINDOW_MS, else land.batchWindow's minutes; null when off. */
function windowMs(env = process.env) {
  if (env.RISA_BATCH_WINDOW_MS) return Number(env.RISA_BATCH_WINDOW_MS);
  const minutes = batchWindow(loadConfig({ env }).config);
  return minutes === null ? null : minutes * 60_000;
}

/**
 * Wait for BRANCH's turn or outcome: "lead", "land <stamp>" or "fallback <why>".
 * @param {string} dir
 * @param {string} branch
 * @param {{ stamp?: string, pollMs?: number, now?: () => number }} [opts]
 */
export async function waitFor(dir, branch, { stamp, pollMs = 15_000, now = Date.now } = {}) {
  let mine = stamp;
  for (;;) {
    const queue = readQueue(dir);
    const w = queue.windows.find((x) =>
      mine ? x.stamp === mine : x.members.some((m) => m.branch === branch),
    );
    mine ??= w?.stamp;
    const settled = mine ? outcomeFor(readOutcome(dir, mine), branch) : null;
    if (settled) return settled.outcome === "land" ? `land ${settled.stamp}` : `fallback ${settled.why}`;
    if (!w || !w.members.some((m) => m.branch === branch)) {
      // Re-read: the outcome may have landed between the two reads.
      const late = mine ? outcomeFor(readOutcome(dir, mine), branch) : null;
      if (late) return late.outcome === "land" ? `land ${late.stamp}` : `fallback ${late.why}`;
      return `fallback ${branch} is in no batch${mine ? ` (batch ${mine} has no outcome)` : ""}`;
    }
    const first = queue.windows[0]?.stamp === w.stamp;
    const closed = windowState(queue, now(), w.stamp) === "closed";
    if (first && closed && leaderOf(w.members, alive)?.branch === branch) return "lead";
    await sleep(pollMs);
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const dir = batchDir();
  if (cmd === "join") {
    const [branch, ...pairs] = rest;
    const f = fieldsOf(pairs);
    if (!branch || !f.tip) throw new Error("join <branch> tip=… [msg=… tier=… pr=… pid=…]");
    const ms = windowMs();
    if (ms === null || !(ms > 0)) {
      console.error("land-batch: batching is off (no land.batchWindow)");
      process.exit(2);
    }
    const member = {
      branch,
      tip: f.tip,
      msg: f.msg ?? "",
      tier: f.tier ?? "",
      pr: f.pr ?? "",
      pid: Number(f.pid || process.ppid),
    };
    const w = updateQueue(dir, (q) => {
      const r = join(q, member, Date.now(), ms);
      return { queue: r.queue, result: r.window };
    });
    console.log(`stamp=${w.stamp}\nopensAt=${w.opensAt}\nclosesAt=${w.closesAt}`);
  } else if (cmd === "wait") {
    const [branch, stamp] = rest;
    if (!branch) throw new Error("wait <branch> [stamp]");
    const pollMs = Number(process.env.RISA_BATCH_POLL_MS || 15_000);
    console.log(await waitFor(dir, branch, { stamp, pollMs }));
  } else if (cmd === "leave") {
    const [branch] = rest;
    if (!branch) throw new Error("leave <branch>");
    const left = updateQueue(dir, (q) => {
      const next = leave(q, branch);
      const had = q.windows.some((w) => w.members.some((m) => m.branch === branch));
      return { queue: next, result: had };
    });
    console.log(`left=${left ? 1 : 0}`);
  } else if (cmd === "outcome") {
    const [stamp, branch] = rest;
    if (!stamp) throw new Error("outcome <stamp> [branch]");
    const o = readOutcome(dir, stamp);
    if (!o) process.exit(1);
    if (branch) {
      const m = /** @type {NonNullable<ReturnType<typeof outcomeFor>>} */ (outcomeFor(o, branch));
      console.log(`outcome=${m.outcome}\nwhy=${m.outcome === "fallback" ? m.why : ""}`);
    } else {
      for (const k of /** @type {const} */ (["stamp", "sha", "run", "tier"]))
        if (o[k] !== undefined) console.log(`${k}=${o[k]}`);
      for (const m of o.members ?? [])
        console.log(`member=${m.branch} ${m.outcome}${m.why ? ` ${m.why}` : ""}`);
    }
  } else {
    console.error("land-batch: join | wait | leave | outcome");
    process.exit(2);
  }
}

if (isMain(import.meta.url))
  main().catch((e) => {
    console.error(`land-batch: ${e instanceof Error ? e.message : e}`);
    process.exit(2);
  });
