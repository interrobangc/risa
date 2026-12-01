// The landing queue: the PRD landings that share one CI run (a batch) when the project
// sets land.batchWindow (its minutes are only the switch: no landing waits on a timer,
// RISA-1340). One JSON file, <dir>/queue.json, holds
//
//   windows  the batches not yet settled, oldest first, each { stamp, opensAt, takenAt?,
//            members }: a member is { branch, tip, msg, tier, pr, pid, joinedAt }, in
//            join order. A window is open until its leader takes it (takenAt), which it
//            does as soon as every earlier batch is settled: a landing that finds none
//            ahead goes at once (a batch of one, with no wait), and the landings that
//            queue behind a batch in flight land together once it settles
//   fallen   `branch@tip` of each member a batch fell back on: that tip lands alone
//            next time (a new tip of the branch may batch again)
//
// and each settled batch's outcome is <dir>/<stamp>.json: { stamp, sha?, run?, tier?,
// members: [{ branch, tip, outcome: "land"|"fallback", why? }] }. Writing an outcome
// drops its window from the queue. The dir is RISA_BATCH_DIR, else the main checkout's
// .loops/.batch. Queue writes run under the backlog lock module's lock (<dir>/queue.lock)
// and are atomic (a temp file renamed in).
//
// The rules are pure: eligible, join, closeTakes, leaderOf, leave, outcomeFor,
// resumeState, goneOutcome and recordOutcome; the file layer and the CLI only call them.
//
// A taken oldest window with no outcome, no live member and no live leader state (every
// member's land is gone) would block every batch behind it: `wait` and `take` settle it
// as a fallback (goneOutcome, RISA-1363), and a member back with --resume reads that.
//
//   node land-batch.mjs join <branch> tip=… [msg=… tier=… pr=… pid=…]
//       joins the open window (or opens one behind the batches in flight); prints
//       stamp=, opensAt=, ahead=<the batches in flight before it>
//   node land-batch.mjs wait <branch> [stamp]
//       prints `lead` once every earlier batch is settled and this member is its
//       window's oldest live one (the leader, or the next when the leader is gone), else
//       the outcome once written: `land <stamp>` or `fallback <why>`; between reads it
//       polls every RISA_BATCH_POLL_MS (15000), never before its first
//   node land-batch.mjs leave <branch>            drops it from the queue; left=1|0
//   node land-batch.mjs eligible <branch> tip=… path=… [force=1 fixes=1 unsynced=1 throwaway=1]
//       eligible=1 (exit 0) when the config sets land.batchWindow and the landing may
//       join (eligible), else eligible=0 and exit 1 (land.sh's fork)
//   node land-batch.mjs outcome <stamp> [branch]  the outcome as key=value lines (stamp,
//       sha, run, tier, kind, ranTier, sync, flakes, merged=<branches, space-separated>,
//       member=…; with a branch, that member's: outcome=, why=, note=); exit 1 when
//       none is written (with a branch, after outcome=running|none: resumeState)
//
// The leader's verbs (land-batch.sh lead): its state is <dir>/<stamp>.lead.json (the
// batch's file: { stamp, state, base, members, dropped, sha, tier, merged, setAside,
// run, kind, ranTier, flakes }), and until it settles, the members a close dropped
// have their fallback in a pending outcome (`pending: true`, naming only them).
//   take <stamp>            the window's members (closeTakes), marking it taken (a later
//       join opens the next), the dropped ones left out of it, kept as fallen back and
//       given their fallback; prints members=<n> and dropped=<branch> <why> lines; exit 3
//       (waiting=…) while an earlier batch is unsettled
//   members <stamp>         the members taken, as JSON (land-candidate.mjs build's input)
//   built <stamp>           build's key=value lines on stdin, kept; prints sha=, tier=, merged=<n>
//   note <stamp> key=value… fields set in the batch's file (state, sha, base, run, …)
//   lead <stamp>            the batch's file as key=value lines (member=<branch> <tip> <pr>)
//   settle <stamp> land | fallback <why> | gate <code>   the outcome, from the batch's file
//   landed <stamp> <ref>    whether the batch's sha, or a member's tip, is on REF: then
//       writes `land` for those (landed=1), else landed=0 and exit 1
//   amend <stamp> [branch] key=value…   fields added to a written outcome (or a member's)
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { withLock } from "../backlog/lock.mjs";
import { batchWindow, loadConfig } from "./config.mjs";
import { isMain } from "./is-main.mjs";
import { batchOutcome } from "./land-candidate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * @typedef {{ branch: string, tip: string, msg?: string, tier?: string, pr?: string,
 *   pid?: number, joinedAt: string }} Member
 * @typedef {{ stamp: string, opensAt: string, takenAt?: string, members: Member[] }} Window
 * @typedef {{ windows: Window[], fallen: string[] }} Queue
 * @typedef {{ branch: string, tip?: string, outcome: "land"|"fallback", why?: string, note?: string }} MemberOutcome
 * @typedef {{ stamp: string, sha?: string, run?: string, tier?: string, kind?: string, ranTier?: string,
 *   pending?: boolean, merged?: string[], members: MemberOutcome[], [k: string]: unknown }} Outcome
 * @typedef {{ branch: string, tip?: string, why: string, with?: string }} Dropped
 * @typedef {{ stamp: string, state: string, members: Member[], dropped: Dropped[], base?: string,
 *   sha?: string, tier?: string, merged?: string[], setAside?: Dropped[], run?: string, kind?: string,
 *   ranTier?: string, flakes?: string }} Lead
 */

