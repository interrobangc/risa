// The dispatcher's stuck-orchestrator follow-up (B-408): an orchestrator can't
// watch itself, so the tick (dispatch.mjs) does. Pure: the tick gathers the
// session records, how a transcript ends, heartbeats (heartbeat.ts), the
// commands under each session, the asks and the watch's files (commands/watch-front.ts), and acts.
//
// A live, managed, run-through (`auto`) orchestrator is stuck when any of:
//   - notified (RISA-1033): its newest transcript event is a delivered notification
//     (a task notification, a cross-session or agent message) after its turn ended
//     (a Stop, nothing running), with no turn since for RISA_STUCK_NOTIFIED_MIN
//     (10). Claude Code sometimes never wakes for one; a busy command under it or an
//     open question doesn't hide this one, but a slice at work does (RISA-1478,
//     RISA-1496): an agent of its topic active inside the limit (a subagent's
//     heartbeat, or a live headless `slice-<topic>-<n>` session's own) or a running
//     job of one of its slices (its id named after the slice's worktree,
//     `<topic>-<n>-<yyyymmdd>-<hhmmss>-<hex>`; the orchestrator's own job doesn't):
//     the orchestrator waits on it, idle on `watch --wait`, and the slice's hand-off
//     wakes it. Risa has no way to wake an idle session
//     (the context nudge rides a hook, which an idle session never fires), so it
//     asks at once, saying a SendMessage to it may wake it;
//   - reopened (RISA-1303): its record says it was reopened on its conversation
//     (its `reopened` marker, the time session.sh --headless --resume woke it:
//     that command is `claude --bg <prompt>`, RISA-1313; else `--continue` or
//     `--resume` in its command; reopenedAtOf: the opener, sessions/open-choice.ts, gives it
//     a first message, and this is the backstop when it still takes none) and no
//     heartbeat of its own came after that open (the marker, else its record's
//     `started`) for RISA_STUCK_NOTIFIED_MIN; asked as `notified` is. A
//     reopened session's pid is new, so it often has no heartbeat at all: unlike the
//     others, this one doesn't need one. A busy command under it doesn't hide it; an
//     open question of its topic does;
//   - quiet: no heartbeat of its own for the limit (RISA_STUCK_MIN, 30): its newest
//     turn stamp (a start, end, stop or turn's start, `busyAt`, as `risa activity` reads
//     it), never one before the session's own start (RISA-4122: a `claude --bg` session's
//     earlier record, or none at all, is unknown and files nothing), no
//     agent of its topic (as above) with a heartbeat inside the limit (a hung slice agent's
//     old one doesn't count), and nothing running; or
//   - a watch action unhandled: a slice's pending action in the watch's state.json
//     (`actions[n].since`) older than the limit, with no mark for that slice since.
// Nothing running: no unfinished call of its own (an Agent call aside: its agent's
// heartbeat speaks for it) and no `prd` or `backlog` command under its
// pid, `watch --wait`, `ask --wait` and `messages --wait` aside (they wait for days;
// spelled `prd`, `prd.sh`, `risa` or `cli.ts`). And no background command of it
// still running (RISA-1641, RISA-2261, RISA-2603: liveBackground, a `background` entry of
// its own heartbeat or an agent's, not only a wait, whose process is still under its
// pid; one whose process is gone doesn't count, notified or not). And no `running`
// job of its topic (RISA-1469: a slice's check under `risa job` runs outside both
// sessions' process trees; topicJob says which job is its, liveJobs reads a record
// whose runner is gone as lost, so a stale one doesn't count). And no open question
// of its topic (anyone's, the context question too; one marked `blocks: no` explains no wait). A slice of its topic counts as
// active (RISA-2643, RISA-3002) when any heartbeat of a live `slice-<topic>-<n>`, its
// own or its agents', moved inside the limit, its own has an unfinished Agent call whose
// agent's did, or a background command of it still runs. A topic its backlog row holds
// (`hold`) with no slice worktree is idle by the user's word: no quiet stall (RISA-3144).
//
// A live, managed planner (`plan-<topic>`, kind plan; RISA-2225) is watched under the
// quiet rule alone: one idle on an Agent call whose subagent (its plan skeptic) died
// without a hand-back has its own unfinished Agent call excused (as above), and its
// dead subagent's old heartbeat doesn't count. Nothing running under it, and no open
// question of its topic (its card's `--wait` holds the topic, asks.ts holdsTopic). Its
// question says to tell it to run its plan skeptic again (SendMessage plan-<topic>) and
// offers STUCK_PLAN_OPTIONS: leave it; no rotation (rotate.sh --mid-wave is an
// orchestrator's), so any answer leaves it. The notified, reopened and watch-action
// rules stay an orchestrator's. The tender (sessions/tend.ts) nudges its open question as any.
//
// Never: a session opened by hand (not managed, or not run-through), one rotating,
// or one with no heartbeat of its own ever (unknown: left alone; a reopened one
// aside, above).
//
// Each stall gets one question (session STUCK_SESSION, filed --waits: it never
// defaults; a restart burns usage). "rotate it now": the mid-wave rotation
// (rotate.sh <topic> --mid-wave, its own guards); a refusal is reported once and
// tried again only after the limit. "leave it", an unclear answer or a dismissal:
// nothing more for that stall.
//
// An idle standing topic (RISA-1124): its stall's question, when the land-idle
// backstop's test (land-idle.ts standingIdleWhy: a standing row, no slice
// worktree, none of its items claimed, nothing runnable) holds for it, says it is
// idle and holding a lane, and offers STUCK_IDLE_OPTIONS: "close it out" runs
// rotate.sh <topic> (no --mid-wave), whose standing close removes it (commands/rm.sh) and
// ends the session, its own guards deciding; mid-wave is never offered for it.
// A topic with a slice in flight asks as above. A stall that ends (the session is active again,
// ends or rotates) clears its entry and dismisses its open question.
//
// A tick gap over the gap (RISA_STUCK_GAP seconds, 600, at least three ticks;
// a sleep, or a paused dispatcher) resets the clocks: every time counts from then.
// Two or more going quiet, notified or reopened within the limit of each other (a usage
// limit, a network loss) raise one report and no question.
//
// The state is `stuck` in the dispatcher's state: { lastTickAt, clockFrom,
// sessions: { <name>: StuckEntry }, reported: [<key>…] }.
import { awaitsAnswer, holdsTopic } from "../attention/door.ts";
import { rotationGate } from "./dispatch-context.ts";
import type { RotationGates } from "./dispatch-context.ts";
import { bareWait, namedWait, sliceJob, topicJob, turnOpen } from "./live-work.ts";
import { onlyWaits } from "./only-waits.ts";
import type { liveJobs } from "./live-work.ts";
import { topicOfName } from "../roles/door.ts";
import { STUCK_IDLE_OPTIONS } from "./names.ts";

