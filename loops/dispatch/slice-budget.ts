// The slice budget (RISA-1279): how many slices may run on this machine at once.
// Checks, not slices, are a machine's binding cost, so the budget comes from its
// check leases: the check slots (RISA_CHECK_SLOTS, else 2, as lease.sh reads them)
// times 3, or RISA_MAX_SLICES when it is a positive whole number. The PRD cap
// (dispatch --cap) counts PRDs and stays as it is; this counts slices.
//
// A live slice is a slice worktree (.loops/<topic>-<n> on a slice branch ending
// <topic>/<n>) whose headless session (record slice-<topic>-<n>) is live and not
// ended, or that a live session's subagent works in and hasn't stopped in (its
// heartbeat, heartbeat.mjs). Every repo the machine config names counts, and the
// repo at --main (the caller's) always does. A slice worktree whose session
// record outlived its session (ended, or its process gone: a merged slice whose
// record was never ended, RISA-2378) never counts; it is named as stale, so the
// wait line can say which to end. A slice that has handed off and waits for its merge
// (RISA-2380: its final hand-off is in, slice-handoff.mjs readHandoff, and its session's
// own heartbeat is stopped, with no call or background work out but its own dev server,
// RISA-2400, or its mail wait, RISA-2577, and no wake since) is
// finished, not live: it holds no slot. One handed off and at work again (a fix after
// review) is live.
//
// RISA-2722: a slot is held only by a slice that is still to land. A slice whose branch tip is
// merged into its PRD branch (a second parent of a merge on prd/<topic>'s first-parent line;
// isMergedSlice, the reader the watch shares, RISA-2577) holds none, whatever its session does,
// and is named as stale; a merge git couldn't read is named too, never swallowed. A subagent's heartbeat that never
// stopped (the subagent killed, its session alive) holds none once quiet: nothing in the background
// but its dev server or mail wait, and no event for RISA_SLICE_QUIET_MIN minutes (30). A call's start
// is its last event, so one foreground call running past the bound frees the slot too (RISA-2781).
// Each holder carries its
// age (since its session or subagent started), so the wait line names how long each has held.
//
// new.sh waits, before a new slice's worktree, a restart or a --continue start, while the live
// slices reach the budget, re-counting on each poll; so does `prompt slice --continue` (a subagent
// re-spawn). Each poll is a claim (--claim, RISA-2779): under a lock in the slot-queue folder it
// reads the budget and, with a slot free, writes a claim file that holds the slot until the
// start is up (new.sh releases it on exit) or its bound passes, so of the waiters racing for
// one freed slot exactly one takes it. A slice already holding a slot (live, or claimed) keeps
// it and never counts twice. RISA_LOAD_GATE=off or RISA_LEASES=off is
// off (never full), as for the load gate; a reading that fails is never full.
//
//   node slice-budget.ts [--main M]           "<full|ok|off> <count> <budget> <stale> <holders>"
//                                             (<stale>: the stale worktrees, comma-joined, or -;
//                                             <holders>: each live slice as name(age), or -)
//   node slice-budget.ts [--main M] --say     one line for people (status)
//   node slice-budget.ts [--main M] --json    the whole reading
//   node slice-budget.ts [--main M] --claim S --state D [--hold SECS]
//                                             the plain line, its state the claim's (held, ok, full)
//   node slice-budget.ts --release S --state D   S's claim given back
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isMain } from "../is-main.mjs";
import { heartbeatDirOf, readHeartbeats } from "../heartbeat.mjs";
import { loadMachineConfig } from "../machine.mjs";
import { isLive, parseEtime, readRecords } from "../sessions.mjs";
import { isHeadless } from "../sessions/slice-session.ts";
import { readHandoff } from "../slice-handoff.mjs";
import { readBranchMerged } from "../sessions/slice-merged.ts";

/** Slices per check slot. */
export const SLICES_PER_CHECK = 3;
/** The check slots when RISA_CHECK_SLOTS sets none (lease.sh's default). */
export const DEFAULT_CHECK_SLOTS = 2;

const whole = (s: string | undefined) =>
  s !== undefined && /^\s*\d+\s*$/.test(s) && Number(s) > 0 ? Number(s) : null;

