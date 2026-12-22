// The dispatcher's stuck-orchestrator follow-up (B-408): an orchestrator can't
// watch itself, so the tick (dispatch.mjs) does. Pure (transcriptNotifiedAt aside:
// it reads a transcript's end): the tick gathers the session records, heartbeats
// (heartbeat.ts), the commands under each session, the asks and the watch's files
// (sessions/watch.ts), and acts.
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
//     `--resume` in its command; reopenedAtOf: the opener, sessions/open-session.ts, gives it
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
// backstop's test (landing/land-idle.ts standingIdleWhy: a standing row, no slice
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
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { awaitsAnswer, holdsTopic } from "../asks/asks.ts";
import { toldOf } from "../asks/wait-rules.ts";
import { rotationGate, runsPrdCommand } from "./dispatch-context.ts";
import { jobState, liveWait as live } from "../jobs/door.ts";
import type { JobRecord } from "../jobs/door.ts";
import type { RotationGates } from "./dispatch-context.ts";

/** The `session` of the stuck questions and reports: apart from the reopen and context ones. */
export const STUCK_SESSION = "dispatch-stuck";
/** The answers a stuck question offers. */
export const STUCK_OPTIONS = ["rotate it now", "leave it"];
/** The answers the question about an idle standing topic offers (RISA-1124): no mid-wave rotation. */
export const STUCK_IDLE_OPTIONS = ["close it out", "leave it"];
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