/** The answers a stuck question offers. */
export const STUCK_OPTIONS = ["rotate it now", "leave it"];
/** The answers a stalled planner's question offers (RISA-2225): no rotation. */
export const STUCK_PLAN_OPTIONS = ["leave it"];

/**
 * Whether the stuck check watches session S: a live, managed, run-through orchestrator,
 * or a live, managed planner (RISA-2225); never one rotating. Pure.
 */
export const stuckWatched = (s: {
  live?: boolean;
  managed?: boolean;
  auto?: boolean;
  kind?: string;
  topic?: string;
  rotating?: boolean;
}) =>
  !!(s.live && s.managed && s.topic && !s.rotating && ((s.kind === "prd" && s.auto) || s.kind === "plan"));

const MIN = 60_000;

/** The settings from ENV: the limit and the tick gap, in ms. */
export function stuckSettings(env: NodeJS.ProcessEnv = {}, everyS: number = 60) {
  const num = (k: string, d: number) => {
    const v = Number(env[k]);
    return env[k] && Number.isFinite(v) && v > 0 ? v : d;
  };
  return {
    limitMs: num("RISA_STUCK_MIN", 30) * MIN,
    notifiedMs: num("RISA_STUCK_NOTIFIED_MIN", 10) * MIN,
    gapMs: Math.max(num("RISA_STUCK_GAP", 600), 3 * everyS) * 1000,
  };
}