/** The machine's slice budget. Pure. */
export function sliceBudget(env: Record<string, string | undefined> = {}): {
  budget: number;
  slots: number;
  from: "RISA_MAX_SLICES" | "check slots";
} {
  const slots = whole(env.RISA_CHECK_SLOTS) ?? DEFAULT_CHECK_SLOTS;
  const set = whole(env.RISA_MAX_SLICES);
  return set !== null
    ? { budget: set, slots, from: "RISA_MAX_SLICES" }
    : { budget: slots * SLICES_PER_CHECK, slots, from: "check slots" };
}

/** Whether a session's subagent is still at work: not stopped, or a call started since. */
const working = (h: { stoppedAt?: string | null; running?: Record<string, unknown> | null }) =>
  !h.stoppedAt || Object.keys(h.running ?? {}).length > 0;

type Beat = {
  session: string;
  agent?: string | null;
  worktree?: string | null;
  firstAt?: string | null;
  lastStart?: string | null;
  lastEnd?: string | null;
  stoppedAt?: string | null;
  busyAt?: string | null;
  running?: Record<string, unknown> | null;
  background?: Record<string, unknown> | null;
};

/** How long an unstopped subagent with nothing out may go without an event and still hold a slot. */
export const QUIET_MS = 30 * 60_000;

/** A heartbeat's last event (ms), or null with none recorded. */
function lastEvent(h: Beat) {
  const times = [h.busyAt, h.lastStart, h.lastEnd, h.stoppedAt, h.firstAt]
    .concat(Object.values(h.running ?? {}).map((r) => (r as { at?: string } | null)?.at))
    .map((t) => (typeof t === "string" ? Date.parse(t) : NaN))
    .filter((t) => !Number.isNaN(t));
  return times.length ? Math.max(...times) : null;
}

/**
 * Whether a subagent's heartbeat that never stopped has gone quiet (RISA-2722): nothing in the
 * background and no event within QUIET (a subagent killed mid-turn never writes its stop).
 */
const quiet = (h: Beat, now: number, quietMs: number) => {
  if (Object.values(h.background ?? {}).some((e) => !isDevServer(e) && !isMailWait(e))) return false;
  const last = lastEvent(h);
  return last !== null && now - last > quietMs;
};

/** A step of a command that only sets up: a cd, or an env assignment's export. */
const SETUP = /^(cd|export)\s/;
/**
 * The session's own dev server (`risa serve`, or `pnpm prd serve`), bare or in a job, never
 * its stop. In a job only the command right after the job's first bare `--` counts (RISA-2406).
 */
const SERVE = /^(?:risa\s+job\s+run(?:\s+(?!--(?:\s|$))\S+)*\s+--\s+)?(?:risa|pnpm\s+prd)\s+serve(?:\s|$)/;
/**
 * Where a command splits into steps, each its own command (RISA-2406): `&&`, `||`, `;`, a
 * newline, a pipe and a background `&`, never the `&` of a redirect (`2>&1`, `&>`).
 */
const STEP = /&&|\|\||\|&?|;|\n|(?<![<>])&(?!>)/;

/**
 * Whether a background entry is the session's own dev server, as the heartbeat records its
 * Bash command (RISA-2400): every step a cd or the serve, and one the serve. Pure.
 */
export function isDevServer(entry: unknown) {
  const command = (entry as { command?: unknown } | null)?.command;
  if (typeof command !== "string") return false;
  const steps = command
    .split(STEP)
    .map((s) => s.trim())
    .filter(Boolean);
  const serves = steps.filter((s) => SERVE.test(s) && !/\s--stop\b/.test(s));
  return serves.length > 0 && steps.every((s) => serves.includes(s) || SETUP.test(s));
}

/** The session's mail wait (`risa messages --wait`, or `pnpm prd messages --wait`), bare. */
const MAIL = /^(?:risa|pnpm\s+prd)\s+messages(?:\s+\S+)*\s+--wait(?:\s|$)/;

/**
 * Whether a background entry is the session's mail wait, which the headless brief keeps
 * running after the hand-off (RISA-2577): every step a set-up or the wait, and one the wait.
 * A job wait, or any other command, is work. Pure.
 */
export function isMailWait(entry: unknown) {
  const command = (entry as { command?: unknown } | null)?.command;
  if (typeof command !== "string") return false;
  const steps = command
    .split(STEP)
    .map((s) => s.trim())
    .filter(Boolean);
  const waits = steps.filter((s) => MAIL.test(s));
  return waits.length === 1 && steps.every((s) => waits.includes(s) || SETUP.test(s));
}

