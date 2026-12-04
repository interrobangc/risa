// The dispatcher's stuck-orchestrator follow-up (B-408): an orchestrator can't
// watch itself, so the tick (dispatch.mjs) does. Pure (transcriptNotifiedAt aside:
// it reads a transcript's end): the tick gathers the session records, heartbeats
// (heartbeat.mjs), the commands under each session, the asks and the watch's files
// (watch.mjs), and acts.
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
//     `--resume` in its command; reopenedAtOf: the opener, open-session.mjs, gives it
//     a first message, and this is the backstop when it still takes none) and no
//     heartbeat of its own came after that open (the marker, else its record's
//     `started`) for RISA_STUCK_NOTIFIED_MIN; asked as `notified` is. A
//     reopened session's pid is new, so it often has no heartbeat at all: unlike the
//     others, this one doesn't need one. A busy command under it doesn't hide it; an
//     open question of its topic does;
//   - quiet: no heartbeat of its own for the limit (RISA_STUCK_MIN, 30), no
//     agent of its topic (as above) with a heartbeat inside the limit (a hung slice agent's
//     old one doesn't count), and nothing running; or
//   - a watch action unhandled: a slice's pending action in the watch's state.json
//     (`actions[n].since`) older than the limit, with no mark for that slice since.
// Nothing running: no unfinished call of its own (an Agent call aside: its agent's
// heartbeat speaks for it) and no `prd` or `backlog` command under its
// pid, `watch --wait` and `ask --wait` aside (they wait for days). And no `running`
// job of its topic (RISA-1469: a slice's check under `risa job` runs outside both
// sessions' process trees; topicJob says which job is its, liveJobs reads a record
// whose runner is gone as lost, so a stale one doesn't count). And no open question
// of its topic (anyone's, the context question too).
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
// backstop's test (land-idle.mjs standingIdleWhy: a standing row, no slice
// worktree, none of its items claimed, nothing runnable) holds for it, says it is
// idle and holding a lane, and offers STUCK_IDLE_OPTIONS: "close it out" runs
// rotate.sh <topic> (no --mid-wave), whose standing close removes it (rm.sh) and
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
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { awaitsAnswer, holdsTopic } from "./asks.mjs";
import { rotationGate, runsPrdCommand } from "./dispatch/dispatch-context.ts";
import { jobState } from "./job.mjs";
import { live } from "./job-watch-rules.mjs";

/** The `session` of the stuck questions and reports: apart from the reopen and context ones. */
export const STUCK_SESSION = "dispatch-stuck";
/** The answers a stuck question offers. */
export const STUCK_OPTIONS = ["rotate it now", "leave it"];
/** The answers the question about an idle standing topic offers (RISA-1124): no mid-wave rotation. */
export const STUCK_IDLE_OPTIONS = ["close it out", "leave it"];

const MIN = 60_000;

/** The settings from ENV: the limit and the tick gap, in ms. */
export function stuckSettings(/** @type {NodeJS.ProcessEnv} */ env = {}, /** @type {number} */ everyS = 60) {
  const num = (/** @type {string} */ k, /** @type {number} */ d) => {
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
 * @returns {"rotate" | "close" | "leave"}
 */
export function stuckAnswer(/** @type {string | null | undefined} */ answer, idle = false) {
  const a = String(answer ?? "")
    .trim()
    .toLowerCase();
  if (idle) return a === STUCK_IDLE_OPTIONS[0] || /^(1|close)\b/.test(a) ? "close" : "leave";
  return a === STUCK_OPTIONS[0] || /^(1|rotate)\b/.test(a) ? "rotate" : "leave";
}

const WAIT = /(?:\bprd(?:\.sh)?\s+watch\b[^;&|]*\s--wait\b|\bprd(?:\.sh)?\s+ask\s+--wait\b)/;

/** Whether a command only waits (`watch … --wait`, `ask --wait`). */
export const onlyWaits = (/** @type {string | null | undefined} */ command) => WAIT.test(command ?? "");

/** Whether a process command line is a tool or backlog command that isn't only a wait. */
export const busyCommand = (/** @type {string} */ args) => runsPrdCommand(args) && !onlyWaits(args);

/**
 * Whether a process under PID (never PID itself) is busy (busyCommand).
 * @param {number} pid @param {Map<number, { ppid: number, args: string }>} table
 */
export function busyUnder(pid, table) {
  /** @type {Map<number, number[]>} */
  const children = new Map();
  for (const [p, row] of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), p]);
  const seen = new Set([pid]);
  const todo = [...(children.get(pid) ?? [])];
  while (todo.length) {
    const p = /** @type {number} */ (todo.pop());
    if (seen.has(p)) continue;
    seen.add(p);
    if (busyCommand(table.get(p)?.args ?? "")) return true;
    todo.push(...(children.get(p) ?? []));
  }
  return false;
}

