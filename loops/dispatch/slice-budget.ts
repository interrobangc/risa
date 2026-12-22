// The slice budget (RISA-1279): how many slices may run on this machine at once.
// Checks, not slices, are a machine's binding cost, so the budget comes from its
// check leases: the check slots (RISA_CHECK_SLOTS, else 2, as lease.sh reads them)
// times 3, or RISA_MAX_SLICES when it is a positive whole number. The PRD cap
// (dispatch --cap) counts PRDs and stays as it is; this counts slices.
//
// A live slice is a slice worktree (.loops/<topic>-<n> on a slice branch ending
// <topic>/<n>) whose headless session (record slice-<topic>-<n>) is live and not
// ended, or that a live session's subagent works in and hasn't stopped in (its
// heartbeat, heartbeat.ts). Every repo the machine config names counts, and the
// repo at --main (the caller's) always does. A slice worktree whose session
// record outlived its session (ended, or its process gone: a merged slice whose
// record was never ended, RISA-2378) never counts; it is named as stale, so the
// wait line can say which to end. A slice that has handed off and waits for its merge
// (RISA-2380: its final hand-off is in, slice-handoff.ts readHandoff, and its session's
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
// commands/new.sh waits, before a new slice's worktree, a restart or a --continue start, while the live
// slices reach the budget, re-counting on each poll; so does `prompt slice --continue` (a subagent
// re-spawn). Each poll is a claim (--claim, RISA-2779; slice-claims.ts): under a lock in the
// slot-queue folder it reads the budget and, with a slot free, writes a claim file that holds the
// slot until the slice is live or its start fails (RISA-2913), so of the waiters racing for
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
//                                             the plain line, its state the claim's (held, ok, full);
//                                             with --keep S too, a claim taken is handed on as below
//   node slice-budget.ts --release S --state D   S's claim given back (its start failed)
//   node slice-budget.ts --refresh S --state D   S's claim, if any, holds from now (progress)
//   node slice-budget.ts --keep S --state D      S's claim, if any, holds from now until S is live
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { heartbeatDirOf, readHeartbeats } from "../sessions/heartbeat.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { parseEtime } from "../shared/processes.ts";
import { readRecords, recordLive } from "../sessions/sessions.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import { isHeadless } from "../sessions/slice-session.ts";
import { readHandoff } from "../sessions/slice-handoff.ts";
import { readBranchMerged, worktreeHeads } from "../sessions/slice-merged.ts";
import {
  CLAIM_MS,
  claimSlot,
  real,
  refreshClaim,
  releaseClaim,
  slicePath,
  type Starts,
} from "./slice-claims.ts";
import { readName } from "../roles/door.ts";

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

/** The session's mail wait (`risa messages --wait`, or `pnpm prd messages --wait`), bare; or its one wait, `wait any`. */
const MAIL = /^(?:risa|pnpm\s+prd)\s+(?:messages(?:\s+\S+)*\s+--wait|wait\s+any)(?:\s|$)/;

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
export const isIdle = (h: Beat) =>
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
      if (!(done.has(name) && own && isIdle(own))) out.push({ name, since: at(rec.record.started) });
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
  } catch (e) {
    // fallback: no .git file (not a worktree) is no branch
    if (!["ENOENT", "EISDIR", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? ""))
      console.error(`slice-budget: reading ${dir}'s branch failed: ${(e as Error).message}`);
    return null;
  }
}

/** A repo's slice worktrees: .loops/<topic>-<n> on a branch ending <topic>/<n>. */
export function sliceWorktrees(loops: string) {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(loops, { withFileTypes: true });
  } catch (e) {
    // fallback: no .loops folder, no slice worktrees
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`slice-budget: listing ${loops} failed: ${(e as Error).message}`);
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
 * merged, so the slice may count live, and the reading names it). MERGES: readBranchMerged's;
 * HEADS: the repo's worktreeHeads.
 */