/**
 * What a stuck question's answer means; anything unclear leaves the stall alone. IDLE:
 * the question was an idle standing topic's (STUCK_IDLE_OPTIONS), whose first is a close.
 */
export function stuckAnswer(answer: string | null | undefined, idle = false): "rotate" | "close" | "leave" {
  const a = String(answer ?? "")
    .trim()
    .toLowerCase();
  if (idle) return a === STUCK_IDLE_OPTIONS[0] || /^(1|close)\b/.test(a) ? "close" : "leave";
  return a === STUCK_OPTIONS[0] || /^(1|rotate)\b/.test(a) ? "rotate" : "leave";
}

/** This tick's clock reset: now after a gap since the last tick, else the last reset. Pure. */
export function stuckClock(
  prev: { lastTickAt?: number; clockFrom?: number | null } | undefined,
  now: number,
  gapMs: number,
) {
  const last = typeof prev?.lastTickAt === "number" ? prev.lastTickAt : null;
  if (last !== null && now - last > gapMs) return now;
  return typeof prev?.clockFrom === "number" ? prev.clockFrom : null;
}

const ms = (t: unknown) => {
  const n = typeof t === "number" ? t : Date.parse(String(t ?? ""));
  return Number.isNaN(n) ? null : n;
};
const latest = (ts: unknown[]) => {
  const all = ts.map(ms).filter((n) => n !== null);
  return all.length ? Math.max(...(all as number[])) : null;
};
const iso = (n: number) => new Date(n).toISOString();

const mins = (n: number) => `${Math.max(0, Math.round(n / MIN))}m`;

/** A reopen's flags in a record's command: claude's --continue or --resume (sessions/open-choice.ts). */
// An escaped space (printf %q's, inside the prompt) doesn't part arguments.
const REOPEN = /(?:^|[^\\]\s)(?:--continue|--resume|-c|-r)(?:\s|$)/;

/**
 * When a session record says it was reopened on its conversation (RISA-1303): its
 * `reopened` marker (ms; a headless resume's, whose command is `claude --bg <prompt>`,
 * RISA-1313), else its `started` when its command carries --continue or --resume,
 * else null. Pure.
 */
export function reopenedAtOf(
  record: { command?: string; started?: string; reopened?: string } | null | undefined,
) {
  const marked = ms(record?.reopened);
  if (marked !== null) return marked;
  if (!REOPEN.test(String(record?.command ?? ""))) return null;
  return ms(record?.started);
}

/** `idle`: its question was an idle standing topic's (STUCK_IDLE_OPTIONS) */
export type StuckEntry = {
  pid: number;
  since: number;
  askId?: string;
  answer?: "rotate" | "close" | "leave";
  idle?: boolean;
  triedAt?: number;
  reported?: boolean;
  gated?: string;
};
/**
 * `notifiedAt`: when its transcript ends on a notification, as its program reads it; `reopenedAt`: reopenedAtOf its record;
 * `startedAt`: its record's `started` (ms), or null: no stamp before it is its own (RISA-4122)
 */
export type StuckSession = {
  name: string;
  pid: number;
  kind?: string;
  topic?: string;
  managed?: boolean;
  auto?: boolean;
  live: boolean;
  rotating?: boolean;
  notifiedAt?: number | null;
  reopenedAt?: number | null;
  startedAt?: number | null;
};
export type WatchState = { actions?: Record<string, { action: string; since: string }> } | null;
export type StuckAction =
  | { type: "clear"; session: string; askId: string | null }
  | {
      type: "ask";
      session: string;
      pid: number;
      topic: string;
      text: string;
      since: number;
      options: string[];
      idle: boolean;
    }
  | { type: "answered"; session: string; answer: "rotate" | "close" | "leave"; askId: string }
  | { type: "rotate"; session: string; pid: number; topic: string }
  | { type: "close"; session: string; pid: number; topic: string }
  | { type: "gated"; session: string; why: string }
  | { type: "report"; key: string; sessions: string[]; text: string };

/**
 * Whether an ask holds TOPIC for the stall watch (asks.ts holdsTopic: an unwaited card and a
 * question marked `blocks: no` don't), other than its own stuck question EXCEPT. Pure.
 */
