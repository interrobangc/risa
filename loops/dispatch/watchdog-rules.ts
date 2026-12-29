// The watchdog's rules (watchdog.ts says what each is for), pure: from the facts a decision (`decide`), from a
// decision and recover's exit the next state (`nextState`), and what a capped tick does with its ask
// (`capStep`). No file, clock or process is read here.
import { toolCmd } from "../config/config.ts";
import { probeAllowed } from "../scheduling/door.ts";
import type { Drain } from "../scheduling/door.ts";
import { STALE_S, isStuck, minutesOf } from "./dispatch-tick.ts";
import { stamp } from "./marks.ts";

const MIN_MS = 60_000;
/** Back-off after the nth failed recover, in minutes: 10, 20, then 30. */
export const BACKOFF_MAX_MIN = 30;
export const backoffMs = (failures: number) =>
  failures > 0 ? Math.min(5 * 2 ** failures, BACKOFF_MAX_MIN) * MIN_MS : 0;
/** How long a --restart's successor has to take the lock: twice the restart's own wait for it (restart.ts). */
export const RESTART_GRACE_MS = 2 * MIN_MS;
/** The restart cap: this many dispatcher restarts within the window, then an ask. */
export const CAP_RESTARTS = 3;
export const CAP_WINDOW_MIN = 60;
/** The cap ask's options, and its asker (asks.ts DISPATCHER_SESSIONS: no skeptic). */
export const RESTART_IT = "Restart it";
export const LEAVE_DOWN = "Leave it down";
export const CAP_SESSION = "dispatch-watchdog";
/** The session kinds a recover brings back (the recovery agent reopens them). */
const RECOVERED_KINDS = new Set(["prd", "plan"]);

export type SessionFact = {
  name: string;
  kind?: string;
  managed?: boolean;
  started?: string;
  ended?: string;
  live: boolean;
};
export type WatchdogState = {
  since?: number;
  lastSuccess?: number;
  lastAttempt?: number;
  failures?: number;
  incident?: { since: number; reported: boolean } | null;
  lastLine?: string;
  /** each dispatcher restart's time (ISO), the last CAP_WINDOW_MIN */
  restarts?: string[];
  /** the cap's ask id, while one is open */
  capAsk?: string | null;
  /** LEAVE_DOWN was read and logged */
  capLeft?: boolean;
  /** the last failed recover's "Didn't recover" lines */
  lastFailed?: string[];
};
/** dispatcher.tickAge: its last tick's age in seconds (null: unknown); staleS: the stale limit */
export type WatchdogFacts = {
  now: number;
  bootAt: number | null;
  stayDown: { at?: string; why?: string } | null;
  downRecord: { at?: string } | null;
  dispatcher: {
    lock: "none" | "live" | "stale";
    pid: number | null;
    paused: { at?: string; why?: string } | null;
    tickAge?: number | null;
    staleS?: number;
  };
  intent: boolean;
  /** the kept intent's why (a signal's names it) */
  intentWhy?: string | null;
  /** a `--restart` kept it: when */
  restartAt?: string;
  recover: { running: boolean; pid: number | null };
  sessions: SessionFact[];
  usage: { limited: boolean; why: string };
  state: WatchdogState;
};
/** stop: a stuck dispatcher's pid, stopped before recover runs (capped: before a recover the user allows) */
export type Decision = {
  action: "recover" | "capped" | "nothing";
  reason: string;
  report?: boolean;
  healthy?: boolean;
  stop?: number;
};

const ms = (v: unknown) => {
  const t = typeof v === "number" ? v : Date.parse(String(v ?? ""));
  return Number.isFinite(t) ? t : null;
};
const hhmm = (t: number) => new Date(t).toISOString().slice(0, 16).replace("T", " ") + "Z";

/** The restarts still within the cap's window at NOW. Pure. */
export function restartsIn(restarts: string[] | undefined, now: number) {
  return (restarts ?? []).filter((t) => {
    const at = ms(t);
    return at !== null && now - at < CAP_WINDOW_MIN * MIN_MS;
  });
}

/**
 * Whether the drain says limited: the dispatcher's own rule (scheduling's), so the two never
 * disagree; nothing may open a claude then. Pure.
 */