/** How many fallen-back tips the queue keeps (the newest). */
const FALLEN_KEPT = 200;

/** The why a batch of one falls back with (land-batch.sh, land.sh). */
export const BATCH_OF_ONE = "a batch of one";

/** An empty queue. @returns {Queue} */
export const emptyQueue = () => ({ windows: [], fallen: [] });

/**
 * A queue's shape made whole (a missing or damaged file reads as empty; an older file's
 * alone records, RISA-1318, go).
 * @param {any} q
 * @returns {Queue}
 */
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
 * Join MEMBER to the open window: the newest, while no leader has taken it (landings
 * already waiting together). Else it opens the next, behind the batches in flight; with
 * none ahead it is first, and its leader takes it at once (no timed wait, RISA-1340). A
 * branch already queued is moved: its older entry goes.
 * @param {Queue} queue
 * @param {Omit<Member, "joinedAt"> & { joinedAt?: string }} member
 * @param {number} now ms
 * @returns {{ queue: Queue, window: Window, ahead: number }}
 */
export function join(queue, member, now) {
  const q = leave(whole(queue), member.branch);
  const entry = { ...member, joinedAt: member.joinedAt ?? new Date(now).toISOString() };
  const last = q.windows.at(-1);
  if (last && !last.takenAt) {
    const window = { ...last, members: [...last.members, entry] };
    return {
      queue: { ...q, windows: [...q.windows.slice(0, -1), window] },
      window,
      ahead: q.windows.length - 1,
    };
  }
  let stamp = stampOf(now);
  for (let n = 2; q.windows.some((w) => w.stamp === stamp); n++) stamp = `${stampOf(now)}-${n}`;
  const window = { stamp, opensAt: new Date(now).toISOString(), members: [entry] };
  return { queue: { ...q, windows: [...q.windows, window] }, window, ahead: q.windows.length };
}

/**
 * The queue with the window STAMP marked taken at NOW (a later join opens the next).
 * @param {Queue} queue
 * @param {string} stamp
 * @param {number} now ms
 * @returns {Queue}
 */
export function markTaken(queue, stamp, now) {
  const q = whole(queue);
  const at = new Date(now).toISOString();
  return {
    ...q,
    windows: q.windows.map((w) => (w.stamp === stamp && !w.takenAt ? { ...w, takenAt: at } : w)),
  };
}

/**
 * The members a close takes from the window STAMP (else the oldest), in join order: a
 * dead pid or a tip that moved is dropped, with why. Nothing while an earlier window has
 * no outcome (it is still in the queue): there is no timed wait.
 * @param {Queue} queue
 * @param {{ alive: (pid: number|undefined) => boolean, tipOf: (branch: string) => string|null|undefined,
 *   stamp?: string }} facts
 * @returns {{ stamp: string|null, members: Member[], dropped: { branch: string, why: string }[], waiting?: string }}
 */