/**
 * Job records (job.mjs) with their state read: a `waiting` or `running` one whose runner
 * ALIVE says is gone reads `lost` (jobState). A wait (job-watch.mjs, RISA-1708) carries its
 * `watch` (condition and role) and reads `running` while it is live (job-watch-rules.mjs
 * `live`), also `lost` between its runner's death and the tick's re-arm; one stamped
 * `watch.stopAsked` is dropped. Pure, given ALIVE.
 * @param {any[]} records @param {(record: any) => boolean} alive
 * @returns {{ id: string, owner?: string, label?: string, topic?: string, state: string,
 *   watch?: { condition: string, tell: string } }[]}
 */
export const liveJobs = (records, alive) =>
  records
    .filter((r) => !r?.watch?.stopAsked)
    .map((r) => {
      const state = jobState(r, r?.state === "running" || r?.state === "waiting" ? alive(r) : true);
      return {
        id: String(r?.id ?? ""),
        owner: r?.owner,
        label: r?.label,
        topic: r?.topic,
        state: r?.watch && live(r, state) ? "running" : state,
        ...(r?.watch ? { watch: { condition: r.watch.condition, tell: r.watch.tell } } : {}),
      };
    });

const escapeRe = (/** @type {string} */ t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A `running` job of session S's topic (RISA-1469), or null: its `topic`, its owner
 * (the session's name, which its slice agents share), its id (named after the topic's
 * worktree, `<topic>[-<n>]-<yyyymmdd>-<hhmmss>-<hex>`) or its label (the topic as a
 * whole word) names it. A wait (one with `watch`) counts by its `topic` alone, whoever
 * declared it: a planner's or the backlog's wait quiets no orchestrator (RISA-1708). Pure.
 * @param {{ name: string, topic?: string }} s @param {ReturnType<typeof liveJobs>} jobs
 */
export function topicJob(s, jobs) {
  const topic = s.topic ?? "";
  if (!topic) return null;
  const t = escapeRe(topic);
  const id = new RegExp(`^${t}(?:-\\d+)?-\\d{8}-\\d{6}-[0-9a-f]+$`);
  const label = new RegExp(`(?:^|[^\\w-])${t}(?![\\w-])`);
  return (
    jobs.find(
      (j) =>
        j.state === "running" &&
        (j.topic === topic ||
          (!j.watch && (j.owner === s.name || id.test(j.id) || label.test(String(j.label ?? ""))))),
    ) ?? null
  );
}

/**
 * A `running` job of one of TOPIC's slices (RISA-1496), or null: its id is named after
 * the slice's worktree (`<topic>-<n>-<yyyymmdd>-<hhmmss>-<hex>`). Pure.
 * @param {string} topic @param {ReturnType<typeof liveJobs>} jobs
 */
export function sliceJob(topic, jobs) {
  if (!topic) return null;
  const id = new RegExp(`^${escapeRe(topic)}-\\d+-\\d{8}-\\d{6}-[0-9a-f]+$`);
  return jobs.find((j) => j.state === "running" && id.test(j.id)) ?? null;
}

/** This tick's clock reset: now after a gap since the last tick, else the last reset. Pure. */
export function stuckClock(
  /** @type {{ lastTickAt?: number, clockFrom?: number | null } | undefined} */ prev,
  /** @type {number} */ now,
  /** @type {number} */ gapMs,
) {
  const last = typeof prev?.lastTickAt === "number" ? prev.lastTickAt : null;
  if (last !== null && now - last > gapMs) return now;
  return typeof prev?.clockFrom === "number" ? prev.clockFrom : null;
}

const ms = (/** @type {unknown} */ t) => {
  const n = typeof t === "number" ? t : Date.parse(String(t ?? ""));
  return Number.isNaN(n) ? null : n;
};
const latest = (/** @type {unknown[]} */ ts) => {
  const all = ts.map(ms).filter((n) => n !== null);
  return all.length ? Math.max(.../** @type {number[]} */ (all)) : null;
};
const iso = (/** @type {number} */ n) => new Date(n).toISOString();

/** A notification's text: a task notification, or a message from another session or an agent. */
const NOTE =
  /^\s*(?:Another Claude session sent a message:\s*)?<(?:task-notification|cross-session-message|agent-message)\b/;
const textOf = (/** @type {any} */ c) =>
  typeof c === "string"
    ? c
    : Array.isArray(c)
      ? c.map((p) => (typeof p?.text === "string" ? p.text : "")).join("")
      : "";

/**
 * When a transcript's newest event is a delivered notification: its time (ms), or
 * null when a reply (an assistant line) came after it or there is none. TEXT is the
 * transcript's JSONL, or its end (a cut first line is skipped). Pure.
 */
export function notifiedAtOf(/** @type {string} */ text) {
  let note = null;
  let turn = null;
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const t = ms(e?.timestamp);
    if (t === null) continue;
    if (e.type === "assistant") turn = turn === null ? t : Math.max(turn, t);
    else if (
      (e.type === "queue-operation" && e.operation === "enqueue" && NOTE.test(String(e.content ?? ""))) ||
      (e.type === "user" && NOTE.test(textOf(e.message?.content)))
    )
      note = note === null ? t : Math.max(note, t);
  }
  return note !== null && (turn === null || note > turn) ? note : null;
}

