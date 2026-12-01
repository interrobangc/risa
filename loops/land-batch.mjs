// The landing queue: the PRD landings that share one CI run (a batch) when the project
// sets land.batchWindow. One JSON file, <dir>/queue.json, holds
//
//   windows  the batches not yet settled, oldest first, each { stamp, opensAt,
//            closesAt, members }: a member is { branch, tip, msg, tier, pr, pid,
//            joinedAt }, in join order
//   fallen   `branch@tip` of each member a batch fell back on: that tip lands alone
//            next time (a new tip of the branch may batch again)
//   alone    { branch: when } for each branch whose last batch fell back as a batch of
//            one (RISA-1318): its next landing skips the window once, whatever its tip
//            (a sync moves it), and lands alone through the gate; a landing that gets
//            through clears it, and it expires after ALONE_MS. Absent when empty.
//
// and each settled batch's outcome is <dir>/<stamp>.json: { stamp, sha?, run?, tier?,
// members: [{ branch, tip, outcome: "land"|"fallback", why? }] }. Writing an outcome
// drops its window from the queue. The dir is RISA_BATCH_DIR, else the main checkout's
// .loops/.batch. Queue writes run under the backlog lock module's lock (<dir>/queue.lock)
// and are atomic (a temp file renamed in).
//
// The rules are pure: eligible, join, windowState, closeTakes, leaderOf, leave,
// outcomeFor, resumeState, recordOutcome, admit and clearAlone; the file layer and the
// CLI only call them.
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
//   node land-batch.mjs eligible <branch> tip=… path=… [force=1 fixes=1 unsynced=1 throwaway=1]
//       eligible=1 (exit 0) when the config sets land.batchWindow and the landing may
//       join (eligible), else eligible=0 and exit 1 (land.sh's fork); a refusal for the
//       branch's alone record spends it (admit)
//   node land-batch.mjs clear <branch>            drops its alone record (land.sh, once
//       a landing gets through); cleared=1|0
//   node land-batch.mjs outcome <stamp> [branch]  the outcome as key=value lines (stamp,
//       sha, run, tier, kind, ranTier, sync, flakes, merged=<branches, space-separated>,
//       member=…; with a branch, that member's: outcome=, why=, note=); exit 1 when
//       none is written (with a branch, after outcome=running|none: resumeState)
//
// The leader's verbs (land-batch.sh lead): its state is <dir>/<stamp>.lead.json (the
// batch's file: { stamp, state, base, members, dropped, sha, tier, merged, setAside,
// run, kind, ranTier, flakes }), and until it settles, the members a close dropped
// have their fallback in a pending outcome (`pending: true`, naming only them).
//   take <stamp>            the closed window's members (closeTakes), the dropped ones
//       left out of its window, kept as fallen back and given their fallback; prints
//       members=<n> and dropped=<branch> <why> lines; exit 3 (waiting=…) when the
//       window can't close yet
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
 * @typedef {{ stamp: string, opensAt: string, closesAt: string, members: Member[] }} Window
 * @typedef {{ windows: Window[], fallen: string[], alone?: Record<string, string> }} Queue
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

/** How long a batch of one's alone record lasts: about a day. */
export const ALONE_MS = 24 * 60 * 60_000;

/** The why a batch of one falls back with (land-batch.sh, land.sh). */
export const BATCH_OF_ONE = "a batch of one";

/** An empty queue. @returns {Queue} */
export const emptyQueue = () => ({ windows: [], fallen: [] });

/** ALONE as a queue field: absent when it holds nothing. @param {Record<string, string>} alone */
const aloneField = (alone) => (Object.keys(alone).length ? { alone } : {});

/** A queue's shape made whole (a missing or damaged file reads as empty). @param {any} q @returns {Queue} */
const whole = (q) => {
  const a = q?.alone;
  const alone = a && typeof a === "object" && !Array.isArray(a) ? a : {};
  return {
    windows: Array.isArray(q?.windows) ? q.windows : [],
    fallen: Array.isArray(q?.fallen) ? q.fallen : [],
    ...aloneField(alone),
  };
};

/**
 * Whether BRANCH's last batch fell back as a batch of one, within ALONE_MS of NOW.
 * @param {Queue} queue
 * @param {string|undefined} branch
 * @param {number} now ms
 */
export function aloneNext(queue, branch, now) {
  const at = branch === undefined ? undefined : whole(queue).alone?.[branch];
  const ms = at === undefined ? NaN : Date.parse(at);
  return Number.isFinite(ms) && now - ms < ALONE_MS;
}

/**
 * The queue without BRANCH's alone record (and with every expired one gone at NOW).
 * @param {Queue} queue
 * @param {string} branch
 * @param {number} now ms
 * @returns {Queue}
 */
export function clearAlone(queue, branch, now) {
  const q = whole(queue);
  const alone = Object.fromEntries(
    Object.entries(q.alone ?? {}).filter(([b]) => b !== branch && aloneNext(q, b, now)),
  );
  return { windows: q.windows, fallen: q.fallen, ...aloneField(alone) };
}

/**
 * Whether a landing may join a batch: a `prd/` branch on the PR path, not forced,
 * not landing fixes, synced, not a throwaway, not a tip a batch fell back on, and not a
 * branch whose last batch fell back as a batch of one (aloneNext; admit spends that).
 * @param {{ branch?: string, tip?: string, path?: string, force?: boolean, fixes?: boolean,
 *   unsynced?: boolean, throwaway?: boolean }} landing
 * @param {Queue} [queue]
 * @param {string} [prdPrefix] the PRD branches' prefix (branches.prefixes.prd)
 * @param {number} [now] ms
 */