export function limitedOf(d: Drain | null | undefined) {
  if (!d) return { limited: false, why: "no reading" };
  return { limited: !probeAllowed(d), why: d.why };
}

/** The watchdog's decision. Pure. */
export function decide(f: WatchdogFacts): Decision {
  const s = f.state ?? {};
  if (f.stayDown)
    return {
      action: "nothing",
      reason: `stay-down: ${toolCmd.prd} down --stay${f.stayDown.why ? ` (${f.stayDown.why})` : ""}; ${toolCmd.prd} recover by hand brings it back`,
    };
  if (f.recover.running) return { action: "nothing", reason: `a recover is running (pid ${f.recover.pid})` };
  if (f.dispatcher.paused)
    return {
      action: "nothing",
      reason: `the dispatcher is paused${f.dispatcher.paused.why ? ` (${f.dispatcher.paused.why})` : ""}`,
    };
  const downAt = f.downRecord ? ms(f.downRecord.at) : null;
  const rebootedSinceDown =
    f.downRecord !== null && f.bootAt !== null && (downAt === null || f.bootAt > downAt);
  if (f.downRecord && !rebootedSinceDown)
    return {
      action: "nothing",
      reason: `${toolCmd.prd} down at ${downAt ? hhmm(downAt) : "?"} and no reboot since: left down`,
    };
  if (f.usage.limited) return { action: "nothing", reason: `limited: ${f.usage.why}` };

  // Its stop is done and its start on its way: a recover now would start a second one beside it (RISA-5726).
  const since = f.intent && f.restartAt ? f.now - (ms(f.restartAt) ?? Infinity) : -1;
  if (f.dispatcher.lock === "none" && since >= 0 && since < RESTART_GRACE_MS)
    return {
      action: "nothing",
      reason: `a dispatch --restart is under way: its new dispatcher has ${RESTART_GRACE_MS / MIN_MS} min to take the lock`,
    };

  const evidence: string[] = [];
  if (rebootedSinceDown) evidence.push(`a reboot since ${toolCmd.prd} down`);
  const age = f.dispatcher.tickAge;
  const stuck =
    f.dispatcher.pid !== null && isStuck(f.dispatcher.lock === "live", age, f.dispatcher.staleS ?? STALE_S);
  if (f.dispatcher.lock === "stale") evidence.push(`the dispatcher's pid ${f.dispatcher.pid ?? "?"} is gone`);
  else if (stuck)
    evidence.push(
      `the dispatcher's pid ${f.dispatcher.pid} is alive but last ticked ${minutesOf(age as number)} min ago`,
    );
  else if (f.intent && f.dispatcher.lock !== "live")
    evidence.push(`the dispatcher's kept intent to reopen${f.intentWhy ? ` (${f.intentWhy})` : ""}`);
  const baseline = Math.max(s.since ?? f.now, s.lastSuccess ?? 0);
  const crashed = f.sessions
    .filter((r) => RECOVERED_KINDS.has(r.kind ?? "") && !r.managed && !r.ended && !r.live)
    .filter((r) => (ms(r.started) ?? 0) > baseline)
    .map((r) => r.name);
  if (crashed.length) evidence.push(`crashed: ${crashed.join(", ")}`);
  if (!evidence.length)
    return {
      action: "nothing",
      healthy: true,
      reason: f.dispatcher.lock === "none" ? "all healthy (the dispatcher isn't running)" : "all healthy",
    };

  const failures = s.failures ?? 0;
  const next = (s.lastAttempt ?? 0) + backoffMs(failures);
  if (failures > 0 && f.now < next)
    return {
      action: "nothing",
      reason: `backing off after ${failures} failed recover${failures > 1 ? "s" : ""}, until ${hhmm(next)} (${evidence.join("; ")})`,
    };
  const recent = restartsIn(s.restarts, f.now);
  if (recent.length >= CAP_RESTARTS)
    return {
      action: "capped",
      reason: `${recent.length} restarts since ${hhmm(ms(recent[0]) as number)}: left to the user's answer (${evidence.join("; ")})`,
      ...(stuck ? { stop: f.dispatcher.pid as number } : {}),
    };
  return {
    action: "recover",
    reason: evidence.join("; "),
    report: !s.incident?.reported,
    ...(stuck ? { stop: f.dispatcher.pid as number } : {}),
  };
}

