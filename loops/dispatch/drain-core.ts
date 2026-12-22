// The drain: how close the plan's limits are, and what the dispatcher does about it.
//
// drainDecision (pure) turns the usage reading (usage.mjs mergeReadings) into one of
//   normal    nothing held;
//   draining  a plan window at its drain line or more (RISA-1402: 98% of the 5-hour window,
//             99% of the weekly, on every plan; the machine config's `usage.drain` moves
//             either, machine.ts USAGE_LINES; RISA_USAGE_DRAIN, when set, is both):
//             no start, plan or reopen (`dispatch --resume` doesn't override it),
//             and a new slice worktree is refused (commands/new.sh slice runs `drain-core.ts check`);
//   limited   a plan window at its stop line or more (99.5% of either by default; the
//             machine config's `usage.stop`; RISA_USAGE_STOP, when set, is both), a reading showing overage
//             (a plan window at 100%: extra usage, if it's on, is being spent), or a session
//             stopped on a limit whose reset hasn't passed: as draining, and the tick ends
//             each managed session (marked stalled, error "limited"), except one running a
//             landing, which finishes first; a headless slice (kind `slice`: HEADLESS_KINDS)
//             and a side agent (kind `side`: JOB_KINDS, a job agent's session, in a tab
//             since RISA-1926 or headless) are ended as managed ones, though their records
//             aren't managed (its orchestrator restarts a slice; a side's job fails). Hand-opened sessions, and backlog and inbox
//             sessions (the kept kinds: keep-alive.ts), are never ended: one report names them. Nothing opens a claude while limited (no helper, keep-alive,
//             session request, rotation or `claude -p` probe: a probe would spend on extra
//             usage and succeed, so it can't show the limit has reset); resuming goes by the
//             reading's reset time. With a usable backup account (`backup`: account.ts
//             usableTarget), a window at the stop line under 100% is draining, not limited:
//             the automatic swap moves the work; a stall or overage still limits, and
//             so does the stop line for a session pinned to its folder (a swap never moves it);
// with the reset time. An unknown reading (none, or all over RISA_USAGE_STALE_MIN old)
// never drains: with a session live longer than that, it files one report per incident.
// RISA_USAGE_WATCH=off: always normal. The lines are read from the machine config at each
// call (drainSettings), so the dispatcher takes an edit at its next tick, with no restart.
// The allowance (`dispatch --allow <topic>`, .loops/.drain-allow, read every tick): while
// draining, that one topic still starts, plans, reopens, resumes and makes slice worktrees
// (drainHolds); at the stop (limited) it ends like the rest.
//
// sessionDrains (pure): each session's drain on its own account's readings (a reading's
// `account`, usage.mjs), so a session on another Claude config folder is drained, and ended
// when limited, on that account's numbers, not the dispatcher's; a Codex run (its reading under
// a `codex:` account, or its record's `cli: "codex"` with no reading) on Codex's (codexAccount).
// limitActions (pure): what a limited tick does to each live session (a headless slice or a
// side agent, headless or in a tab, ended as a managed one).
// swapActions (pure): what a tick does after an account swap (account.ts's state file names
// one): each managed prd/plan session still on the old account (its live pid's reading names
// neither the current account nor its expected one, nor Codex's: a swap never moves a Codex
// run) holds the tick as draining; past RISA_SWAP_GRACE_MIN
// (15) after the swap each is ended (a landing first finishes), marked stalled with error
// "swap", which the resume (resume-decision.ts) takes as reset at once; a headless slice
// (slice-<topic>-<n>) is held and ended as one, its expected account its prd-<topic>'s;
// backlog, inbox, side and hand-opened ones on the old account are named in one report per
// swap, never ended.
// landingUnder (pure): whether a session runs a landing (landing/land.sh, or a landing journal's pid,
// among its descendants).
//
//   node drain-core.ts [--json]   the drain state, from the readings (RISA_USAGE_DIR), and the
//                             lines ("drain lines 5h 98%, 7d 99%; stop lines 5h 99.5%, 7d 99.5%")
//   node drain-core.ts check [<topic> [<allow-file>]]
//                             commands/new.sh slice's gate: exit 3 with the reason while draining (unless
//                             TOPIC is the allowance in ALLOW-FILE) or limited; else 0 (and 0 on
//                             any error: watching never hurts the work)
import { timeOf } from "../shared/time-of.ts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { span } from "../asks/asks.ts";
import { toolCmd } from "../config/config.ts";
import { claudeAccount, claudeState } from "../config/host.ts";
import { isMain } from "../shared/is-main.mjs";
import { COORDINATOR_KIND, KEPT_KINDS, TENDER_KIND } from "./keep-alive.ts";
import { loadMachineConfig, usageLinesOf } from "../config/machine.ts";
import {
  clock,
  codexAccount,
  isCodexAccount,
  mergeReadings,
  readUsage,
  stallHolds,
  staleMsOf,
  usageDirOf,
} from "../cost/usage.ts";
import { topicOfName } from "../roles/door.ts";