export function eligible(landing, queue = emptyQueue(), prdPrefix = "prd/", now = Date.now()) {
  const { branch, tip, path, force, fixes, unsynced, throwaway } = landing;
  if (!branch || !tip || !branch.startsWith(prdPrefix) || path !== "pr") return false;
  if (force || fixes || unsynced || throwaway) return false;
  if (aloneNext(queue, branch, now)) return false;
  return !whole(queue).fallen.includes(`${branch}@${tip}`);
}

/**
 * eligible, spending the branch's alone record when that is what refuses it: this run
 * lands alone through the gate, and the next one may join a window again.
 * @param {Parameters<typeof eligible>[0]} landing
 * @param {Queue} queue
 * @param {string} prdPrefix
 * @param {number} now ms
 * @returns {{ eligible: boolean, queue: Queue, spent: boolean }}
 */
export function admit(landing, queue, prdPrefix, now) {
  const ok = eligible(landing, queue, prdPrefix, now);
  const branch = landing.branch;
  if (ok || !branch || !aloneNext(queue, branch, now)) return { eligible: ok, queue, spent: false };
  const without = clearAlone(queue, branch, now);
  return eligible(landing, without, prdPrefix, now)
    ? { eligible: false, queue: without, spent: true }
    : { eligible: false, queue, spent: false };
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
  if (!m && outcome.pending) return null;
  if (!m) return { outcome: "fallback", why: `batch ${outcome.stamp}'s outcome doesn't name ${branch}` };
  if (m.outcome === "land") return { outcome: "land", stamp: outcome.stamp };
  return { outcome: "fallback", why: m.why || `batch ${outcome.stamp} fell back` };
}

/**
 * The queue once OUTCOME is written at NOW: its window gone, each member it fell back on
 * kept as fallen back (that tip lands alone next time), each one that fell back as a
 * batch of one kept as alone (its branch lands alone next time, whatever its tip), and
 * each one that landed out of alone.
 * @param {Queue} queue
 * @param {Outcome} outcome
 * @param {number} [now] ms
 * @returns {Queue}
 */
export function recordOutcome(queue, outcome, now = Date.now()) {
  const q = whole(queue);
  const members = outcome.members ?? [];
  const fell = members.filter((m) => m.outcome !== "land" && m.tip).map((m) => `${m.branch}@${m.tip}`);
  const fallen = [...q.fallen.filter((f) => !fell.includes(f)), ...fell].slice(-FALLEN_KEPT);
  let next = {
    windows: q.windows.filter((w) => w.stamp !== outcome.stamp),
    fallen,
    ...aloneField(q.alone ?? {}),
  };
  for (const m of members) if (m.outcome === "land") next = clearAlone(next, m.branch, now);
  const one = members.filter((m) => m.outcome === "fallback" && m.why === BATCH_OF_ONE);
  if (!one.length) return next;
  const stamp = new Date(now).toISOString();
  return { ...next, alone: { ...next.alone, ...Object.fromEntries(one.map((m) => [m.branch, stamp])) } };
}

/**
 * BRANCH's part of batch STAMP for `land --resume`: its outcome (`land`, `fallback`),
 * else `running` while the window is open or another member is alive (it leads, or
 * takes over), else `none` (no outcome and nobody left to write one).
 * @param {{ outcome: Outcome|null, queue: Queue, lead: Lead|null, branch: string, stamp: string,
 *   now: number, alive: (pid: number|undefined) => boolean }} facts
 * @returns {"land"|"fallback"|"running"|"none"}
 */
export function resumeState({ outcome, queue, lead, branch, stamp, now, alive }) {
  const settled = outcomeFor(outcome, branch);
  if (settled) return settled.outcome;
  const w = whole(queue).windows.find((x) => x.stamp === stamp);
  if (w && now < Date.parse(w.closesAt)) return "running";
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
    const now = Date.now();
    let ok = false;
    if (batchWindow(config) !== null) {
      ok = eligible(landing, readQueue(dir), prefix, now);
      // Its last batch was a batch of one: this run lands alone, and spends the record.
      if (!ok && aloneNext(readQueue(dir), branch, now))
        updateQueue(dir, (q) => {
          const r = admit(landing, q, prefix, now);
          return { queue: r.queue, result: undefined };
        });
    }
    console.log(`eligible=${ok ? 1 : 0}`);
    process.exit(ok ? 0 : 1);
  } else if (cmd === "clear") {
    const [branch] = rest;
    if (!branch) throw new Error("clear <branch>");
    const now = Date.now();
    const had = aloneNext(readQueue(dir), branch, now);
    if (had) updateQueue(dir, (q) => ({ queue: clearAlone(q, branch, now), result: undefined }));
    console.log(`cleared=${had ? 1 : 0}`);
  } else if (cmd === "outcome") {
    const [stamp, branch] = rest;
    if (!stamp) throw new Error("outcome <stamp> [branch]");
    const o = readOutcome(dir, stamp);
    if (branch && !outcomeFor(o, branch)) {
      const queue = readQueue(dir);
      const lead = readLead(dir, stamp);
      console.log(
        `outcome=${resumeState({ outcome: o, queue, lead, branch, stamp, now: Date.now(), alive })}`,
      );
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
      `land-batch: join | wait | leave | eligible | clear | outcome | ${Object.keys(LEAD_VERBS).join(" | ")}`,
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
    const taken = updateQueue(dir, (q) => {
      const t = closeTakes(q, { alive, tipOf, stamp, now: Date.now() });
      if (t.waiting) return { queue: q, result: t };
      const w = q.windows.find((x) => x.stamp === stamp);
      const dropped = t.dropped.map((d) => ({
        ...d,
        tip: w?.members.find((m) => m.branch === d.branch)?.tip,
      }));
      return { queue: dropTaken(q, stamp, dropped), result: { ...t, dropped } };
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