export function closeTakes(queue, { alive, tipOf, stamp }) {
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

/** The why of a batch settled because every member's land is gone (goneOutcome). */
export const ALL_GONE = "every member's land is gone";

/**
 * The fallback outcome for the queue's oldest window when it is taken, has no outcome
 * (none written, or only a pending one) and nothing alive to write one: no live member
 * in the window or in its leader's state (LEAD, <stamp>.lead.json). Else null. A member
 * a close dropped keeps its own why.
 * @param {Queue} queue
 * @param {{ alive: (pid: number|undefined) => boolean, lead: Lead|null, outcome: Outcome|null }} facts
 * @returns {Outcome|null}
 */
export function goneOutcome(queue, { alive, lead, outcome }) {
  const w = whole(queue).windows[0];
  if (!w?.takenAt || (outcome && !outcome.pending)) return null;
  const leadOfW = lead?.stamp === w.stamp ? lead : null;
  if ([...w.members, ...(leadOfW?.members ?? [])].some((m) => alive(m.pid))) return null;
  if (leadOfW) return leadOutcome(leadOfW, { fallback: ALL_GONE });
  return {
    stamp: w.stamp,
    members: w.members.map((m) => ({ branch: m.branch, tip: m.tip, outcome: "fallback", why: ALL_GONE })),
  };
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
  if (!m && outcome.pending) return null;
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
  return {
    windows: q.windows.filter((w) => w.stamp !== outcome.stamp),
    fallen: [...q.fallen.filter((f) => !fell.includes(f)), ...fell].slice(-FALLEN_KEPT),
  };
}

/**
 * BRANCH's part of batch STAMP for `land --resume`: its outcome (`land`, `fallback`),
 * else `running` while another member is alive (it leads, or takes over), else `none`
 * (no outcome and nobody left to write one).
 * @param {{ outcome: Outcome|null, queue: Queue, lead: Lead|null, branch: string, stamp: string,
 *   alive: (pid: number|undefined) => boolean }} facts
 * @returns {"land"|"fallback"|"running"|"none"}
 */
export function resumeState({ outcome, queue, lead, branch, stamp, alive }) {
  const settled = outcomeFor(outcome, branch);
  if (settled) return settled.outcome;
  const w = whole(queue).windows.find((x) => x.stamp === stamp);
  const others = [...(w?.members ?? []), ...(lead?.members ?? [])].filter((m) => m.branch !== branch);
  return others.some((m) => alive(m.pid)) ? "running" : "none";
}

/**
 * The queue once a close took the window STAMP: the DROPPED members out of it, each
 * tip kept as fallen back (it lands alone next time).
 * @param {Queue} queue
 * @param {string} stamp
 * @param {Dropped[]} dropped
 * @returns {Queue}
 */
export function dropTaken(queue, stamp, dropped) {
  const q = whole(queue);
  const out = new Set(dropped.map((d) => d.branch));
  const fell = dropped.filter((d) => d.tip).map((d) => `${d.branch}@${d.tip}`);
  return {
    windows: q.windows.map((w) =>
      w.stamp === stamp ? { ...w, members: w.members.filter((m) => !out.has(m.branch)) } : w,
    ),
    fallen: [...q.fallen.filter((f) => !fell.includes(f)), ...fell].slice(-FALLEN_KEPT),
  };
}

/** A set-aside member's fallback: the member it conflicts with. @param {Dropped} s */
const setAsideWhy = (s) =>
  s.with
    ? `conflicts with ${s.with}`
    : s.why.startsWith("it conflicts")
      ? "conflicts with the batch so far"
      : s.why;

/**
 * The batch's outcome from its file. `land`: each merged member lands, a set-aside one
 * falls back naming the one it conflicts with. `fallback`: every member taken falls
 * back with WHY (a set-aside one with its own). A dropped one keeps its own why.
 * @param {Lead} lead
 * @param {{ land: true } | { fallback: string }} how
 * @returns {Outcome}
 */
export function leadOutcome(lead, how) {
  const tipOf = new Map(lead.members.map((m) => [m.branch, m.tip]));
  const aside = new Map((lead.setAside ?? []).map((s) => [s.branch, s]));
  const merged = new Set(lead.merged ?? []);
  /** @type {MemberOutcome[]} */
  const members = lead.members.map((m) => {
    const s = aside.get(m.branch);
    if (s) return { branch: m.branch, tip: m.tip, outcome: "fallback", why: setAsideWhy(s) };
    if ("land" in how && merged.has(m.branch)) return { branch: m.branch, tip: m.tip, outcome: "land" };
    const why = "fallback" in how ? how.fallback : "it wasn't in the candidate";
    return { branch: m.branch, tip: tipOf.get(m.branch), outcome: "fallback", why };
  });
  for (const d of lead.dropped ?? [])
    members.push({ branch: d.branch, tip: d.tip, outcome: "fallback", why: d.why });
  /** @type {Outcome} */
  const outcome = { stamp: lead.stamp, members };
  if ("land" in how) {
    Object.assign(outcome, {
      sha: lead.sha,
      run: lead.run,
      tier: lead.tier,
      kind: lead.kind,
      ranTier: lead.ranTier,
      merged: lead.merged ?? [],
    });
  }
  return outcome;
}

/**
 * The outcome once the batch's sha, or some merged member's tip, is on the trunk
 * (ON says which commits are): those land, the rest fall back; null when none is.
 * @param {Lead} lead
 * @param {(sha: string) => boolean} on
 * @returns {Outcome|null}
 */
export function landedOutcome(lead, on) {
  if (lead.sha && on(lead.sha)) return leadOutcome(lead, { land: true });
  const tips = new Map(lead.members.map((m) => [m.branch, m.tip]));
  const there = (lead.merged ?? []).filter((b) => tips.get(b) && on(/** @type {string} */ (tips.get(b))));
  if (!there.length) return null;
  const o = leadOutcome({ ...lead, merged: there, sha: undefined }, { land: true });
  o.members = o.members.map((m) =>
    m.outcome === "fallback" && m.why === "it wasn't in the candidate"
      ? { ...m, why: `the trunk holds ${there.join(", ")} but not the batch's candidate` }
      : m,
  );
  return o;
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

const leadFile = (/** @type {string} */ dir, /** @type {string} */ stamp) =>
  joinPath(dir, `${stamp}.lead.json`);

/** The batch's file (the leader's state), or null. @param {string} dir @param {string} stamp @returns {Lead|null} */
export const readLead = (dir, stamp) => readJson(leadFile(dir, stamp));

/** Write the batch's file. @param {string} dir @param {Lead} lead */
export const writeLead = (dir, lead) => writeJson(leadFile(dir, lead.stamp), lead);

/** Write a pending outcome: only the members a close dropped. @param {string} dir @param {Outcome} outcome */
export const writePending = (dir, outcome) =>
  writeJson(joinPath(dir, `${outcome.stamp}.json`), { ...outcome, pending: true });

/**
 * The queue once its oldest window, if every member's land is gone, is settled as a
 * fallback (goneOutcome): that outcome written to DIR. Call it under the queue's lock.
 * @param {string} dir
 * @param {Queue} queue
 * @param {(pid: number|undefined) => boolean} isAlive
 * @returns {Queue}
 */
function settleGone(dir, queue, isAlive) {
  const stamp = queue.windows[0]?.stamp;
  if (!stamp) return queue;
  const facts = { alive: isAlive, lead: readLead(dir, stamp), outcome: readOutcome(dir, stamp) };
  const outcome = goneOutcome(queue, facts);
  if (!outcome) return queue;
  writeJson(joinPath(dir, `${stamp}.json`), outcome);
  return recordOutcome(queue, outcome);
}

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

/**
 * Wait for BRANCH's turn or outcome: "lead", "land <stamp>" or "fallback <why>". It
 * reads before it first sleeps, so a landing with no batch ahead leads at once.
 * @param {string} dir
 * @param {string} branch
 * @param {{ stamp?: string, pollMs?: number }} [opts]
 */
export async function waitFor(dir, branch, { stamp, pollMs = 15_000 } = {}) {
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
    const head = queue.windows[0];
    const ahead = head && head.stamp !== w.stamp && head.takenAt ? head.stamp : null;
    if (
      ahead &&
      goneOutcome(queue, { alive, lead: readLead(dir, ahead), outcome: readOutcome(dir, ahead) })
    ) {
      // Every land in the batch ahead is gone: settle it, under the lock (RISA-1363).
      updateQueue(dir, (q) => ({ queue: settleGone(dir, q, alive), result: undefined }));
      continue;
    }
    const first = head?.stamp === w.stamp;
    if (first && leaderOf(w.members, alive)?.branch === branch) return "lead";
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
    if (batchWindow(loadConfig().config) === null) {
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
    const r = updateQueue(dir, (q) => {
      const j = join(q, member, Date.now());
      return { queue: j.queue, result: j };
    });
    console.log(`stamp=${r.window.stamp}\nopensAt=${r.window.opensAt}\nahead=${r.ahead}`);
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
  } else if (cmd === "eligible") {
    const [branch, ...pairs] = rest;
    const f = fieldsOf(pairs);
    const { config } = loadConfig();
    const on = (/** @type {string|undefined} */ v) => Boolean(v) && v !== "0";
    const landing = {
      branch,
      tip: f.tip,
      path: f.path,
      force: on(f.force),
      fixes: on(f.fixes),
      unsynced: on(f.unsynced),
      throwaway: on(f.throwaway),
    };
    const prefix = config.branches?.prefixes?.prd ?? "prd/";
    const ok = batchWindow(config) !== null && eligible(landing, readQueue(dir), prefix);
    console.log(`eligible=${ok ? 1 : 0}`);
    process.exit(ok ? 0 : 1);
  } else if (cmd === "outcome") {
    const [stamp, branch] = rest;
    if (!stamp) throw new Error("outcome <stamp> [branch]");
    const o = readOutcome(dir, stamp);
    if (branch && !outcomeFor(o, branch)) {
      const queue = readQueue(dir);
      const lead = readLead(dir, stamp);
      console.log(`outcome=${resumeState({ outcome: o, queue, lead, branch, stamp, alive })}`);
      process.exit(1);
    }
    if (!o) process.exit(1);
    if (branch) {
      const m = /** @type {NonNullable<ReturnType<typeof outcomeFor>>} */ (outcomeFor(o, branch));
      const note = (o.members ?? []).find((x) => x.branch === branch)?.note;
      console.log(`outcome=${m.outcome}\nwhy=${m.outcome === "fallback" ? m.why : ""}\nnote=${note ?? ""}`);
    } else {
      for (const k of ["stamp", "sha", "run", "tier", "kind", "ranTier", "sync", "flakes"])
        if (o[k] !== undefined) console.log(`${k}=${o[k]}`);
      if (o.merged) console.log(`merged=${o.merged.join(" ")}`);
      for (const m of o.members ?? [])
        console.log(`member=${m.branch} ${m.outcome}${m.why ? ` ${m.why}` : ""}`);
    }
  } else if (LEAD_VERBS[cmd]) {
    await LEAD_VERBS[cmd](dir, rest);
  } else {
    console.error(
      `land-batch: join | wait | leave | eligible | outcome | ${Object.keys(LEAD_VERBS).join(" | ")}`,
    );
    process.exit(2);
  }
}

/** git in the main checkout: { code, out }. @param {string[]} args */
function gitMain(args) {
  const r = spawnSync("git", ["-C", mainCheckout(), ...args], { encoding: "utf8", stdio: "pipe" });
  return { code: r.status ?? 1, out: (r.stdout ?? "").trim() };
}

/** The batch's file, or exit 2 naming it. @param {string} dir @param {string|undefined} stamp */
function leadOrDie(dir, stamp) {
  const lead = stamp ? readLead(dir, stamp) : null;
  if (!lead) {
    console.error(`land-batch: batch ${stamp ?? "?"} has no batch file in ${dir}`);
    process.exit(2);
  }
  return lead;
}

/** @type {Record<string, (dir: string, args: string[]) => void | Promise<void>>} */
const LEAD_VERBS = {
  take(dir, [stamp]) {
    if (!stamp) throw new Error("take <stamp>");
    const tipOf = (/** @type {string} */ b) => {
      const r = gitMain(["rev-parse", "--verify", "--quiet", `refs/heads/${b}`]);
      return r.code === 0 ? r.out : null;
    };
    const taken = updateQueue(dir, (held) => {
      const q = settleGone(dir, held, alive);
      const t = closeTakes(q, { alive, tipOf, stamp });
      if (t.waiting) return { queue: q, result: t };
      const w = q.windows.find((x) => x.stamp === stamp);
      const dropped = t.dropped.map((d) => ({
        ...d,
        tip: w?.members.find((m) => m.branch === d.branch)?.tip,
      }));
      return { queue: dropTaken(markTaken(q, stamp, Date.now()), stamp, dropped), result: { ...t, dropped } };
    });
    if (taken.waiting) {
      console.log(`waiting=${taken.waiting}`);
      process.exit(3);
    }
    /** @type {Lead} */
    const lead = { stamp, state: "taken", members: taken.members, dropped: taken.dropped };
    writeLead(dir, lead);
    writePending(dir, leadOutcome({ ...lead, members: [] }, { fallback: "" }));
    console.log(`members=${taken.members.length}`);
    for (const d of taken.dropped) console.log(`dropped=${d.branch} ${d.why}`);
  },
  members(dir, [stamp]) {
    console.log(JSON.stringify(leadOrDie(dir, stamp).members));
  },
  built(dir, [stamp]) {
    const lead = leadOrDie(dir, stamp);
    /** @type {string[]} */
    const merged = [];
    /** @type {Dropped[]} */
    const setAside = [];
    for (const line of readFileSync(0, "utf8").split("\n")) {
      const i = line.indexOf("=");
      if (i < 1) continue;
      const [k, v] = [line.slice(0, i), line.slice(i + 1)];
      if (k === "merged") merged.push(v);
      else if (k === "setAside") {
        const [branch, w, ...why] = v.split("\t");
        setAside.push({ branch, why: why.join("\t"), ...(w ? { with: w } : {}) });
      } else if (k === "sha" || k === "tier") lead[k] = v;
    }
    writeLead(dir, { ...lead, state: "built", merged, setAside });
    console.log(`sha=${lead.sha ?? ""}\ntier=${lead.tier ?? ""}\nmerged=${merged.length}`);
  },
  note(dir, [stamp, ...pairs]) {
    const lead = leadOrDie(dir, stamp);
    writeLead(dir, { ...lead, ...fieldsOf(pairs) });
  },
  lead(dir, [stamp]) {
    const lead = leadOrDie(dir, stamp);
    for (const k of /** @type {const} */ ([
      "state",
      "base",
      "sha",
      "tier",
      "run",
      "kind",
      "ranTier",
      "flakes",
    ]))
      console.log(`${k}=${lead[k] ?? ""}`);
    const prOf = new Map(lead.members.map((m) => [m.branch, m]));
    for (const b of lead.merged ?? []) {
      const m = prOf.get(b);
      console.log(`member=${b} ${m?.tip ?? ""} ${m?.pr ?? ""}`);
    }
  },
  settle(dir, [stamp, how, ...why]) {
    const lead = leadOrDie(dir, stamp);
    /** @type {Outcome} */
    let outcome;
    if (how === "land") outcome = leadOutcome(lead, { land: true });
    else if (how === "gate") {
      const r = batchOutcome({ gateCode: Number(why[0]), merged: lead.merged ?? [] });
      outcome = leadOutcome(lead, r.outcome === "land" ? { land: true } : { fallback: r.why });
    } else if (how === "fallback")
      outcome = leadOutcome(lead, { fallback: why.join(" ") || "the batch fell back" });
    else throw new Error("settle <stamp> land | fallback <why> | gate <code>");
    writeOutcome(dir, outcome);
    for (const m of outcome.members)
      console.log(`member=${m.branch} ${m.outcome}${m.why ? ` ${m.why}` : ""}`);
  },
  landed(dir, [stamp, ref]) {
    if (!stamp || !ref) throw new Error("landed <stamp> <ref>");
    const written = readOutcome(dir, stamp);
    if (written && !written.pending) {
      const any = written.members.some((m) => m.outcome === "land");
      console.log(`landed=${any ? 1 : 0}`);
      process.exit(any ? 0 : 1);
    }
    const lead = readLead(dir, stamp);
    const on = (/** @type {string} */ sha) => gitMain(["merge-base", "--is-ancestor", sha, ref]).code === 0;
    const outcome = lead ? landedOutcome(lead, on) : null;
    if (!outcome) {
      console.log("landed=0");
      process.exit(1);
    }
    writeOutcome(dir, outcome);
    console.log("landed=1");
  },
  amend(dir, [stamp, ...rest]) {
    const outcome = stamp ? readOutcome(dir, stamp) : null;
    if (!outcome) throw new Error(`batch ${stamp ?? "?"} has no outcome to amend`);
    const branch = rest[0] && !rest[0].includes("=") ? rest.shift() : undefined;
    const f = fieldsOf(rest);
    const next = branch
      ? { ...outcome, members: outcome.members.map((m) => (m.branch === branch ? { ...m, ...f } : m)) }
      : { ...outcome, ...f };
    writeJson(joinPath(dir, `${stamp}.json`), next);
  },
};

if (isMain(import.meta.url))
  main().catch((e) => {
    console.error(`land-batch: ${e instanceof Error ? e.message : e}`);
    process.exit(2);
  });