/**
 * Whether a session's own heartbeat is idle: its turn stopped, nothing out but its own dev
 * server (a stack slice's runs in the background, RISA-2400) or its mail wait (RISA-2577),
 * no wake since.
 */
const idle = (h: Beat) =>
  !working(h) &&
  Object.values(h.background ?? {}).every((e) => isDevServer(e) || isMailWait(e)) &&
  !(h.busyAt && Date.parse(h.busyAt) > Date.parse(h.stoppedAt as string));

type SliceArgs = {
  slices: string[];
  records: { name: string; record: Record<string, any>; live: boolean }[];
  heartbeats: Beat[];
  handedOff?: string[];
  merged?: string[];
  now?: number;
  quietMs?: number;
};

/**
 * The live slices of one repo, each with when its holder started (ms, or null), by worktree
 * name. Pure; arguments as liveSlices.
 */
export function sliceHolders({
  slices,
  records,
  heartbeats,
  handedOff = [],
  merged = [],
  now = Date.now(),
  quietMs = QUIET_MS,
}: SliceArgs): { name: string; since: number | null }[] {
  const byName = new Map(records.map((r) => [r.name, r]));
  const done = new Set(handedOff);
  const landed = new Set(merged);
  const out: { name: string; since: number | null }[] = [];
  for (const name of slices) {
    if (landed.has(name)) continue;
    const rec = byName.get(`slice-${name}`);
    if (rec && isHeadless(rec.record) && rec.live && !rec.record.ended) {
      const own = heartbeats.find((h) => h.session === rec.name && !h.agent);
      if (!(done.has(name) && own && idle(own))) out.push({ name, since: at(rec.record.started) });
      continue;
    }
    const agents = heartbeats.filter(
      (h) => h.agent && h.worktree === name && working(h) && !quiet(h, now, quietMs),
    );
    if (agents.length) {
      const starts = agents.map((h) => at(h.firstAt)).filter((t): t is number => t !== null);
      out.push({ name, since: starts.length ? Math.min(...starts) : null });
    }
  }
  return out;
}

const at = (t: unknown) => {
  const ms = typeof t === "string" ? Date.parse(t) : NaN;
  return Number.isNaN(ms) ? null : ms;
};

/**
 * The live slices of one repo, by worktree name. Pure.
 * `slices`: the repo's slice worktrees; `records`: its session records, each with whether it
 * is live; `heartbeats`: the live sessions' heartbeat records; `handedOff`: the slices whose
 * final hand-off is in (a headless one among them whose session is idle is finished);
 * `merged`: the slices whose branch has landed on its PRD branch (none holds a slot).
 */
export function liveSlices(args: SliceArgs): string[] {
  return sliceHolders(args).map((h) => h.name);
}

/**
 * The stale slices of one repo, by worktree name: a merged slice, or a slice worktree with a
 * session record that outlived its session (ended or dead), and no working subagent (a finished
 * slice isn't stale). Pure; arguments as liveSlices.
 */
export function staleSlices(args: SliceArgs): string[] {
  const live = new Set(liveSlices(args));
  const byName = new Map(args.records.map((r) => [r.name, r]));
  const landed = new Set(args.merged ?? []);
  return args.slices.filter((name) => {
    if (landed.has(name)) return true;
    const rec = byName.get(`slice-${name}`);
    // A finished slice (handed off, its session idle and up) isn't stale: it waits for its merge.
    return !live.has(name) && rec !== undefined && !(isHeadless(rec.record) && rec.live && !rec.record.ended);
  });
}

/** An age for people: 45s, 14m, 3h. Pure. */
export function sayAge(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
}

/** The full reading. Pure. */
export function budgetState(count: number | null, env: Record<string, string | undefined> = {}) {
  const b = sliceBudget(env);
  const off = env.RISA_LOAD_GATE === "off" || env.RISA_LEASES === "off";
  const state = off ? "off" : count === null ? "unread" : count >= b.budget ? "full" : "ok";
  return { state, count, ...b };
}