export const topicHeld = (asks: any[], topic: string, except?: string) =>
  asks.some((a) => a.topic === topic && a.id !== except && holdsTopic(a));

/** What a session's stall is judged from, beside its own heartbeats (stallOf). */
type StallFacts = {
  busy: boolean;
  job?: boolean;
  openAsk: boolean;
  watch: WatchState;
  marks: { slice: string; at: string }[];
  eff: (t: number | null) => number | null;
  limitMs: number;
  notifiedMs?: number;
  now: number;
  slices?: any[];
  sliceActive?: boolean;
  sliceJob?: boolean;
  declaredWait?: boolean; // a live named `job watch` of its topic: it waits by order (RISA-5126, RISA-5239)
  live?: string[];
  background?: boolean;
  held?: boolean;
};
type Stall = { kind: "quiet" | "watch" | "notified" | "reopened"; since: number; why: string };

/** Reopened, and no turn of OWN, its heartbeat, since. */
function reopenedStall(s: StuckSession, own: any, f: StallFacts): Stall | null {
  // Reopened, and no turn of its own since (RISA-1303): it needs no heartbeat, since a
  // reopened session's pid is new; an open question of its topic explains the wait.
  if (typeof s.reopenedAt === "number" && !f.openAsk) {
    const beat = own ? latest([own.firstAt, own.lastStart, own.lastEnd, own.stoppedAt, own.promptAt]) : null;
    const since = f.eff(s.reopenedAt) as number;
    if ((beat === null || beat <= s.reopenedAt) && f.now - since >= (f.notifiedMs ?? 10 * MIN))
      return {
        kind: "reopened",
        since,
        why: `it was reopened ${mins(f.now - s.reopenedAt)} ago and hasn't taken a turn since (Risa can't wake an idle session; a SendMessage to it may)`,
      };
  }
  return null;
}

/** A notification after its turn ended, OWN being its heartbeat, and nothing since. NOTIFIED: its time, one of this session. */
function notifiedStall(own: any, notified: number | null, waited: boolean, f: StallFacts): Stall | null {
  // No busy command or open question explains that (RISA-1033). An active slice agent does: a waiting
  // orchestrator's transcript ends on a notification, often its agent's (RISA-1478), and
  // so does a slice's running job (RISA-1496), and a wait it declared (RISA-5126). WAITED: any.
  if (notified === null || waited || !own.stoppedAt || Object.keys(own.running ?? {}).length) return null;
  const turn = latest([own.lastStart, own.lastEnd, own.stoppedAt]);
  if (turn !== null && notified <= turn) return null;
  const since = f.eff(notified) as number;
  if (f.now - since < (f.notifiedMs ?? 10 * MIN)) return null;
  return {
    kind: "notified",
    since,
    why: `a notification reached it ${mins(f.now - notified)} ago and it hasn't taken a turn since (Risa can't wake an idle session; a SendMessage to it may)`,
  };
}

/** The oldest of its slices' watch actions left unhandled past the limit. */
function watchStall(f: StallFacts): Stall | null {
  let oldest = null;
  for (const [n, a] of Object.entries(f.watch?.actions ?? {})) {
    // A slice with no worktree left (its wave landed): an action the watch never
    // cleared is no one's to handle (RISA-1581). `f.live`: the topic's slice numbers.
    if (f.live && !f.live.includes(String(n))) continue;
    const since = f.eff(ms(a?.since));
    if (since === null || f.now - since < f.limitMs) continue;
    if (f.marks.some((m) => String(m.slice) === n && (ms(m.at) ?? 0) >= (ms(a.since) ?? 0))) continue;
    if (!oldest || since < oldest.since) oldest = { n, action: a.action, since };
  }
  if (oldest)
    return {
      kind: "watch",
      since: oldest.since,
      why: `slice ${oldest.n}'s watch action (${oldest.action}) has waited ${mins(f.now - oldest.since)} unhandled`,
    };
  return null;
}

/**
 * The stall a watched session is in, or null. Pure.
 */