/** Sessions' reading files as usage.ts reads them. */
type Readings = Parameters<typeof mergeReadings>[0];

/** A session sent TERM this long ago and still live is sent KILL (as `end` does). */
export const END_WAIT_MS = 10_000;
/** The stall error the dispatcher's own stop writes. */
export const LIMITED_ERROR = "limited";
/** The stall error an account swap's end writes (swapActions): resumed at once, on the new account. */
export const SWAP_ERROR = "swap";
/** How long after a swap the sessions still on the old account have to hand off, in minutes. */
export const SWAP_GRACE_MIN = 15;

/** The unmanaged kinds that still run headless (a slice of a PRD): no managed record, but the drain ends them. */
export const HEADLESS_KINDS = ["slice"];
/**
 * The job agents' kinds (a side agent, `risa job agent`): no managed record, headless or in
 * a tab (RISA-1926), but the drain ends them as it ends a headless slice.
 */
export const JOB_KINDS = ["side"];
/** The unmanaged kinds the drain ends: the headless ones and the job agents'. */
const ENDED_KINDS = [...HEADLESS_KINDS, ...JOB_KINDS];

/** A session's kind: its record's, else its name's prefix. */
const kindOf = (s: { name: string; kind?: string }) => s.kind ?? s.name.replace(/-.*$/, "");

const percentOf = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v && Number.isFinite(n) && n > 0 ? n : d;
};

/**
 * A plan's name by its key: the account's rate-limit tier (`.claude.json`
 * `oauthAccount.organizationRateLimitTier`), else its organization type. A key with no
 * entry is named from the key itself (planLabel), so a new tier reads as a plan. The lines no longer follow the plan (RISA-1402): every plan drains and
 * stops at the same lines (drainSettings).
 */
export const PLAN_LABELS: Record<string, string> = {
  default_claude_max_20x: "Max 20x",
  default_claude_max_5x: "Max 5x",
  default_claude_pro: "Pro",
  claude_pro: "Pro",
  claude_max: "Max",
};

/**
 * A plan key's name: PLAN_LABELS', else the key without a leading `default_` and `claude_`,
 * `_` as spaces, first letter capitalised (`default_claude_ultra` is "Ultra"); the key when
 * nothing is left (RISA-1656).
 */