/** One line for people. Pure. */
export function sayBudget(s: ReturnType<typeof budgetState>) {
  const why =
    s.from === "RISA_MAX_SLICES" ? "RISA_MAX_SLICES" : `${s.slots} check slots x ${SLICES_PER_CHECK}`;
  if (s.state === "off") return `slice budget: off (${s.budget}, ${why})`;
  if (s.count === null) return `slice budget: can't count the live slices (budget ${s.budget}, ${why})`;
  return `slice budget: ${s.count} of ${s.budget} live slices (${why})${
    s.state === "full" ? ": FULL, new slices wait" : ""
  }`;
}

/** The stale records skipped, for people, or "" with none. Pure. */
export function sayStale(stale: string[]) {
  return stale.length
    ? `skipped ${stale.length} stale slice record(s) with no live session (end them with risa rm): ${stale.join(", ")}`
    : "";
}

/** The slices whose merge git couldn't read (each counted not merged), for people, or "". Pure. */
export function sayUnread(unread: { slice: string; error: string }[]) {
  return unread
    .map((u) => `couldn't read whether ${basename(u.slice)} is merged (counted not merged): ${u.error}`)
    .join("\n");
}

/** The slice branch a worktree has checked out, from its .git file, or null. */
function branchOf(dir: string) {
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(dir, ".git"), "utf8"));
    if (!m) return null;
    const gitdir = isAbsolute(m[1].trim()) ? m[1].trim() : resolve(dir, m[1].trim());
    const head = /^ref:\s*refs\/heads\/(.+)$/m.exec(readFileSync(join(gitdir, "HEAD"), "utf8"));
    return head ? head[1].trim() : null;
  } catch {
    return null;
  }
}

/** A repo's slice worktrees: .loops/<topic>-<n> on a branch ending <topic>/<n>. */
export function sliceWorktrees(loops: string) {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(loops, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of entries) {
    const m = /^(.+)-(\d+)$/.exec(d.name);
    if (!m || !d.isDirectory() || d.name.startsWith(".")) continue;
    if (branchOf(join(loops, d.name))?.endsWith(`/${m[1]}/${m[2]}`)) out.push(d.name);
  }
  return out;
}

/**
 * Whether a slice's branch is merged into its topic's prd branch (RISA-2577), by the reading
 * the watch shares (sessions/slice-merged.ts). The prd branch is the one `.loops/<topic>`
 * checks out, else `prd/<topic>`. `error`: git's failure, when it couldn't be read (then not
 * merged, so the slice may count live, and the reading names it).
 */
export function isMergedSlice(loops: string, name: string): { merged: boolean; error: string | null } {
  const m = /^(.+)-(\d+)$/.exec(name);
  if (!m) return { merged: false, error: null };
  const prd = branchOf(join(loops, m[1])) ?? `prd/${m[1]}`;
  return readBranchMerged(join(loops, name), prd);
}