/**
 * The state after a tick. CODE is recover's exit (null when it didn't run); RUNNING: the
 * dispatcher was seen running this tick, which clears the cap's ask (never the restarts), except
 * on a capped tick, whose ask stays open for its answer.
 * FAILED: the recover's "Didn't recover" lines. Pure.
 */
export function nextState(
  state: WatchdogState,
  d: Decision,
  code: number | null,
  now: number,
  { running = false, failed = [] }: { running?: boolean; failed?: string[] } = {},
): WatchdogState {
  const base = { ...state, since: state.since ?? now };
  const restarts = restartsIn(base.restarts, now);
  const s: WatchdogState = {
    ...base,
    ...(base.restarts ? { restarts } : {}),
    // A capped tick keeps its ask (a live dispatcher with crashed sessions still caps): only a
    // dispatcher seen running on another tick clears it, so the ask is filed once and read.
    ...(running && base.capAsk && d.action !== "capped" ? { capAsk: null, capLeft: false } : {}),
  };
  if (d.action !== "recover") return d.healthy ? { ...s, failures: 0, incident: null } : s;
  if (code === 75) return s;
  const restarted = { ...s, restarts: [...restarts, stamp(now)] };
  if (code === 0)
    return { ...restarted, lastAttempt: now, lastSuccess: now, failures: 0, incident: null, lastFailed: [] };
  return {
    ...restarted,
    lastAttempt: now,
    failures: (s.failures ?? 0) + 1,
    incident: { since: s.incident?.since ?? now, reported: true },
    lastFailed: failed,
  };
}

/** The cap's ask: file one (its id, or null when filing failed), and read an answer (null: none yet). */
export type CapAsker = {
  file: (text: string, options: string[]) => string | null;
  answer: (id: string) => string | null;
};

/** The cap ask's question: the project, the restart times, the last recover's failed lines. Pure. */
export function capQuestion(project: string, state: WatchdogState, now: number) {
  const times = restartsIn(state.restarts, now).map((t) => hhmm(ms(t) as number));
  const failed = state.lastFailed?.length ? state.lastFailed.join("; ") : "none listed";
  return `${project}'s dispatcher was restarted ${times.length} times within ${CAP_WINDOW_MIN} min (${times.join(", ")}) and is down again; the watchdog stops restarting it until you answer. The last recover's failures: ${failed}. "${RESTART_IT}" clears the count and recovers; "${LEAVE_DOWN}" leaves it for you (\`${toolCmd.prd} recover\` by hand is never blocked).`;
}

/**
 * A capped tick: with no ask open, file one and keep its id; with one, read its answer:
 * RESTART_IT clears the window and the ask and recovers; LEAVE_DOWN is one line, once; none
 * yet: nothing. Returns the state, whether to recover, and the lines to log.
 */
export function capStep(
  state: WatchdogState,
  { project, now, asker }: { project: string; now: number; asker: CapAsker },
): { state: WatchdogState; recover: boolean; lines: string[] } {
  if (!state.capAsk) {
    const id = asker.file(capQuestion(project, state, now), [RESTART_IT, LEAVE_DOWN]);
    return id
      ? { state: { ...state, capAsk: id, capLeft: false }, recover: false, lines: [`capped: asked ${id}`] }
      : { state, recover: false, lines: ["capped: couldn't file the ask; tries again next tick"] };
  }
  const answer = asker.answer(state.capAsk);
  if (answer === RESTART_IT)
    return {
      state: { ...state, restarts: [], capAsk: null, capLeft: false },
      recover: true,
      lines: [`capped: ${state.capAsk} answered "${RESTART_IT}": recovering`],
    };
  if (answer === LEAVE_DOWN && !state.capLeft)
    return {
      state: { ...state, capLeft: true },
      recover: false,
      lines: [`capped: ${state.capAsk} answered "${LEAVE_DOWN}": left down`],
    };
  return { state, recover: false, lines: [] };
}

/** recover's "Didn't recover:" lines from its stderr. Pure. */
export function failedLinesOf(stderr: string) {
  const lines = stderr.split("\n");
  const at = lines.findIndex((l) => /^Didn't recover:/.test(l));
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (!/^\s{2}\S/.test(l)) break;
    out.push(l.trim());
  }
  return out;
}