export function planLabel(key: string): string {
  if (Object.hasOwn(PLAN_LABELS, key)) return PLAN_LABELS[key];
  const words = key
    .replace(/^default_/, "")
    .replace(/^claude_/, "")
    .replace(/_/g, " ")
    .trim();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

/** An account's plan (planOf). */
export type Plan = { key: string; label: string };

/**
 * The lower drain line of the two windows (drainSettings' `drain`), now, whatever PLAN: what
 * fleet/state-accounts.ts takes its headroom from (it reads the machine config, as drainSettings).
 */
export const drainLineFor = (_plan?: Plan | null, env: Record<string, string | undefined> = process.env) =>
  drainSettings(env).drain;

/**
 * ACCOUNT's plan (a Claude config folder, absolute or `~/…`; null for Claude Code's
 * default), from its `.claude.json` (host.ts claudeState, with CLAUDE_CONFIG_DIR set to
 * the account, unset for the default one: a folder that is `~/.claude` is the default
 * account, so it reads `.claude.json` in ENV's HOME): the rate-limit tier, else the organization type.
 * Null when the file or both fields are missing.
 */
export function planOf(
  account: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): Plan | null {
  const built = { ...env };
  const dir = account?.startsWith("~/") ? join(env.HOME || homedir(), account.slice(2)) : account;
  if (dir) built.CLAUDE_CONFIG_DIR = dir;
  else delete built.CLAUDE_CONFIG_DIR;
  // The default account (claudeAccount's rule): its state file is .claude.json in ENV's HOME.
  if (claudeAccount(built) === null) delete built.CLAUDE_CONFIG_DIR;
  let o;
  try {
    o = JSON.parse(readFileSync(claudeState(built), "utf8"))?.oauthAccount;
  } catch {
    return null;
  }
  const key = [o?.organizationRateLimitTier, o?.organizationType].find((v) => typeof v === "string" && v);
  if (!key) return null;
  return { key, label: planLabel(key) };
}

/** A line per plan window, in percent. */
export type WindowLines = { fiveHour: number; weekly: number };
export type UsageLines = { drain: WindowLines; stop: WindowLines };

/**
 * The usage lines the machine config sets (`usage`: machine.ts usageLinesOf), read now, so
 * an edit counts at the next call; the defaults (machine.ts USAGE_LINES) with none, or with
 * one that doesn't load (`machine.ts check` names its problems). ENV names the file
 * (RISA_MACHINE_CONFIG, HOME) over the process's own.
 */
export function configuredLines(env: Record<string, string | undefined> = process.env): UsageLines {
  try {
    return usageLinesOf(loadMachineConfig({ env: { ...process.env, ...env } }));
  } catch {
    return usageLinesOf(null);
  }
}

/** "5h 98%, 7d 99%", or "98%" when both windows' lines are the same. */
const sayLines = (w: WindowLines) =>
  w.fiveHour === w.weekly ? `${w.fiveHour}%` : `5h ${w.fiveHour}%, 7d ${w.weekly}%`;

/**
 * The lines and the switch, from the environment and LINES (default: the machine config's,
 * read now: configuredLines). Each window has its own drain and stop line; RISA_USAGE_DRAIN
 * and RISA_USAGE_STOP, when set, are both windows' and win over the config. A drain line is
 * never above its window's stop line. `drain` and `stop` are the lower of the two windows'
 * (what a caller with one number reads); `lines` each window's; `line` names a line that isn't
 * the default ("RISA_USAGE_DRAIN: drain line 80%", "machine config: drain lines 5h 97%, 7d
 * 99%"), else null. The plan no longer moves the lines (RISA-1402): PLAN is ignored.
 */
export function drainSettings(
  env: Record<string, string | undefined> = process.env,
  _plan: Plan | null = null,
  lines: UsageLines = configuredLines(env),
) {
  const set = percentOf(env.RISA_USAGE_DRAIN, 0);
  const setStop = percentOf(env.RISA_USAGE_STOP, 0);
  const stop = {
    fiveHour: setStop || lines.stop.fiveHour,
    weekly: setStop || lines.stop.weekly,
  };
  const drain = {
    fiveHour: Math.min(set || lines.drain.fiveHour, stop.fiveHour),
    weekly: Math.min(set || lines.drain.weekly, stop.weekly),
  };
  const preset = usageLinesOf(null);
  const moved = (a: WindowLines, b: WindowLines) => a.fiveHour !== b.fiveHour || a.weekly !== b.weekly;
  const by = set
    ? "RISA_USAGE_DRAIN"
    : moved(drain, preset.drain) || moved(stop, preset.stop)
      ? setStop
        ? "RISA_USAGE_STOP"
        : "machine config"
      : null;
  const word = drain.fiveHour === drain.weekly ? "drain line" : "drain lines";
  return {
    drain: Math.min(drain.fiveHour, drain.weekly),
    stop: Math.min(stop.fiveHour, stop.weekly),
    lines: { drain, stop },
    off: env.RISA_USAGE_WATCH === "off",
    line: by && `${by}: ${word} ${sayLines(drain)}`,
  };
}

/** The topic name an allowance may hold (a registry topic: letters, digits, dashes). */
const TOPIC_RE = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/** Whether TEXT is a topic an allowance may name. */
export const allowableTopic = (text: string) => TOPIC_RE.test(text);

/** The stored allowance (`dispatch --allow`, .loops/.drain-allow): its topic, or null when none. */
export function readAllowance(file: string | null | undefined) {
  if (!file) return null;
  let text;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
  return allowableTopic(text) ? text : null;
}

export type Drain = {
  state: "normal" | "draining" | "limited";
  resetsAt: number | null;
  why: string;
  /** No current reading while a session has been live longer than staleMs (report it). */
  unknown: boolean;
  /** The topic let past the drain line (drainHolds), set only while draining. */
  allow?: string | null;
};

/**
 * Whether DRAIN holds TOPIC (no start, plan, reopen, resume or slice worktree): limited always;
 * draining unless TOPIC is its allowance. Pure.
 */
export function drainHolds(
  drain: Pick<Drain, "state"> & { allow?: string | null },
  topic: string | null | undefined,
) {
  if (drain.state === "limited") return true;
  if (drain.state !== "draining") return false;
  return !topic || drain.allow !== topic;
}

export type DrainOpts = {
  /** Both windows' lines, with `stop`. */
  drain: number;
  stop: number;
  /** Each window's (drainSettings'), over them. */
  lines?: UsageLines;
  off?: boolean;
  now: number;
  staleMs: number;
  sessions?: { live: boolean; startedMs?: number | null }[];
  timeZone?: string;
  /** The stored allowance (readAllowance): kept only while draining. */
  allow?: string | null;
  /** The drain line named (drainSettings' `line`), in the draining and normal whys. */
  line?: string | null;
  /** Another account is usable (account.ts usableTarget): the stop line drains. */
  backup?: boolean;
};

/** The drain state. Pure. */
export function drainDecision(
  usage: ReturnType<typeof mergeReadings>,
  {
    drain,
    stop,
    lines,
    off = false,
    now,
    staleMs,
    sessions = [],
    timeZone,
    allow = null,
    line = null,
    backup = false,
  }: DrainOpts,
): Drain {
  const normal = (why: string, unknown = false) => ({
    state: "normal" as const,
    resetsAt: null,
    why,
    unknown,
  });
  if (off) return normal("the usage watch is off (RISA_USAGE_WATCH=off)");
  // No "in 2h": the dispatcher logs an idle tick only when its lines change.
  const until = (t: number | null) => (t === null ? "reset unknown" : `until ${clock(t, now, timeZone)}`);
  // mergeReadings keeps only the stalls that still hold.
  const stalled = usage.stalled ?? [];
  if (stalled.length) {
    const resets = stalled.map((s) => s.resetsAt).filter((t) => t !== null);
    const resetsAt = resets.length ? Math.max(...resets) : (usage.resetsAt ?? null);
    return {
      state: "limited",
      resetsAt,
      why: `stopped on a limit: ${stalled.map((s) => s.session).join(", ")} (${until(resetsAt)})`,
      unknown: false,
    };
  }
  const plan: [string, { percent: number; resetsAt: number | null } | null][] = [
    ["5h", usage.fiveHour],
    ["7d", usage.sevenDay],
  ];
  /** The line of KIND for the window LABEL: its own (LINES), else the one for both. */
  const lineOf = (kind: "drain" | "stop", label: string) =>
    lines ? lines[kind][label === "5h" ? "fiveHour" : "weekly"] : kind === "drain" ? drain : stop;
  const over = (line: number | "drain" | "stop") =>
    plan.flatMap(([label, w]) =>
      w && w.percent >= (typeof line === "number" ? line : lineOf(line, label)) ? [{ label, ...w }] : [],
    );
  /** "the stop line 99.5%", or "the stop lines 5h 99.5%, 7d 99%" for windows on lines of their own. */
  const named = (kind: "drain" | "stop", ws: { label: string }[]) => {
    const at = [...new Set(ws.map((w) => lineOf(kind, w.label)))];
    return at.length === 1
      ? `the ${kind} line ${at[0]}%`
      : `the ${kind} lines ${ws.map((w) => `${w.label} ${lineOf(kind, w.label)}%`).join(", ")}`;
  };
  const say = (ws: { label: string; percent: number }[]) =>
    // To a tenth, down (99.5 at a 99.5% stop line, never 100 short of the limit).
    ws.map((w) => `${w.label} ${Math.floor(w.percent * 10 + 1e-9) / 10}%`).join(", ");
  const latest = (ws: { resetsAt: number | null }[]) => {
    const r = ws.map((w) => w.resetsAt).filter((t) => t !== null);
    return r.length ? Math.max(...r) : null;
  };
  const overage = over(100);
  if (overage.length) {
    const resetsAt = latest(overage);
    return {
      state: "limited",
      resetsAt,
      why: `over the plan limit (${say(overage)}): extra usage (${until(resetsAt)})`,
      unknown: false,
    };
  }
  const stopped = over("stop");
  if (stopped.length && backup) {
    const resetsAt = latest(stopped);
    return {
      state: "draining",
      resetsAt,
      why: `${say(stopped)}, at or over ${named("stop", stopped)}, a backup account usable: draining until the automatic swap (${until(resetsAt)})`,
      unknown: false,
      allow: null,
    };
  }
  if (stopped.length) {
    const resetsAt = latest(stopped);
    return {
      state: "limited",
      resetsAt,
      why:
        `${say(stopped)}, at or over ${named("stop", stopped)} (${until(resetsAt)})` +
        (allow ? `; the allowance for ${allow} ends here` : ""),
      unknown: false,
    };
  }
  const draining = over("drain");
  if (draining.length) {
    const resetsAt = latest(draining);
    return {
      state: "draining",
      resetsAt,
      why:
        `${say(draining)}, at or over ${line ?? named("drain", draining)} (${until(resetsAt)})` +
        (allow
          ? `; ${allow} is allowed past it (${toolCmd.prd} dispatch --allow), until ${named("stop", draining)}`
          : ""),
      unknown: false,
      allow,
    };
  }
  if (!usage.known) {
    const longLive = sessions.some(
      (s) => s.live && typeof s.startedMs === "number" && now - s.startedMs > staleMs,
    );
    return normal(`usage unknown (no reading in the last ${span(staleMs)}): not draining`, longLive);
  }
  return normal(line ? `under the drain line (${line})` : "under the drain line");
}

/**
 * SESSION's account: its reading's (`account`; a reading without one is Claude Code's
 * default, null, never FALLBACK), else FALLBACK (the dispatcher's own) when it has no reading. Pure.
 */
export function sessionAccount(readings: Readings, session: string, fallback: string | null) {
  const r = readings.find((x) => x && typeof x === "object" && String(x.session) === session);
  return r ? (r.account ?? null) : fallback;
}

/**
 * The account a session with no reading is judged by: Codex's (codexAccount(ENV)) for one whose
 * record runs on Codex (CLI `codex`), else ACCOUNT (the dispatcher's own). Pure but for ENV.
 */
export function fallbackAccount(
  cli: string | null | undefined,
  account: string | null,
  env: Record<string, string | undefined> = process.env,
) {
  return cli === "codex" ? codexAccount(env) : account;
}

/**
 * Each session's drain, from its own account's readings only. A session's account is its
 * reading's (`account`, absent for Claude Code's default); one with no reading takes ACCOUNT
 * (the dispatcher's own: host.ts claudeAccount), or Codex's for one CLIS names `codex` (its
 * record's `cli`: fallbackAccount). With PLANOF, each account's lines are
 * drainSettings' over ENV (the same on every plan since RISA-1402). Pure but for what PLANOF
 * and drainSettings read. READINGS: every session's (usage.ts readReadings); NAMES: the sessions.
 * BACKUP: whether a session on an account has a usable backup (drainDecision's `backup`): the
 * current one with a usable target, the one a swap left, for a session whose folder follows
 * the current account (a pinned one never moves).
 */
export function sessionDrains(
  readings: Readings,
  names: string[],
  {
    account = null,
    clis = {},
    planOf: planFor,
    env = {},
    backup: backupFor,
    ...opts
  }: Omit<DrainOpts, "backup"> & {
    account?: string | null;
    /** Each session's CLI, its record's `cli` (`claude` when absent). */
    clis?: Record<string, string | null | undefined>;
    planOf?: (account: string | null) => Plan | null;
    env?: Record<string, string | undefined>;
    backup?: (account: string | null, session: string) => boolean;
  },
): Record<string, Drain> {
  const byAccount = new Map<string, Drain>();
  const out: Record<string, Drain> = {};
  for (const name of names) {
    const a = sessionAccount(readings, name, fallbackAccount(clis[name], account, env));
    const backup = backupFor?.(a, name) === true;
    const key = JSON.stringify([a, backup]);
    let d = byAccount.get(key);
    if (!d) {
      const mine = readings.filter((r) => (r?.account ?? null) === a);
      // A Codex account has no Claude plan (the lines are the same on every plan).
      const own = planFor ? drainSettings(env, isCodexAccount(a) ? null : planFor(a)) : null;
      d = drainDecision(mergeReadings(mine, { now: opts.now, staleMs: opts.staleMs }), {
        ...opts,
        ...(own ? { drain: own.drain, stop: own.stop, lines: own.lines, line: own.line } : {}),
        ...(backup ? { backup: true } : {}),
      });
      byAccount.set(key, d);
    }
    out[name] = d;
  }
  return out;
}

/**
 * The sessions whose stall mark still holds at NOW (its reset ahead): a dead one is never
 * reopened by the pick (dispatch-pick.ts `stalled`), only resumed after its reset
 * (resume-decision.ts), so a session ended on its own limited account isn't reopened at once. Pure.
 */
export function stalledSessions(readings: Readings, now: number) {
  return new Set(readings.filter((r) => stallHolds(r?.stalled, now)).map((r) => String(r?.session)));
}

/** Whether anything may run a claude to probe the limit (`claude -p`): never while limited. Pure. */
export const probeAllowed = (d: Drain) => d.state !== "limited";

/**
 * Whether a session runs a landing: a landing/land.sh (or the land command) process, or a landing journal's
 * live pid, among PID's descendants. Pure.
 */
export function landingUnder(
  pid: number,
  table: Map<number, { ppid: number; args: string }>,
  journalPids: Set<number> = new Set(),
) {
  const children = new Map<number, number[]>();
  for (const [p, row] of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), p]);
  const seen = new Set([pid]);
  const todo = [...(children.get(pid) ?? [])];
  while (todo.length) {
    const p = todo.pop() as number;
    if (seen.has(p)) continue;
    seen.add(p);
    if (journalPids.has(p) || isLanding(table.get(p)?.args ?? "")) return true;
    todo.push(...(children.get(p) ?? []));
  }
  return false;
}