const WAIT =
  /(?:\bprd(?:\.sh)?|\brisa|\bcli\.ts)\s+(?:(?:watch|ask|messages)\b[^;&|]*\s--wait\b|wait\s+any\b(?![^'"]*(?:&&|;)\s*[^\s'"]))/;

/** Whether a command only waits (`watch … --wait`, `ask … --wait`, `messages … --wait`, `wait any`). */
export const onlyWaits = (command: string | null | undefined) => WAIT.test(command ?? "");

/** Whether a process command line is a tool or backlog command that isn't only a wait. */
export const busyCommand = (args: string) => runsPrdCommand(args) && !onlyWaits(args);

/**
 * Whether a process under PID (never PID itself) is busy (busyCommand).
 */
export const busyUnder = (pid: number, table: Map<number, { ppid: number; args: string }>) =>
  under(pid, table).some((p) => busyCommand(table.get(p)?.args ?? ""));

/** The processes under PID (never PID itself). */
function under(pid: number, table: Map<number, { ppid: number; args: string }>) {
  const children: Map<number, number[]> = new Map();
  for (const [p, row] of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), p]);
  const seen = new Set([pid]);
  const out: number[] = [];
  const todo = [...(children.get(pid) ?? [])];
  while (todo.length) {
    const p = todo.pop() as number;
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
    todo.push(...(children.get(p) ?? []));
  }
  return out;
}

/** A command line with quotes and backslashes stripped: Claude Code's shell re-quotes it. */
const unquoted = (t: string) =>
  String(t ?? "")
    .replace(/["'\\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
/** A background command's match key: its first line, unquoted, its first 60 characters. */
const bare = (t: string) => unquoted(String(t ?? "").split("\n")[0]).slice(0, 60);

/**
 * Whether a background command of session PID's heartbeats BEATS (its own or an agent's;
 * other pids' are stale) still runs (RISA-1641, RISA-2261, RISA-2603): a `background`
 * entry that isn't only a wait (onlyWaits) whose first line (quotes and backslashes
 * stripped, its first 60 characters) a process under PID's args contain. One whose
 * process is gone doesn't count, its notification come or not. Pure.
 */
export function liveBackground(
  beats: any[],
  pid: number,
  table: Map<number, { ppid: number; args: string }>,
) {
  const keys = beats
    .filter((h) => h?.pid === pid)
    .flatMap((h) => Object.values<any>(h.background ?? {}))
    .map((b) => String(b?.command ?? ""))
    .filter((c) => c && !onlyWaits(c))
    .map(bare)
    .filter(Boolean);
  if (!keys.length) return false;
  const args = under(pid, table).map((p) => unquoted(table.get(p)?.args ?? ""));
  return keys.some((k) => args.some((a) => a.includes(k)));
}

/**
 * The sessions with a background command still running (liveBackground): each of SESSIONS
 * (the watched ones) and each live headless `slice-<topic>-<n>` of a watched topic. An
 * unreadable TABLE (null) holds every one. Pure.
 */
export function backgroundSessions(
  watched: { name: string; pid: number; topic?: string }[],
  all: { name: string; pid: number; live?: boolean }[],
  heartbeats: any[],
  table: Map<number, { ppid: number; args: string }> | null,
) {
  const topics = watched.map((s) => s.topic).filter((t): t is string => !!t);
  const slice = (n: string) => topics.some((t) => new RegExp(`^slice-${escapeRe(t)}-\\d+$`).test(n));
  const candidates = [...watched, ...all.filter((s) => s.live && slice(s.name))];
  const out = new Set<string>();
  for (const s of candidates)
    if (
      !table ||
      liveBackground(
        heartbeats.filter((h) => h.session === s.name),
        s.pid,
        table,
      )
    )
      out.add(s.name);
  return out;
}

/**
 * Job records (jobs/door.ts) with their state read: a `waiting` or `running` one whose runner
 * (ALIVE, tests' stand-in for looking) is gone reads `lost` (jobState). A wait (RISA-1708) carries its
 * `watch` (condition and role) and reads `running` while it is live (jobs'
 * `liveWait`), also `lost` between its runner's death and the tick's re-arm; one stamped
 * `watch.stopAsked` is dropped. Pure, given ALIVE.
 */
export const liveJobs = (
  records: JobRecord[],
  alive?: (record: JobRecord) => boolean,
): {
  id: string;
  owner?: string;
  label?: string;
  topic?: string;
  state: string;
  watch?: { condition: string; tell: string };
}[] =>
  records
    .filter((r) => !r.watch?.stopAsked)
    .map((r) => {
      const state = jobState(r, alive?.(r));
      const topic = r.data?.topic;
      return {
        id: String(r.id ?? ""),
        owner: r.owner,
        label: r.label,
        topic: typeof topic === "string" ? topic : undefined,
        state: r.watch && live(r, state) ? "running" : state,
        ...(r.watch ? { watch: { condition: r.watch.condition, tell: toldOf(r).tell ?? "" } } : {}),
      };
    });

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A `running` job of session S's topic (RISA-1469), or null: its `topic`, its owner
 * (the session's name, which its slice agents share), its id (named after the topic's
 * worktree, `<topic>[-<n>]-<yyyymmdd>-<hhmmss>-<hex>`) or its label (the topic as a
 * whole word) names it. A wait (one with `watch`) counts by its `topic` alone, whoever
 * declared it: a planner's or the backlog's wait quiets no orchestrator (RISA-1708). Pure.
 */
export function topicJob(s: { name: string; topic?: string }, jobs: ReturnType<typeof liveJobs>) {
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
 */
export function sliceJob(topic: string, jobs: ReturnType<typeof liveJobs>) {
  if (!topic) return null;
  const id = new RegExp(`^${escapeRe(topic)}-\\d+-\\d{8}-\\d{6}-[0-9a-f]+$`);
  return jobs.find((j) => j.state === "running" && id.test(j.id)) ?? null;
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

/** A notification's text: a task notification, or a message from another session or an agent. */
const NOTE =
  /^\s*(?:Another Claude session sent a message:\s*)?<(?:task-notification|cross-session-message|agent-message)\b/;
const textOf = (c: any) =>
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
export function notifiedAtOf(text: string) {
  let note = null;
  let turn = null;
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      // fallback: a torn line (the tail's cut first, or one mid-write)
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
export function transcriptNotifiedAt(file: unknown) {
  if (typeof file !== "string" || !file) return null;
  let fd;
  try {
    fd = openSync(file, "r");
    const total = fstatSync(fd).size;
    const n = Math.min(TAIL_BYTES, total);
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, total - n);
    return notifiedAtOf(buf.toString("utf8"));
  } catch (e) {
    // fallback: no transcript (yet, or any more)
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`dispatch-stuck: ${file} unreadable: ${(e as Error).message}`);
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
const mins = (n: number) => `${Math.max(0, Math.round(n / MIN))}m`;

/** A reopen's flags in a record's command: claude's --continue or --resume (sessions/open-session.ts). */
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
 * `notifiedAt`: notifiedAtOf its transcript's end; `reopenedAt`: reopenedAtOf its record;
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

/**
 * The stall a watched session is in, or null. Pure.
 */
export function stallOf(
  s: StuckSession,
  beats: any[],
  f: {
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
    live?: string[];
    background?: boolean;
    held?: boolean;
  },
): { kind: "quiet" | "watch" | "notified" | "reopened"; since: number; why: string } | null {
  const own = beats.find((h) => !h.agent);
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
  // A notification after its turn ended, and nothing since: no busy command or open
  // question explains that (RISA-1033). An active slice agent does: a waiting
  // orchestrator's transcript ends on a notification, often its agent's (RISA-1478), and
  // so does a slice's running job: its agent waits on it, its stop recorded (RISA-1496).
  const turn = latest([own.lastStart, own.lastEnd, own.stoppedAt]);
  if (
    ownT(s.notifiedAt ?? null) !== null &&
    !agentRecent &&
    !f.sliceJob &&
    own.stoppedAt &&
    !Object.keys(own.running ?? {}).length &&
    (turn === null || (s.notifiedAt as number) > turn)
  ) {
    const notifiedAt = s.notifiedAt as number;
    const since = f.eff(notifiedAt) as number;
    if (f.now - since >= (f.notifiedMs ?? 10 * MIN))
      return {
        kind: "notified",
        since,
        why: `a notification reached it ${mins(f.now - notifiedAt)} ago and it hasn't taken a turn since (Risa can't wake an idle session; a SendMessage to it may)`,
      };
  }
  const calls = Object.values<any>(own.running ?? {}).filter(
    (c) => !["Agent", "Task"].includes(c?.tool) && !onlyWaits(c?.command),
  );
  if (f.busy || f.job || f.background || calls.length || f.openAsk) return null;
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

/**
 * This tick's stuck actions, in the order to apply them. Pure. The facts: `heartbeats`: every
 *   record (heartbeat.ts), stale ones too; `running`: sessions with a busy command under
 *   them; `jobs`: every job record, its state read (liveJobs; a running one of a
 *   session's topic, topicJob, counts as running, RISA-1469); `asks`: every ask; `watch`: each topic's watch state and marks,
 *   and `live`, its slice numbers with a worktree (unset: every action counts); `gates`: what stops
 *   a rotation on this machine (rotationGate); `idleWhy`: why a standing topic sits idle
 *   (landing/land-idle.ts standingIdleWhy), or null; asked only for a question about to be filed;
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
}: {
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
}): StuckAction[] {
  if (paused) return [];
  const actions: StuckAction[] = [];
  const byId = new Map(asks.map((a) => [a.id, a]));
  const openOf = (e: StuckEntry | undefined) => {
    const a = e?.askId ? byId.get(e.askId) : null;
    return a && awaitsAnswer(a) ? (e?.askId as string) : null;
  };
  const eff = (t: number | null) =>
    t === null ? clockFrom : clockFrom === null ? t : Math.max(t, clockFrom);
  const watched = sessions.filter(stuckWatched);

  const fresh: { s: StuckSession; stall: NonNullable<ReturnType<typeof stallOf>> }[] = [];
  const stuck: Set<string> = new Set();
  for (const s of watched) {
    const topic = s.topic as string;
    const e = entries[s.name]?.pid === s.pid ? entries[s.name] : undefined;
    // A planner: the quiet rule alone (RISA-2225), its subagents' heartbeats its own beats'.
    const planner = s.kind === "plan";
    // A live headless slice session of the topic: its own heartbeat is its agent's
    // (RISA-1496), and its agents' (its code skeptic, a rework agent) are its too (RISA-2643).
    const sliceName = new RegExp(`^slice-${escapeRe(topic)}-\\d+$`);
    const slices = heartbeats.filter(
      (h) =>
        !planner &&
        sliceName.test(String(h.session ?? "")) &&
        sessions.some((x) => x.live && x.name === h.session && x.pid === h.pid),
    );
    const sliceActive = !planner && sliceAtWork(slices, background, eff, now, limitMs);
    const stall = stallOf(
      planner ? { ...s, notifiedAt: null, reopenedAt: null } : s,
      heartbeats.filter((h) => h.session === s.name && h.pid === s.pid),
      {
        busy: running.has(s.name),
        job: topicJob(s, jobs) !== null,
        sliceJob: !planner && sliceJob(topic, jobs) !== null,
        openAsk: topicHeld(asks, topic, e?.askId),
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
      // A planner's question offers no rotation: any answer leaves it.
      answer = a?.answeredAt && !planner ? stuckAnswer(a.answer, e.idle === true) : "leave";
      actions.push({ type: "answered", session: s.name, answer, askId: e.askId });
    }
    if (
      !planner &&
      (answer === "rotate" || answer === "close") &&
      !(e.triedAt && now - e.triedAt < limitMs)
    ) {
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
    .map(([session, e]) => ({ type: "clear", session, askId: openOf(e) }) as StuckAction);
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
    const topic = s.topic as string;
    if (s.kind === "plan") {
      actions.push({
        type: "ask",
        session: s.name,
        pid: s.pid,
        topic,
        since: stall.since,
        text: `${s.name} looks stuck: ${stall.why}. A planner idle on its plan skeptic whose agent died never hears back: tell it to run its plan skeptic again (SendMessage ${s.name}), or leave it?`,
        options: STUCK_PLAN_OPTIONS,
        idle: false,
      });
      continue;
    }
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