export function stallOf(s: StuckSession, beats: any[], f: StallFacts): Stall | null {
  const own = beats.find((h) => !h.agent);
  const reopened = reopenedStall(s, own, f);
  if (reopened) return reopened;
  if (!own) return null;
  // A stamp before the session's own start is an earlier session's, not its (RISA-4122).
  const started = typeof s.startedAt === "number" ? s.startedAt : null;
  const ownT = (t: number | null) => (t !== null && started !== null && t < started ? null : t);
  // A slice agent of it with a heartbeat inside the limit: the session waits on it. A
  // headless slice's agent is its own session (`f.slices`: those sessions' records, RISA-1496).
  // `f.sliceActive`: a slice of it at work by the other signs (RISA-2643, RISA-3002).
  const agentRecent =
    !!f.sliceActive ||
    [...beats.filter((h) => h.agent), ...(f.slices ?? [])].some((h) => {
      const t = f.eff(latest([h.lastStart, h.lastEnd, h.stoppedAt]));
      return t !== null && f.now - t < f.limitMs;
    });
  const waited = agentRecent || !!f.sliceJob || !!f.declaredWait;
  const notified = notifiedStall(own, ownT(s.notifiedAt ?? null), waited, f);
  if (notified) return notified;
  const calls = Object.values<any>(own.running ?? {}).filter(
    (c) => !["Agent", "Task"].includes(c?.tool) && !onlyWaits(c?.command),
  );
  // An open question explains a session that ended its turn, never one whose turn died (RISA-5240).
  const asks = f.openAsk && !turnOpen(own);
  if (f.busy || f.job || f.background || calls.length || asks) return null;
  // Its newest turn stamp, `risa activity`'s source (RISA-4122); none of its own: unknown,
  // never the clock's reset, so no age is invented and nothing is filed on that alone.
  const ownLast = ownT(latest([own.lastStart, own.lastEnd, own.stoppedAt, own.busyAt]));
  const last = ownLast === null ? null : f.eff(ownLast);
  // A topic the user holds, with no slice worktree, is idle by their word (RISA-3144).
  if (last !== null && !agentRecent && !f.held && f.now - last >= f.limitMs)
    return {
      kind: "quiet",
      since: last,
      why: `no tool call for ${mins(f.now - last)}, no agent of it active and nothing running`,
    };
  return watchStall(f);
}

/**
 * Whether a live headless slice is at work (RISA-2643, RISA-3002), from SLICES (the heartbeats
 * of a topic's live slice sessions, their agents' too): any moved (started, ended or stopped)
 * inside the limit; or its own has an unfinished Agent call and an agent of it moved inside
 * the limit; or a background command of it runs (BACKGROUND, backgroundSessions). Pure.
 */
function sliceAtWork(
  slices: any[],
  background: Set<string>,
  eff: (t: number | null) => number | null,
  now: number,
  limitMs: number,
) {
  const recent = (h: any) => {
    const t = eff(latest([h.firstAt, h.lastStart, h.lastEnd, h.stoppedAt]));
    return t !== null && now - t < limitMs;
  };
  return slices.some(
    (h) =>
      recent(h) ||
      background.has(h.session) ||
      (!h.agent &&
        Object.values<any>(h.running ?? {}).some((c) => ["Agent", "Task"].includes(c?.tool)) &&
        slices.some((a) => a.agent && a.session === h.session && a.pid === h.pid && recent(a))),
  );
}

/** What a tick's stuck actions are decided from (stuckDecision). */
export type StuckFacts = {
  sessions: StuckSession[];
  heartbeats?: any[];
  running?: Set<string>;
  jobs?: ReturnType<typeof liveJobs>;
  asks?: any[];
  watch?: Record<string, { state: WatchState; marks: { slice: string; at: string }[]; live?: string[] }>;
  entries?: Record<string, StuckEntry>;
  reported?: string[];
  paused?: boolean;
  clockFrom?: number | null;
  limitMs: number;
  notifiedMs?: number;
  now: number;
  gates?: RotationGates;
  idleWhy?: (topic: string) => string | null;
  background?: Set<string>;
  held?: Set<string>;
};
type Fresh = { s: StuckSession; stall: Stall };
const isPlanner = (s: StuckSession) => s.kind === "plan";