/** A ps command line that runs a landing: landing/land.sh (as a script), or the land command. */
export function isLanding(args: string) {
  const [first = "", second = ""] = args.trim().split(/\s+/);
  const base = (w: string) => w.slice(w.lastIndexOf("/") + 1);
  if (base(first) === "land.sh") return true;
  if (["bash", "sh", "zsh"].includes(base(first)) && base(second) === "land.sh") return true;
  return /(?:^|\/|\s)prd(?:\.sh)?\s+land(?:\s|$)/.test(args);
}

export type LimitSession = {
  name: string;
  pid: number;
  live: boolean;
  managed: boolean;
  /** The record's (backlog and inbox sessions are never ended; slice and side ones are). */
  kind?: string;
};
export type LimitAction =
  | { type: "end"; session: string; pid: number }
  | { type: "kill"; session: string; pid: number }
  | { type: "wait"; session: string; why: string }
  | { type: "report"; sessions: string[]; text: string };

/** A session's stall mark, its usage reading's `stalled`. */
type StallMark = { pid?: number | null; at?: string | number | null; error?: string };
type Stalls = Record<string, StallMark | null | undefined>;

/**
 * What a limited tick does to each live session. Pure. STALLS: each session's stall mark (its
 * usage reading's); REPORTED: hand-opened, backlog and inbox sessions already named in this
 * incident's report; DRAINS: each session's own (sessionDrains), DRAIN for one it leaves out.
 */
