// How many slices may run on this machine at once, and which hold a slot now (RISA-1279). Pure: every answer
// is from values handed in; slot-facts.ts gathers them, and slice-budget.ts is the command.
//
// The budget: checks, not slices, are a machine's binding cost, so it comes from its check leases: the check
// slots (RISA_CHECK_SLOTS, else 2, as lease.sh reads them) times 3, or RISA_MAX_SLICES when it is a positive
// whole number. RISA_LOAD_GATE=off or RISA_LEASES=off is off (never full); a reading that fails is never full.
//
// A live slice holds a slot: its headless session is live and not ended, or a live session's subagent works in
// it. None of these does:
//   - one whose branch is merged into its PRD branch, whatever its session does (RISA-2722), and one whose
//     record outlived its session (RISA-2378): both are named as stale;
//   - one that handed off, its session idle: nothing out but its own dev server (RISA-2400) or its mail wait
//     (RISA-2577), and no wake since. At work again (a fix after review), it is live (RISA-2380);
//   - a subagent that never stopped but went quiet: nothing in the background and no event for
//     RISA_SLICE_QUIET_MIN minutes, 30 by default (RISA-2722). A call's start is its last event, so one
//     foreground call past the bound frees the slot too (RISA-2781).
//
// A start's claim holds a slot until its slice is live (slice-claims.ts keeps it); a slice never counts twice.
import { recordOf } from "../build/door.ts";
import { readName } from "../roles/door.ts";
import { isHeadless } from "../sessions/door.ts";

/** Slices per check slot. */
export const SLICES_PER_CHECK = 3;
/** The check slots when RISA_CHECK_SLOTS sets none (lease.sh's default). */
export const DEFAULT_CHECK_SLOTS = 2;

/** S as a positive whole number, else null. */
export const whole = (s: string | undefined) =>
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

/** A session's or a subagent's heartbeat, what the count reads of it. */
export type Beat = {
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

/**
 * Whether heartbeat H, of a session that is up, is work in the slice worktree NAME: its own session's, not idle, or
 * an agent's in it, not stopped nor gone quiet. Pure.
 */
export const worksIn = (h: Beat, name: string, now: number, quietMs = QUIET_MS): boolean =>
  h.agent
    ? h.worktree === name && working(h) && !quiet(h, now, quietMs)
    : h.session === recordOf(name) && !isIdle(h);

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
    const rec = byName.get(recordOf(name));
    if (rec && isHeadless(rec.record) && rec.live && !rec.record.ended) {
      const own = heartbeats.find((h) => h.session === rec.name && !h.agent);
      if (!(done.has(name) && own && isIdle(own))) out.push({ name, since: at(rec.record.started) });
      continue;
    }
    const agents = heartbeats.filter((h) => h.agent && worksIn(h, name, now, quietMs));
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
    const rec = byName.get(recordOf(name));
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

/** RISA_SLICE_QUIET_MIN as ms, else QUIET_MS. Pure. */
export const quietOf = (env: Record<string, string | undefined>) => {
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
 * A start's claim on a slot: its slice worktree's path, its last sign of progress (ms) and how
 * long it holds past it; `since`, when it was first taken (ms; `at` when missing); `untilLive`
 * once its start has ended well.
 */
export type Claim = { path: string; at: number; ms: number; since?: number; untilLive?: boolean };

/**
 * Each slice's latest start (ms), by its worktree path as `slicePath` gives it: its session
 * record's `started` or its subagent's first heartbeat, live or ended.
 */
export type Starts = Record<string, number>;

/** Whether C is spent (RISA-2987): its slice started since C was first taken. Pure. */
export const spent = (c: Claim, starts: Starts = {}) => {
  const t = starts[c.path];
  return t !== undefined && t >= (c.since ?? c.at);
};

/**
 * Whether SLICE may take a slot (RISA-2779): "held" when it is a holder or has a claim in force
 * (a restart keeps its slot and never counts twice), else "ok" below the budget and "full" at
 * it. `count`: the slots taken, holders and claims in force together, each slice once; a claim
 * whose slice has started since it was taken (`starts`) counts none (RISA-2987). Pure.
 */
export function claimState({
  held,
  claims,
  slice,
  budget,
  starts = {},
  now = Date.now(),
}: {
  held: string[];
  claims: Claim[];
  slice: string;
  budget: number;
  starts?: Starts;
  now?: number;
}): { state: "held" | "ok" | "full"; count: number } {
  const inForce = claims.filter((c) => now - c.at < c.ms && !spent(c, starts));
  const taken = new Set([...held, ...inForce.map((c) => c.path)]);
  if (taken.has(slice)) return { state: "held", count: taken.size };
  return { state: taken.size >= budget ? "full" : "ok", count: taken.size };
}