/** How much of a transcript's end transcriptNotifiedAt reads. */
const TAIL_BYTES = 512 * 1024;

/** notifiedAtOf a transcript file's end, or null (no file, or unreadable). */
export function transcriptNotifiedAt(/** @type {unknown} */ file) {
  if (typeof file !== "string" || !file) return null;
  let fd;
  try {
    fd = openSync(file, "r");
    const total = fstatSync(fd).size;
    const n = Math.min(TAIL_BYTES, total);
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, total - n);
    return notifiedAtOf(buf.toString("utf8"));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
const mins = (/** @type {number} */ n) => `${Math.max(0, Math.round(n / MIN))}m`;

/** A reopen's flags in a record's command: claude's --continue or --resume (open-session.mjs). */
// An escaped space (printf %q's, inside the prompt) doesn't part arguments.
const REOPEN = /(?:^|[^\\]\s)(?:--continue|--resume|-c|-r)(?:\s|$)/;

/**
 * When a session record says it was reopened on its conversation (RISA-1303): its
 * `reopened` marker (ms; a headless resume's, whose command is `claude --bg <prompt>`,
 * RISA-1313), else its `started` when its command carries --continue or --resume,
 * else null. Pure.
 */
export function reopenedAtOf(
  /** @type {{ command?: string, started?: string, reopened?: string } | null | undefined} */ record,
) {
  const marked = ms(record?.reopened);
  if (marked !== null) return marked;
  if (!REOPEN.test(String(record?.command ?? ""))) return null;
  return ms(record?.started);
}

/**
 * @typedef {{ pid: number, since: number, askId?: string, answer?: "rotate" | "close" | "leave",
 *   idle?: boolean, triedAt?: number, reported?: boolean, gated?: string }} StuckEntry
 *   `idle`: its question was an idle standing topic's (STUCK_IDLE_OPTIONS)
 * @typedef {{ name: string, pid: number, kind?: string, topic?: string, managed?: boolean,
 *   auto?: boolean, live: boolean, rotating?: boolean, notifiedAt?: number | null,
 *   reopenedAt?: number | null }} StuckSession
 *   `notifiedAt`: notifiedAtOf its transcript's end; `reopenedAt`: reopenedAtOf its record
 * @typedef {{ actions?: Record<string, { action: string, since: string }> } | null} WatchState
 * @typedef {{ type: "clear", session: string, askId: string | null }
 *   | { type: "ask", session: string, pid: number, topic: string, text: string, since: number,
 *       options: string[], idle: boolean }
 *   | { type: "answered", session: string, answer: "rotate" | "close" | "leave", askId: string }
 *   | { type: "rotate", session: string, pid: number, topic: string }
 *   | { type: "close", session: string, pid: number, topic: string }
 *   | { type: "gated", session: string, why: string }
 *   | { type: "report", key: string, sessions: string[], text: string }} StuckAction
 */

/**
 * Whether an ask holds TOPIC for the stall watch (asks.mjs holdsTopic: an unwaited card does
 * not), other than its own stuck question EXCEPT. Pure. @param {any[]} asks @param {string} topic
 * @param {string} [except]
 */
export const topicHeld = (asks, topic, except) =>
  asks.some((a) => a.topic === topic && a.id !== except && holdsTopic(a));

/**
 * The stall a watched session is in, or null. Pure.
 * @returns {{ kind: "quiet" | "watch" | "notified" | "reopened", since: number, why: string } | null}
 */
export function stallOf(
  /** @type {StuckSession} */ s,
  /** @type {any[]} */ beats,
  /** @type {{ busy: boolean, job?: boolean, openAsk: boolean, watch: WatchState, marks: { slice: string, at: string }[],
   *   eff: (t: number | null) => number | null, limitMs: number, notifiedMs?: number, now: number,
   *   slices?: any[], sliceJob?: boolean, live?: string[] }} */ f,
) {
  const own = beats.find((h) => !h.agent);
  // Reopened, and no turn of its own since (RISA-1303): it needs no heartbeat, since a
  // reopened session's pid is new; an open question of its topic explains the wait.
  if (typeof s.reopenedAt === "number" && !f.openAsk) {
    const beat = own ? latest([own.firstAt, own.lastStart, own.lastEnd, own.stoppedAt, own.promptAt]) : null;
    const since = /** @type {number} */ (f.eff(s.reopenedAt));
    if ((beat === null || beat <= s.reopenedAt) && f.now - since >= (f.notifiedMs ?? 10 * MIN))
      return {
        kind: "reopened",
        since,
        why: `it was reopened ${mins(f.now - s.reopenedAt)} ago and hasn't taken a turn since (Risa can't wake an idle session; a SendMessage to it may)`,
      };
  }
  if (!own) return null;
  // A slice agent of it with a heartbeat inside the limit: the session waits on it. A
  // headless slice's agent is its own session (`f.slices`: those sessions' records, RISA-1496).
  const agentRecent = [...beats.filter((h) => h.agent), ...(f.slices ?? [])].some((h) => {
    const t = f.eff(latest([h.lastStart, h.lastEnd, h.stoppedAt]));
    return t !== null && f.now - t < f.limitMs;
  });
  // A notification after its turn ended, and nothing since: no busy command or open
  // question explains that (RISA-1033). An active slice agent does: a waiting
  // orchestrator's transcript ends on a notification, often its agent's (RISA-1478), and
  // so does a slice's running job: its agent waits on it, its stop recorded (RISA-1496).
  const turn = latest([own.lastStart, own.lastEnd, own.stoppedAt]);
  if (
    typeof s.notifiedAt === "number" &&
    !agentRecent &&
    !f.sliceJob &&
    own.stoppedAt &&
    !Object.keys(own.running ?? {}).length &&
    (turn === null || s.notifiedAt > turn)
  ) {
    const since = /** @type {number} */ (f.eff(s.notifiedAt));
    if (f.now - since >= (f.notifiedMs ?? 10 * MIN))
      return {
        kind: "notified",
        since,
        why: `a notification reached it ${mins(f.now - s.notifiedAt)} ago and it hasn't taken a turn since (Risa can't wake an idle session; a SendMessage to it may)`,
      };
  }
  const calls = Object.values(own.running ?? {}).filter(
    (c) => !["Agent", "Task"].includes(c?.tool) && !onlyWaits(c?.command),
  );
  if (f.busy || f.job || calls.length || f.openAsk) return null;
  const last = f.eff(latest([own.lastStart, own.lastEnd, own.stoppedAt]));
  if (last !== null && !agentRecent && f.now - last >= f.limitMs)
    return {
      kind: "quiet",
      since: last,
      why: `no tool call for ${mins(f.now - last)}, no agent of it active and nothing running`,
    };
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
 * This tick's stuck actions, in the order to apply them. Pure.
 * @param {{ sessions: StuckSession[], heartbeats?: any[], running?: Set<string>,
 *   jobs?: ReturnType<typeof liveJobs>, asks?: any[],
 *   watch?: Record<string, { state: WatchState, marks: { slice: string, at: string }[], live?: string[] }>,
 *   entries?: Record<string, StuckEntry>, reported?: string[], paused?: boolean,
 *   clockFrom?: number | null, limitMs: number, notifiedMs?: number, now: number,
 *   gates?: import("./dispatch/dispatch-context.ts").RotationGates,
 *   idleWhy?: (topic: string) => string | null }} facts `heartbeats`: every
 *   record (heartbeat.mjs), stale ones too; `running`: sessions with a busy command under
 *   them; `jobs`: every job record, its state read (liveJobs; a running one of a
 *   session's topic, topicJob, counts as running, RISA-1469); `asks`: every ask; `watch`: each topic's watch state and marks,
 *   and `live`, its slice numbers with a worktree (unset: every action counts); `gates`: what stops
 *   a rotation on this machine (rotationGate); `idleWhy`: why a standing topic sits idle
 *   (land-idle.mjs standingIdleWhy), or null; asked only for a question about to be filed
 * @returns {StuckAction[]}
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
}) {
  if (paused) return [];
  /** @type {StuckAction[]} */
  const actions = [];
  const byId = new Map(asks.map((a) => [a.id, a]));
  const openOf = (/** @type {StuckEntry | undefined} */ e) => {
    const a = e?.askId ? byId.get(e.askId) : null;
    return a && awaitsAnswer(a) ? /** @type {string} */ (e?.askId) : null;
  };
  const eff = (/** @type {number | null} */ t) =>
    t === null ? clockFrom : clockFrom === null ? t : Math.max(t, clockFrom);
  const watched = sessions.filter(
    (s) => s.live && s.managed && s.auto && s.kind === "prd" && s.topic && !s.rotating,
  );

  /** @type {{ s: StuckSession, stall: NonNullable<ReturnType<typeof stallOf>> }[]} */
  const fresh = [];
  /** @type {Set<string>} */
  const stuck = new Set();
  for (const s of watched) {
    const topic = /** @type {string} */ (s.topic);
    const e = entries[s.name]?.pid === s.pid ? entries[s.name] : undefined;
    // A live headless slice session of the topic: its own heartbeat is its agent's (RISA-1496).
    const sliceName = new RegExp(`^slice-${escapeRe(topic)}-\\d+$`);
    const slices = heartbeats.filter(
      (h) =>
        !h.agent &&
        sliceName.test(String(h.session ?? "")) &&
        sessions.some((x) => x.live && x.name === h.session && x.pid === h.pid),
    );
    const stall = stallOf(
      s,
      heartbeats.filter((h) => h.session === s.name && h.pid === s.pid),
      {
        busy: running.has(s.name),
        job: topicJob(s, jobs) !== null,
        sliceJob: sliceJob(topic, jobs) !== null,
        openAsk: topicHeld(asks, topic, e?.askId),
        watch: watch[topic]?.state ?? null,
        marks: watch[topic]?.marks ?? [],
        live: watch[topic]?.live,
        eff,
        limitMs,
        notifiedMs,
        now,
        slices,
      },
    );
    if (!stall) continue;
    if (!e) {
      fresh.push({ s, stall });
      continue;
    }
    stuck.add(s.name);
    let answer = e.answer ?? null;
    if (!answer && e.askId) {
      const a = byId.get(e.askId);
      if (a && awaitsAnswer(a)) continue;
      answer = a?.answeredAt ? stuckAnswer(a.answer, e.idle === true) : "leave";
      actions.push({ type: "answered", session: s.name, answer, askId: e.askId });
    }
    if ((answer === "rotate" || answer === "close") && !(e.triedAt && now - e.triedAt < limitMs)) {
      const gated = rotationGate(s.kind, gates, topic);
      actions.push(
        gated
          ? { type: "gated", session: s.name, why: gated }
          : { type: answer, session: s.name, pid: s.pid, topic },
      );
    }
  }

  // An entry whose stall is over, or whose session is gone or another, clears first.
  const clears = Object.entries(entries)
    .filter(([session]) => !stuck.has(session))
    .map(([session, e]) => /** @type {StuckAction} */ ({ type: "clear", session, askId: openOf(e) }));
  actions.unshift(...clears);

  // Several quiet (or notified, or reopened) at once: one report, no question.
  const quiet = fresh.filter((f) => ["quiet", "notified", "reopened"].includes(f.stall.kind));
  const together = quiet.filter((a) =>
    quiet.some((b) => b !== a && Math.abs(a.stall.since - b.stall.since) <= limitMs),
  );
  if (together.length >= 2) {
    const names = together.map((t) => t.s.name).sort();
    const since = Math.min(...together.map((t) => t.stall.since));
    const key = `${names.join(",")}@${iso(since)}`;
    if (!reported.includes(key))
      actions.push({
        type: "report",
        key,
        sessions: names,
        text: `${names.join(", ")} went quiet together since ${iso(since)}: a usage limit or a network loss? No question asked; nothing is rotated`,
      });
  }
  for (const { s, stall } of fresh) {
    if (together.some((t) => t.s === s)) continue;
    const topic = /** @type {string} */ (s.topic);
    const idle = idleWhy(topic);
    actions.push({
      type: "ask",
      session: s.name,
      pid: s.pid,
      topic,
      since: stall.since,
      text: idle
        ? `${s.name} is idle and holding a lane: ${topic} is a standing topic with no slice in flight and nothing runnable (${idle}); ${stall.why}. Close it out (risa rm), or leave it?`
        : `${s.name} looks stuck: ${stall.why}. Rotate it now (mid-wave), or leave it?`,
      options: idle ? STUCK_IDLE_OPTIONS : STUCK_OPTIONS,
      idle: !!idle,
    });
  }
  return actions;
}