export function limitActions({
  sessions,
  landing,
  stalls,
  reported = [],
  drain,
  drains = {},
  now,
  endWaitMs = END_WAIT_MS,
}: {
  sessions: LimitSession[];
  landing: Set<string>;
  stalls: Stalls;
  reported?: string[];
  drain: Drain;
  drains?: Record<string, Drain>;
  now: number;
  endWaitMs?: number;
}): LimitAction[] {
  const out: LimitAction[] = [];
  const hand: string[] = [];
  const kept: string[] = [];
  const whys: string[] = [];
  for (const s of sessions) {
    if (!s.live || !s.pid) continue;
    const own = drains[s.name] ?? drain;
    if (own.state !== "limited") continue;
    const isKept = KEPT_KINDS.includes(s.kind ?? s.name);
    const ended = ENDED_KINDS.includes(kindOf(s));
    if ((!s.managed && !ended) || isKept) {
      (isKept ? kept : hand).push(s.name);
      if (!reported.includes(s.name) && !whys.includes(own.why)) whys.push(own.why);
      continue;
    }
    if (landing.has(s.name)) {
      out.push({ type: "wait", session: s.name, why: "it runs a landing: ended once that finishes" });
      continue;
    }
    const mark = stalls[s.name];
    // The dispatcher's own end: a `limited` mark, or a `swap` one on a swap's old account.
    const ours =
      mark && (mark.error === LIMITED_ERROR || mark.error === SWAP_ERROR) && (mark.pid ?? null) === s.pid;
    const at = ours ? timeOf(mark.at) : null;
    if (ours && at !== null && now - at >= endWaitMs) out.push({ type: "kill", session: s.name, pid: s.pid });
    else if (ours) out.push({ type: "wait", session: s.name, why: "sent TERM; waiting for it to end" });
    else out.push({ type: "end", session: s.name, pid: s.pid });
  }
  const freshHand = hand.filter((n) => !reported.includes(n));
  const freshKept = kept.filter((n) => !reported.includes(n));
  const fresh = [...freshHand, ...freshKept].sort();
  if (fresh.length) {
    const never = [
      ...(freshHand.length ? ["one opened by hand"] : []),
      ...(freshKept.length ? ["a backlog or inbox session"] : []),
    ].join(", or ");
    out.push({
      type: "report",
      sessions: fresh,
      text: `Usage is limited (${whys.join("; ")}). The dispatcher ended its managed sessions, but never ends ${never}: ${fresh.join(", ")} ${fresh.length === 1 ? "is" : "are"} still live and can spend extra usage. End ${fresh.length === 1 ? "it" : "them"}, or turn extra usage off in the account.`,
    });
  }
  return out;
}