/** The stall S is in now. ASKID: its own question, which holds nothing; EFF: a time as the clock counts it. */
function stallNow(
  s: StuckSession,
  askId: string | undefined,
  eff: (t: number | null) => number | null,
  facts: Required<
    Pick<
      StuckFacts,
      "sessions" | "heartbeats" | "running" | "jobs" | "asks" | "watch" | "limitMs" | "notifiedMs" | "now"
    >
  > &
    Required<Pick<StuckFacts, "background" | "held">>,
) {
  const { sessions, heartbeats, running, jobs, asks, watch, limitMs, notifiedMs, now } = facts;
  const { background, held } = facts;
  const topic = s.topic as string;
  // A planner: the quiet rule alone (RISA-2225), its subagents' heartbeats its own beats'.
  const planner = isPlanner(s);
  // A live headless slice session of the topic: its own heartbeat is its agent's
  // (RISA-1496), and its agents' (its code skeptic, a rework agent) are its too (RISA-2643).
  const slices = heartbeats.filter(
    (h) =>
      !planner &&
      topicOfName(String(h.session ?? ""), "slice") === topic &&
      sessions.some((x) => x.live && x.name === h.session && x.pid === h.pid),
  );
  const sliceActive = !planner && sliceAtWork(slices, background, eff, now, limitMs);
  return stallOf(
    planner ? { ...s, notifiedAt: null, reopenedAt: null } : s,
    heartbeats.filter((h) => h.session === s.name && h.pid === s.pid),
    {
      busy: running.has(s.name),
      job: topicJob(s, jobs) !== null,
      sliceJob: !planner && sliceJob(topic, jobs) !== null,
      declaredWait: !planner && namedWait(topic, jobs),
      openAsk: topicHeld(asks, topic, askId),
      watch: planner ? null : (watch[topic]?.state ?? null),
      marks: planner ? [] : (watch[topic]?.marks ?? []),
      live: planner ? undefined : watch[topic]?.live,
      eff,
      limitMs,
      notifiedMs,
      now,
      slices,
      sliceActive,
      background: background.has(s.name),
      held: !planner && held.has(topic),
    },
  );
}

/** What entry E's stall, one S is still in, calls for now: its question's answer, and the act it asked for. */
function onEntry(
  s: StuckSession,
  e: StuckEntry,
  byId: Map<string, any>,
  { limitMs, now, gates }: { limitMs: number; now: number; gates: RotationGates },
): StuckAction[] {
  const actions: StuckAction[] = [];
  let answer = e.answer ?? null;
  if (!answer && e.askId) {
    const a = byId.get(e.askId);
    if (a && awaitsAnswer(a)) return [];
    // A planner's question offers no rotation: any answer leaves it.
    answer = a?.answeredAt && !isPlanner(s) ? stuckAnswer(a.answer, e.idle === true) : "leave";
    actions.push({ type: "answered", session: s.name, answer, askId: e.askId });
  }
  if (isPlanner(s) || (answer !== "rotate" && answer !== "close")) return actions;
  if (e.triedAt && now - e.triedAt < limitMs) return actions;
  const topic = s.topic as string;
  const gated = rotationGate(s.kind, gates, topic);
  actions.push(
    gated
      ? { type: "gated", session: s.name, why: gated }
      : { type: answer, session: s.name, pid: s.pid, topic },
  );
  return actions;
}

/** Several quiet (or notified, or reopened) at once: those, for one report and no question. */
function quietTogether(fresh: Fresh[], limitMs: number): Fresh[] {
  const quiet = fresh.filter((f) => ["quiet", "notified", "reopened"].includes(f.stall.kind));
  const together = quiet.filter((a) =>
    quiet.some((b) => b !== a && Math.abs(a.stall.since - b.stall.since) <= limitMs),
  );
  return together.length >= 2 ? together : [];
}

/** The report of those quiet TOGETHER, once per key. */
function reportOf(together: Fresh[], reported: string[]): StuckAction[] {
  if (!together.length) return [];
  const names = together.map((t) => t.s.name).sort();
  const since = Math.min(...together.map((t) => t.stall.since));
  const key = `${names.join(",")}@${iso(since)}`;
  if (reported.includes(key)) return [];
  const text = `${names.join(", ")} went quiet together since ${iso(since)}: a usage limit or a network loss? No question asked; nothing is rotated`;
  return [{ type: "report", key, sessions: names, text }];
}