export function isMergedSlice(
  loops: string,
  name: string,
  merges?: Map<string, string>,
  heads?: Map<string, string>,
): { merged: boolean; error: string | null } {
  const m = /^(.+)-(\d+)$/.exec(name);
  if (!m) return { merged: false, error: null };
  const prd = branchOf(join(loops, m[1])) ?? `prd/${m[1]}`;
  return readBranchMerged(join(loops, name), prd, merges, heads?.get(join(loops, name)));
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

/** The repos counted: the machine config's, and MAIN. */
export function reposOf(main: string | null, env = process.env) {
  let repos: string[] = [];
  try {
    repos = (loadMachineConfig({ env })?.repos ?? []).map((r) => r.path);
  } catch (e) {
    // this repo alone
    console.error(`slice-budget: loading the machine config failed: ${(e as Error).message}`);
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
 * Each slice's latest start (ms) by worktree name, live or ended: its session record's
 * `started`, or a subagent's first heartbeat in it (a claim on it is spent once it started
 * since, RISA-2987). Pure; arguments as liveSlices.
 */
export function sliceStarts({ slices, records, heartbeats }: SliceArgs): Record<string, number> {
  const out: Record<string, number> = {};
  const later = (name: string, t: number | null) => {
    if (t !== null && !(out[name] >= t)) out[name] = t;
  };
  const names = new Set(slices);
  for (const r of records) {
    // A slice's worktree is its topic and number.
    const slice = readName(r.name);
    const worktree = slice?.kind === "slice" ? `${slice.topic}-${slice.n}` : "";
    if (names.has(worktree)) later(worktree, at(r.record?.started));
  }
  for (const h of heartbeats)
    if (h.agent && h.worktree && names.has(h.worktree)) later(h.worktree, at(h.firstAt));
  return out;
}

/**
 * The live and the stale slices across REPOS, each "<repo>/.loops/<name>", the live ones'
 * holders with their start (ms, or null), and each slice's latest start (`starts`).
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
  const starts: Starts = {};
  for (const main of repos) {
    const loops = join(main, ".loops");
    const slices = sliceWorktrees(loops);
    if (!slices.length) continue;
    const merges = new Map<string, string>();
    const heads = worktreeHeads(main);
    const merged = slices.filter((name) => {
      const r = isMergedSlice(loops, name, merges, heads);
      if (r.error) unread.push({ slice: join(loops, name), error: r.error });
      return r.merged;
    });
    const sessionsDir = join(loops, ".sessions");
    // The one ps table probes every pid (a moved headless session's daemon pid too, RISA-3340).
    const probe = (pid: number) => {
      const startedMs = procs.get(Number(pid));
      return startedMs === undefined
        ? { state: "gone" as const }
        : { state: "running" as const, proc: { startedMs } };
    };
    // Only what the count reads is probed (RISA-4066: probing each of a repo's thousand-odd
    // records, each live or gone one asking the daemon, was most of a slot claim's seconds): the
    // slices' own records, and the sessions with a heartbeat that counts, a slice's own or a
    // subagent's in a slice; an ended record is never live, so its heartbeats are never read.
    const all = readRecords(sessionsDir);
    const byName = new Map(all.map((r: { name: string; record: SessionRecord }) => [r.name, r.record]));
    const liveOf = new Map<string, boolean>();
    const isLive = (name: string) => {
      if (!liveOf.has(name)) liveOf.set(name, recordLive(byName.get(name), { now, probe }));
      return liveOf.get(name) as boolean;
    };
    const own = new Set(slices.map((name) => `slice-${name}`));
    const records = all
      .filter((r: { name: string }) => own.has(r.name))
      .map(({ name, record }: { name: string; record: SessionRecord }) => ({
        name,
        record,
        live: isLive(name),
      }));
    const handedOff = slices.filter((name) => {
      const m = /^(.+)-(\d+)$/.exec(name);
      return m !== null && readHandoff(main, m[1], m[2])?.final === true;
    });
    const names = new Set(slices);
    const open = (s: string) => {
      const r = byName.get(s);
      return r !== undefined && !r.ended && !!r.pid;
    };
    const heartbeats = readHeartbeats(heartbeatDirOf(sessionsDir), () => true, { sessions: open }).filter(
      (h: Beat & { pid?: unknown }) =>
        (own.has(h.session) || (h.agent && h.worktree && names.has(h.worktree))) &&
        Number(byName.get(h.session)?.pid) === h.pid &&
        isLive(h.session),
    );
    const args = { slices, records, heartbeats, handedOff, merged, now, quietMs: quietOf(env) };
    for (const h of sliceHolders(args)) {
      out.push(join(loops, h.name));
      holders.push({ path: join(loops, h.name), since: h.since });
    }
    for (const name of staleSlices(args)) stale.push(join(loops, name));
    for (const [name, t] of Object.entries(sliceStarts(args))) starts[join(loops, name)] = t;
  }
  return { live: out, stale, holders, unread, starts };
}

/** The reading on this machine for the repo at MAIN. */
export function readSliceBudget(main: string | null, env = process.env, now = Date.now()) {
  let count = null;
  let slices: string[] = [];
  let stale: string[] = [];
  let unread: { slice: string; error: string }[] = [];
  let holders: { path: string; since: number | null }[] = [];
  let starts: Starts = {};
  try {
    ({ live: slices, stale, holders, unread, starts } = readSlices(reposOf(main, env), { now, env }));
    count = slices.length;
  } catch (e) {
    // unread: never full
    console.error(`slice-budget: counting the live slices failed: ${(e as Error).message}`);
  }
  const held = holders.map(
    (h) => `${basename(h.path)}${h.since === null ? "" : `(${sayAge(now - h.since)})`}`,
  );
  return { ...budgetState(count, env), slices, stale, held, unread, starts };
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  let main = null;
  let mode = "";
  let claim: string | null = null;
  let release: string | null = null;
  let refresh: string | null = null;
  let untilLive = false;
  let state: string | null = null;
  let hold = CLAIM_MS;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--main") main = args[++i] ?? null;
    else if (args[i] === "--say" || args[i] === "--json") mode = args[i];
    else if (args[i] === "--claim") claim = args[++i] ?? null;
    else if (args[i] === "--release") release = args[++i] ?? null;
    else if (args[i] === "--refresh" || args[i] === "--keep") {
      untilLive = args[i] === "--keep";
      refresh = args[++i] ?? null;
    } else if (args[i] === "--state") state = args[++i] ?? null;
    else if (args[i] === "--hold" && whole(args[i + 1])) hold = Number(args[++i]) * 1000;
    else {
      console.error(
        `slice-budget.ts: unknown argument ${args[i]} (--main M, --say, --json, --claim S --state D [--hold SECS], --release|--refresh|--keep S --state D)`,
      );
      process.exit(2);
    }
  }
  if ((claim || release || refresh) && !state) {
    console.error("slice-budget.ts: --claim, --release, --refresh and --keep need --state <folder>");
    process.exit(2);
  }
  if (release && state) {
    releaseClaim(state, release);
    process.exit(0);
  }
  if (refresh && state && !claim) {
    refreshClaim(state, refresh, { untilLive });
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
    } catch (e) {
      // fallback: git exits 128 outside a repo
      if ((e as { status?: number }).status !== 128)
        console.error(`slice-budget: finding the main checkout failed: ${(e as Error).message}`);
      main = null;
    }
  }
  // A claim reads the budget once, under its lock (RISA-4066: a reading before it, thrown away,
  // doubled the claim's time); a claim that fails before its reading reads it then.
  let s: ReturnType<typeof readSliceBudget> | null = claim && state ? null : readSliceBudget(main);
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
            return { state: s.state, budget: s.budget, held: s.slices, starts: s.starts };
          },
          { holdMs: hold },
        );
        const r = s as ReturnType<typeof readSliceBudget>;
        const live = new Set(r.slices.map(slicePath));
        const starting = c.claims
          .filter((x) => !live.has(x.path) && x.path !== slicePath(slice))
          .map((x) => `${basename(x.path)}(starting)`);
        s = { ...r, state: c.state, count: c.count ?? r.count, held: [...r.held, ...starting] };
      } catch (e) {
        console.error(
          `slice-budget.ts: no claim for ${basename(slice)}, starting without one: ${(e as Error).message}`,
        );
        s = { ...(s ?? readSliceBudget(main)), state: "unclaimed" };
      }
    };
    claimOnce();
    // --claim with --keep: a claim taken is handed on in this one start (RISA-4573).
    if (refresh && (s as ReturnType<typeof readSliceBudget> | null)?.state !== "full")
      try {
        refreshClaim(folder, refresh, { untilLive });
      } catch (e) {
        console.error(
          `slice-budget.ts: couldn't hand on ${basename(refresh)}'s claim in ${folder}/.claims, which holds a slot until it expires: ${(e as Error).message}`,
        );
      }
  }
  if (!s) throw new Error("slice-budget.ts: no reading");
  if (mode === "--json") console.log(JSON.stringify(s));
  else if (mode === "--say")
    console.log([sayBudget(s), sayStale(s.stale), sayUnread(s.unread)].filter(Boolean).join("\n"));
  // The plain line commands/new.sh reads: state, count, budget, the stale records, then the live
  // slices by worktree name with their ages (its wait lines name the slices holding the slots). A
  // merge git couldn't read goes to stderr, never into the line.
  else {
    if (s.unread.length) console.error(sayUnread(s.unread));
    console.log(
      `${s.state} ${s.count ?? "-"} ${s.budget} ${s.stale.join(",") || "-"} ${s.held.join(",") || "-"}`,
    );
  }
}