/** The swap's grace from ENV (RISA_SWAP_GRACE_MIN, minutes), in ms. */
export const swapGraceMs = (env: Record<string, string | undefined> = process.env) =>
  percentOf(env.RISA_SWAP_GRACE_MIN, SWAP_GRACE_MIN) * 60_000;

/** The state file's (account.ts): the account moved to, the one moved from, when. */
export type SwapState = { account: string; from?: string | null; at?: string | number | null };
export type SwapStep = {
  holding: boolean;
  why: string;
  /** The managed prd/plan sessions and headless slices still on the old account. */
  held: string[];
  /** The dispatcher-kept coordinator and tender on it (ended past the grace, never holding the tick). */
  kept: string[];
  /** Each session found on the old account, its reading's account (the stall mark keeps it). */
  old: Record<string, string | null>;
  actions: LimitAction[];
};

/**
 * What a tick does after the swap SWAP. A live session is on the old account when its
 * reading, written by its live pid, names neither CURRENT nor its expected account: EXPECTED's
 * entry for it (the account its own folder choice picks now, a pin first; for a headless slice,
 * slice-<topic>-<n>, its orchestrator's prd-<topic> entry first), else CURRENT (host.ts
 * accountKey's form: null for Claude Code's default); a reading from an older pid, or none, counts as the
 * current account, since the folder is chosen at open (so a reopened session is never ended
 * again). The managed prd/plan ones, and the headless slices, hold the tick (no start, plan or reopen); past GRACEMS
 * after the swap's `at` each is ended as limitActions ends one (`end`, then `kill` ENDWAITMS
 * after its `swap` mark), one running a landing waiting for it. A managed coordinator or tender
 * (the keep-alive's) is ended the same way past the grace, without holding the tick: the
 * keep-alive reopens it on the current account (RISA-2574). Backlog, inbox, side and
 * hand-opened ones are one report, once per swap (REPORTED: those already named), past the
 * grace; never ended. Pure.
 */