/** The question a new STALL of S gets. */
function questionOf({ s, stall }: Fresh, idleWhy: (topic: string) => string | null): StuckAction {
  const topic = s.topic as string;
  const asked = { type: "ask" as const, session: s.name, pid: s.pid, topic, since: stall.since };
  if (isPlanner(s))
    return {
      ...asked,
      text: `${s.name} looks stuck: ${stall.why}. A planner idle on its plan skeptic whose agent died never hears back: tell it to run its plan skeptic again (SendMessage ${s.name}), or leave it?`,
      options: STUCK_PLAN_OPTIONS,
      idle: false,
    };
  const idle = idleWhy(topic);
  return {
    ...asked,
    text: idle
      ? `${s.name} is idle and holding a lane: ${topic} is a standing topic with no slice in flight and nothing runnable (${idle}); ${stall.why}. Close it out (risa rm), or leave it?`
      : `${s.name} looks stuck: ${stall.why}. Rotate it now (mid-wave), or leave it?`,
    options: idle ? STUCK_IDLE_OPTIONS : STUCK_OPTIONS,
    idle: !!idle,
  };
}

/**
 * This tick's stuck actions, in the order to apply them. Pure. The facts: `heartbeats`: every
 *   record (heartbeat.ts), stale ones too; `running`: sessions with a busy command under
 *   them; `jobs`: every job record, its state read (liveJobs; a running one of a
 *   session's topic, topicJob, counts as running, RISA-1469); `asks`: every ask; `watch`: each topic's watch state and marks,
 *   and `live`, its slice numbers with a worktree (unset: every action counts); `gates`: what stops
 *   a rotation on this machine (rotationGate); `idleWhy`: why a standing topic sits idle
 *   (land-idle.ts standingIdleWhy), or null; asked only for a question about to be filed;
 *   `background`: the sessions with a background command running (backgroundSessions); `held`:
 *   the topics the user holds with no slice worktree (RISA-3144)
 */
export function stuckDecision({
  sessions,
  heartbeats = [],
  running = new Set(),
  jobs = [],
  asks = [],
  watch = {},
  entries = {},
  reported = [],
  paused = false,
  clockFrom = null,
  limitMs,
  notifiedMs = 10 * MIN,
  now,
  gates = {},
  idleWhy = () => null,
  background = new Set(),
  held = new Set(),
}: StuckFacts): StuckAction[] {
  if (paused) return [];
  const byId = new Map(asks.map((a) => [a.id, a]));
  const openOf = (e: StuckEntry | undefined) => {
    const a = e?.askId ? byId.get(e.askId) : null;
    return a && awaitsAnswer(a) ? (e?.askId as string) : null;
  };
  const eff = (t: number | null) =>
    t === null ? clockFrom : clockFrom === null ? t : Math.max(t, clockFrom);
  const facts = {
    sessions,
    heartbeats,
    running,
    jobs,
    asks,
    watch,
    limitMs,
    notifiedMs,
    now,
    background,
    held,
  };
  const acts: StuckAction[] = [];
  const fresh: Fresh[] = [];
  const stuck: Set<string> = new Set();
  for (const s of sessions.filter(stuckWatched)) {
    const e = entries[s.name]?.pid === s.pid ? entries[s.name] : undefined;
    const stall = stallNow(s, e?.askId, eff, facts);
    if (!stall) continue;
    if (!e) {
      fresh.push({ s, stall: { ...stall, why: stall.why + bareWait(s, jobs) } });
      continue;
    }
    stuck.add(s.name);
    acts.push(...onEntry(s, e, byId, { limitMs, now, gates }));
  }
  const together = quietTogether(fresh, limitMs);
  // An entry whose stall is over, or whose session is gone or another, clears first.
  const clears = Object.entries(entries)
    .filter(([session]) => !stuck.has(session))
    .map(([session, e]): StuckAction => ({ type: "clear", session, askId: openOf(e) }));
  const asked = fresh.filter((f) => !together.includes(f)).map((f) => questionOf(f, idleWhy));
  return [...clears, ...acts, ...reportOf(together, reported), ...asked];
}