/** Every process's start time (ms), by pid, from one ps. */
function startTimes(now = Date.now()) {
  const out: Map<number, number> = new Map();
  const text = execFileSync("ps", ["-A", "-o", "pid=", "-o", "stat=", "-o", "etime="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  for (const line of text.split("\n")) {
    const [pid, stat, etime] = line.trim().split(/\s+/);
    const secs = parseEtime(etime ?? "");
    if (pid && stat && !stat.startsWith("Z") && secs !== null) out.set(Number(pid), now - secs * 1000);
  }
  return out;
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** The repos counted: the machine config's, and MAIN. */
export function reposOf(main: string | null, env = process.env) {
  let repos: string[] = [];
  try {
    repos = (loadMachineConfig({ env })?.repos ?? []).map((r) => r.path);
  } catch {
    /* a broken machine config: this repo alone */
  }
  return [...new Set([...(main ? [main] : []), ...repos].map(real))].filter((p) => existsSync(p));
}

/** The live slices across REPOS, each "<repo>/.loops/<name>". */
export function countLiveSlices(repos: string[], opts: { now?: number } = {}) {
  return readSlices(repos, opts).live;
}

/** RISA_SLICE_QUIET_MIN as ms, else QUIET_MS. */
const quietOf = (env: Record<string, string | undefined>) => {
  const m = whole(env.RISA_SLICE_QUIET_MIN);
  return m === null ? QUIET_MS : m * 60_000;
};

/**
 * The live and the stale slices across REPOS, each "<repo>/.loops/<name>", and the live ones'
 * holders with their start (ms, or null).
 */
export function readSlices(
  repos: string[],
  { now = Date.now(), env = process.env }: { now?: number; env?: Record<string, string | undefined> } = {},
) {
  const procs = startTimes(now);
  const out: string[] = [];
  const stale: string[] = [];
  const unread: { slice: string; error: string }[] = [];
  const holders: { path: string; since: number | null }[] = [];
  for (const main of repos) {
    const loops = join(main, ".loops");
    const slices = sliceWorktrees(loops);
    if (!slices.length) continue;
    const merged = slices.filter((name) => {
      const r = isMergedSlice(loops, name);
      if (r.error) unread.push({ slice: join(loops, name), error: r.error });
      return r.merged;
    });
    const sessionsDir = join(loops, ".sessions");
    const records = readRecords(sessionsDir).map(({ name, record }) => {
      const started = record?.pid ? procs.get(Number(record.pid)) : undefined;
      return {
        name,
        record,
        live: Boolean(isLive(record, started === undefined ? null : { startedMs: started }, now)),
      };
    });
    const handedOff = slices.filter((name) => {
      const m = /^(.+)-(\d+)$/.exec(name);
      return m !== null && readHandoff(main, m[1], m[2])?.final === true;
    });
    const live: Map<number, string> = new Map();
    for (const r of records) if (r.live) live.set(Number(r.record.pid), r.name);
    const heartbeats = readHeartbeats(heartbeatDirOf(sessionsDir), (s, pid) => live.get(pid) === s);
    const args = { slices, records, heartbeats, handedOff, merged, now, quietMs: quietOf(env) };
    for (const h of sliceHolders(args)) {
      out.push(join(loops, h.name));
      holders.push({ path: join(loops, h.name), since: h.since });
    }
    for (const name of staleSlices(args)) stale.push(join(loops, name));
  }
  return { live: out, stale, holders, unread };
}

/** The reading on this machine for the repo at MAIN. */
export function readSliceBudget(main: string | null, env = process.env, now = Date.now()) {
  let count = null;
  let slices: string[] = [];
  let stale: string[] = [];
  let unread: { slice: string; error: string }[] = [];
  let holders: { path: string; since: number | null }[] = [];
  try {
    ({ live: slices, stale, holders, unread } = readSlices(reposOf(main, env), { now, env }));
    count = slices.length;
  } catch {
    /* unread: never full */
  }
  const held = holders.map(
    (h) => `${basename(h.path)}${h.since === null ? "" : `(${sayAge(now - h.since)})`}`,
  );
  return { ...budgetState(count, env), slices, stale, held, unread };
}

/** How long a claim holds a slot when its taker names no other bound (RISA-2779). */
export const CLAIM_MS = 15 * 60_000;

/** A start's claim on a slot: its slice worktree's path, when it was taken and for how long (ms). */
export type Claim = { path: string; at: number; ms: number };

/** A slice worktree's path with its folder resolved, as the holders name it (it may not exist yet). */
export const slicePath = (p: string) => join(real(dirname(p)), basename(p));

/**
 * Whether SLICE may take a slot (RISA-2779): "held" when it is a holder or has a claim in force
 * (a restart keeps its slot and never counts twice), else "ok" below the budget and "full" at
 * it. `count`: the slots taken, holders and claims in force together, each slice once. Pure.
 */
export function claimState({
  held,
  claims,
  slice,
  budget,
  now = Date.now(),
}: {
  held: string[];
  claims: Claim[];
  slice: string;
  budget: number;
  now?: number;
}): { state: "held" | "ok" | "full"; count: number } {
  const taken = new Set([...held, ...claims.filter((c) => now - c.at < c.ms).map((c) => c.path)]);
  if (taken.has(slice)) return { state: "held", count: taken.size };
  return { state: taken.size >= budget ? "full" : "ok", count: taken.size };
}

const claimsDir = (dir: string) => join(dir, ".claims");
const claimFile = (dir: string, slice: string) =>
  join(
    claimsDir(dir),
    `${basename(slice)}-${createHash("sha1").update(slice).digest("hex").slice(0, 12)}.json`,
  );

/** The claims under DIR, an expired or unreadable one removed. */
export function readClaims(dir: string, now = Date.now()): Claim[] {
  const out: Claim[] = [];
  let names: string[];
  try {
    names = readdirSync(claimsDir(dir));
  } catch (e) {
    // No claims folder yet: no claims. Any other failure is raised: read as none, the budget
    // would under-count and a start go past it.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return out;
    throw e;
  }
  for (const name of names) {
    const file = join(claimsDir(dir), name);
    try {
      const c = JSON.parse(readFileSync(file, "utf8"));
      if (typeof c.path === "string" && Number.isFinite(c.at) && Number.isFinite(c.ms) && now - c.at < c.ms) {
        out.push({ path: c.path, at: c.at, ms: c.ms });
        continue;
      }
      console.error(`slice-budget.ts: removed the expired or malformed claim ${file}`);
    } catch (e) {
      console.error(`slice-budget.ts: removed the unreadable claim ${file}: ${(e as Error).message}`);
    }
    rmSync(file, { force: true });
  }
  return out;
}

/** SLICE's claim under DIR given back (its session is up, or its start ended). */
export function releaseClaim(dir: string, slice: string) {
  rmSync(claimFile(dir, slicePath(slice)), { force: true });
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Whether a lock file's taker is gone (its pid dead) or it is older than STALE ms. */
function staleLock(lock: string, staleMs: number) {
  try {
    const pid = Number(readFileSync(lock, "utf8").trim());
    if (Date.now() - statSync(lock).mtimeMs > staleMs) return true;
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * FN run under DIR's slot lock (`.claim.lock`, made with O_EXCL, so of racing takers exactly
 * one has it; RISA-2779). A lock whose taker died, or older than two minutes, is taken over.
 * Throws when the lock stays taken past WAIT ms.
 */
export function withSlotLock<T>(dir: string, fn: () => T, { waitMs = 60_000, staleMs = 120_000 } = {}): T {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, ".claim.lock");
  const t0 = Date.now();
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      writeSync(fd, `${process.pid}\n`);
      closeSync(fd);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if (staleLock(lock, staleMs)) rmSync(lock, { force: true });
    else if (Date.now() - t0 > waitMs) throw new Error(`the slot lock ${lock} stayed taken past ${waitMs}ms`);
    else pause(25 + Math.floor((process.pid % 7) * 5));
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/**
 * SLICE's claim on a slot, atomic among racing starts (RISA-2779): under DIR's lock, READ the
 * budget (state and holders' paths), then take a claim when the slice holds one already or a
 * slot is free. A full budget takes none: the start keeps waiting. An off or unread budget
 * (never full) takes none either. `holdMs`: how long the claim holds without a release.
 */
export function claimSlot(
  dir: string,
  slice: string,
  read: () => { state: string; budget: number; held: string[] },
  { now = () => Date.now(), holdMs = CLAIM_MS }: { now?: () => number; holdMs?: number } = {},
) {
  const path = slicePath(slice);
  return withSlotLock(dir, () => {
    const r = read();
    const claims = readClaims(dir, now());
    if (r.state !== "ok" && r.state !== "full")
      return { state: r.state, count: null, budget: r.budget, claims };
    const c = claimState({ held: r.held.map(slicePath), claims, slice: path, budget: r.budget, now: now() });
    if (c.state !== "full") {
      mkdirSync(claimsDir(dir), { recursive: true });
      writeFileSync(claimFile(dir, path), JSON.stringify({ path, at: now(), ms: holdMs }));
    }
    return { ...c, budget: r.budget, claims };
  });
}

/**
 * A start's wait for a slot (RISA-2779; `prompt slice --continue`, a subagent re-spawn): CLAIM
 * (claimSlot's reading) each POLL ms until it isn't full, or WAIT ms have passed, SAYing a line
 * as the wait starts and as it ends. Returns the last claim's state, "full" for a start that
 * gave up and goes ahead with no claim.
 */
export function waitForSlot(
  claim: () => { state: string; count: number | null; budget: number },
  {
    name,
    waitMs,
    pollMs,
    say,
    sleep = pause,
    now = () => Date.now(),
  }: {
    name: string;
    waitMs: number;
    pollMs: number;
    say: (line: string) => void;
    sleep?: (ms: number) => unknown;
    now?: () => number;
  },
) {
  const t0 = now();
  let waiting = false;
  for (;;) {
    const c = claim();
    const waited = Math.round((now() - t0) / 1000);
    if (c.state !== "full") {
      if (waiting)
        say(`A slice slot came free (${c.count} of ${c.budget}) after ${waited}s: starting ${name}.`);
      return { state: c.state, waited };
    }
    if (!waiting) {
      say(
        `The machine runs ${c.count} live slices (budget ${c.budget}): waiting up to ${Math.round(waitMs / 1000)}s for a slot before ${name} (RISA_SLICE_WAIT)…`,
      );
      waiting = true;
    }
    if (now() - t0 >= waitMs) {
      say(
        `Gave up waiting for a slice slot after ${waited}s (still ${c.count} of ${c.budget}): starting ${name} with no claim.`,
      );
      return { state: c.state, waited };
    }
    sleep(pollMs);
  }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  let main = null;
  let mode = "";
  let claim: string | null = null;
  let release: string | null = null;
  let state: string | null = null;
  let hold = CLAIM_MS;
  let wait: number | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--main") main = args[++i] ?? null;
    else if (args[i] === "--say" || args[i] === "--json") mode = args[i];
    else if (args[i] === "--claim") claim = args[++i] ?? null;
    else if (args[i] === "--release") release = args[++i] ?? null;
    else if (args[i] === "--state") state = args[++i] ?? null;
    else if (args[i] === "--hold" && whole(args[i + 1])) hold = Number(args[++i]) * 1000;
    else if (args[i] === "--wait" && /^\d+$/.test(args[i + 1] ?? "")) wait = Number(args[++i]) * 1000;
    else {
      console.error(
        `slice-budget.ts: unknown argument ${args[i]} (--main M, --say, --json, --claim S --state D [--hold SECS] [--wait SECS], --release S --state D)`,
      );
      process.exit(2);
    }
  }
  if ((claim || release) && !state) {
    console.error("slice-budget.ts: --claim and --release need --state <folder>");
    process.exit(2);
  }
  if (release && state) {
    releaseClaim(state, release);
    process.exit(0);
  }
  if (!main) {
    try {
      main = dirname(
        execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim(),
      );
    } catch {
      main = null;
    }
  }
  let s = readSliceBudget(main);
  // A claim (RISA-2779): the line below with the claim's state ("held" or "ok" took a slot,
  // "full" took none) and count, the claims in force (their starts not up yet) named after the
  // holders as <name>(starting). A lock that stays taken says so on stderr; the line is then
  // the plain reading's, so a start never waits on the lock alone.
  if (claim && state) {
    const slice = claim;
    const folder = state;
    const claimOnce = () => {
      try {
        const c = claimSlot(
          folder,
          slice,
          () => {
            s = readSliceBudget(main);
            return { state: s.state, budget: s.budget, held: s.slices };
          },
          { holdMs: hold },
        );
        const live = new Set(s.slices.map(slicePath));
        const starting = c.claims
          .filter((x) => !live.has(x.path) && x.path !== slicePath(slice))
          .map((x) => `${basename(x.path)}(starting)`);
        s = { ...s, state: c.state, count: c.count ?? s.count, held: [...s.held, ...starting] };
      } catch (e) {
        console.error(
          `slice-budget.ts: no claim for ${basename(slice)}, starting without one: ${(e as Error).message}`,
        );
        s = { ...s, state: "unclaimed" };
      }
      return s;
    };
    // --wait: the whole wait here, its lines on stderr (a prompt's stdout is the prompt).
    if (wait !== null) {
      const poll = whole(process.env.RISA_LOAD_POLL) ?? 15;
      waitForSlot(claimOnce, {
        name: `slice ${basename(slice)}`,
        waitMs: wait,
        pollMs: poll * 1000,
        say: (line) => console.error(line),
      });
    } else claimOnce();
  }
  if (mode === "--json") console.log(JSON.stringify(s));
  else if (mode === "--say")
    console.log([sayBudget(s), sayStale(s.stale), sayUnread(s.unread)].filter(Boolean).join("\n"));
  // The plain line new.sh reads: state, count, budget, the stale records, then the live
  // slices by worktree name with their ages (its wait lines name the slices holding the slots). A
  // merge git couldn't read goes to stderr, never into the line.
  else {
    if (s.unread.length) console.error(sayUnread(s.unread));
    console.log(
      `${s.state} ${s.count ?? "-"} ${s.budget} ${s.stale.join(",") || "-"} ${s.held.join(",") || "-"}`,
    );
  }
}