export function swapActions({
  sessions,
  landing = new Set(),
  stalls = {},
  readings,
  current,
  expected = {},
  swap,
  reported = [],
  now,
  graceMs = SWAP_GRACE_MIN * 60_000,
  endWaitMs = END_WAIT_MS,
  timeZone,
}: {
  sessions: LimitSession[];
  landing?: Set<string>;
  stalls?: Stalls;
  readings: Readings;
  current: string | null;
  expected?: Record<string, string | null>;
  swap: SwapState;
  reported?: string[];
  now: number;
  graceMs?: number;
  endWaitMs?: number;
  timeZone?: string;
}): SwapStep {
  const actions: LimitAction[] = [];
  const held: LimitSession[] = [];
  const kept: LimitSession[] = [];
  const told: string[] = [];
  const old: Record<string, string | null> = {};
  for (const s of sessions) {
    if (!s.live || !s.pid) continue;
    const r = readings.find((x) => x && typeof x === "object" && String(x.session) === s.name);
    if (!r || Number(r.pid) !== s.pid) continue;
    const account = r.account ?? null;
    // A Codex run is on Codex's account, never a Claude one a swap moves from.
    if (isCodexAccount(account)) continue;
    const kind = kindOf(s);
    // A headless slice runs on its orchestrator's account: prd-<topic>'s entry first.
    const prd = kind === "slice" ? topicOfName(s.name, "slice") : null;
    const want =
      prd && Object.hasOwn(expected, `prd-${prd}`)
        ? expected[`prd-${prd}`]
        : Object.hasOwn(expected, s.name)
          ? expected[s.name]
          : current;
    // On the account swapped to, a session isn't on the old one, whatever it expects (RISA-2747:
    // a headless slice under Claude Code's default while its orchestrator runs on another).
    if (account === want || account === current) continue;
    old[s.name] = account;
    if (kind === "slice") held.push(s);
    else if (!s.managed || KEPT_KINDS.includes(s.kind ?? s.name)) told.push(s.name);
    else if (kind === "prd" || kind === "plan") held.push(s);
    else if (kind === COORDINATOR_KIND || kind === TENDER_KIND) kept.push(s);
  }
  const from = swap.from ?? "the old account";
  const at = timeOf(swap.at ?? null);
  // A swap with no time known: its grace is over.
  const due = at === null ? now : at + graceMs;
  const past = now >= due;
  if (past)
    for (const s of [...held, ...kept]) {
      if (landing.has(s.name)) {
        actions.push({ type: "wait", session: s.name, why: "it runs a landing: ended once that finishes" });
        continue;
      }
      const mark = stalls[s.name];
      const ours = mark && mark.error === SWAP_ERROR && (mark.pid ?? null) === s.pid;
      const marked = ours ? timeOf(mark.at) : null;
      if (ours && marked !== null && now - marked >= endWaitMs)
        actions.push({ type: "kill", session: s.name, pid: s.pid });
      else if (ours) actions.push({ type: "wait", session: s.name, why: "sent TERM; waiting for it to end" });
      else actions.push({ type: "end", session: s.name, pid: s.pid });
    }
  const fresh = past ? told.filter((n) => !reported.includes(n)).sort() : [];
  if (fresh.length) {
    const one = fresh.length === 1;
    actions.push({
      type: "report",
      sessions: fresh,
      text: `The account moved from ${from} to ${swap.account}, and ${fresh.join(", ")} ${one ? "is" : "are"} still on ${from} past the ${span(graceMs)} grace. The dispatcher never ends a backlog, inbox, side or hand-opened session: a backlog or inbox session was told at its next tool call how to hand off. Until ${one ? "it hands" : "they hand"} off or ${one ? "is" : "are"} ended, ${one ? "it spends" : "they spend"} ${from}'s usage.`,
    });
  }
  const names = held.map((s) => s.name);
  const why = names.length
    ? `the account swap to ${swap.account}: ${names.join(", ")} still on ${from} (${
        past
          ? `past the ${span(graceMs)} grace: ended`
          : `ended at ${clock(due, now, timeZone)} unless handed off first`
      })`
    : "";
  return { holding: names.length > 0, why, held: names, kept: kept.map((s) => s.name), old, actions };
}

/** The drain state from the readings in DIR, for scripts, at the lines read now (drainSettings). */
export function readDrain(
  dir: string | null,
  {
    now = Date.now(),
    env = process.env,
    allow = null,
    cli = "claude",
  }: {
    now?: number;
    env?: Record<string, string | undefined>;
    allow?: string | null;
    cli?: "claude" | "codex";
  } = {},
) {
  const staleMs = staleMsOf(env);
  const settings = drainSettings(env);
  const reading =
    cli === "codex" ? readUsage(dir, { now, env, account: codexAccount(env) }) : readUsage(dir, { now, env });
  return drainDecision(reading, { ...settings, now, staleMs, allow });
}

/** Why a held drain refuses a new slice worktree (`check`'s line, drainCheck's). */
const drainRefusal = (d: Drain, cli: "claude" | "codex") =>
  `${cli === "codex" ? "Codex usage" : "usage"} is ${d.state}: ${d.why}; no new slice worktree until it resets (RISA_USAGE_WATCH=off overrides; while draining, ${toolCmd.prd} dispatch --allow <topic> lets one topic past)`;

/**
 * `check`'s refusal of a new slice worktree of TOPIC, judged by CLI's usage with the allowance in
 * ALLOW_FILE, or null: no drain holds it, or no reading can be had (watching never hurts the work).
 */
export function drainCheck(topic: string, allowFile: string | null, cli: "claude" | "codex") {
  let d: Drain;
  try {
    d = readDrain(usageDirOf(), { allow: readAllowance(allowFile), cli });
  } catch {
    // fallback: a reading that can't be had never refuses (watching never hurts the work)
    return null;
  }
  return drainHolds(d, topic) ? drainRefusal(d, cli) : null;
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--cli");
  const cliArg = at >= 0 ? argv.splice(at, 2)[1] : "claude";
  const [cmd = "", topic = "", allowFile = ""] = argv;
  if (cliArg !== "claude" && cliArg !== "codex") {
    console.error("usage: drain-core.ts check [--cli <claude|codex>] [<topic> [<allow-file>]]");
    process.exit(2);
  }
  if (cmd === "check") {
    const why = drainCheck(topic, allowFile, cliArg);
    if (why === null) process.exit(0);
    process.stdout.write(`${why}\n`);
    process.exit(3);
  }
  const plan = planOf(claudeAccount());
  const { lines, line } = drainSettings(process.env, plan);
  const d = readDrain(usageDirOf());
  const said = `${line ? `${line}; ` : ""}drain lines ${sayLines(lines.drain)}; stop lines ${sayLines(lines.stop)}`;
  if (cmd === "--json")
    process.stdout.write(`${JSON.stringify({ ...d, plan, lines, line: said }, null, 2)}\n`);
  else if (cmd === "") process.stdout.write(`Drain: ${d.state}: ${d.why}\nLine: ${said}\n`);
  else {
    console.error("usage: drain-core.ts [--json] | check [<topic> [<allow-file>]]");
    process.exit(2);
  }
}
