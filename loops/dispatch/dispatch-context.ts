// The dispatcher's context follow-up: what it does about a managed orchestrator,
// backlog or inbox session that stays over the hard context limit
// (RISA_CONTEXT_HARD_LIMIT, 225k; the hook alone handles the soft and urgent ones; a
// backlog or inbox session has no hard limit of its own and takes this one). Pure: the tick (dispatch.mjs) gathers the
// size records, session records, asks and running commands, and acts.
//
// For a live managed orchestrator, backlog or inbox session over the hard limit with no keep:
//   1. the wait (RISA_CONTEXT_NUDGE_MIN, 15) after `hardOverAt`: a nudge,
//      left in the size record for the hook to deliver at the next tool call;
//   2. the same wait after its delivery: one defaulting question. An
//      orchestrator's or the inbox session's defaults to "rotate it now"; a backlog session's to "leave
//      it" (its limit is soft: no answer means keep going). A nudge never
//      delivered (the session is inside one long command) never gets this far;
//   3. on "rotate it now", the rotation at the first tick with no `prd` or
//      `backlog` command under the session (a backlog write commits in the
//      main checkout). `ask --wait` doesn't count: it can wait for days, and the
//      fresh session finds the answer in the asks queue. Nor does the message
//      waiter (`messages --wait`): every session keeps one from its start (a
//      backlog session's reads only its own folder while a coordinator is live,
//      `message-front.ts`), and it never counts as a command under the session (the
//      undelivered messages stay in the store). An orchestrator rotates
//      mid-wave; a backlog session into a fresh one, with its brief only when it
//      was written after the nudge's delivery; the inbox session into a fresh
//      one, with no brief.
//      A refusal is reported once and tried again only after the wait;
//   4. on "leave it", an unclear answer or a dismissal: nothing more until the
//      session ends, even if it dips under the limit and crosses it again.
//
// A session that drops under the hard limit (unless left alone) or ends clears its
// entry and dismisses its open question. The entry is `context` in the
// dispatcher's state; its asks carry the session CONTEXT_SESSION, so the reopen
// question's matching (session "dispatch") never sees them.
import { awaitsAnswer } from "../attention/door.ts";
import { kilo } from "../sessions/door.ts";
import type { Handed } from "./handed.ts";

/** The `session` of the context questions: not DISPATCH_SESSION, so a reopen never reads one. */
export const CONTEXT_SESSION = "dispatch-context";
/** The answers a context question offers. */
export const CONTEXT_OPTIONS = ["rotate it now", "leave it"];

/** What a session kind's question takes with no answer: a backlog session keeps going. */
export const contextDefault = (kind: string | undefined) =>
  kind === "backlog" ? CONTEXT_OPTIONS[1] : CONTEXT_OPTIONS[0];

export type ContextEntry = {
  pid: number;
  askId?: string;
  answer?: "rotate" | "leave";
  triedAt?: number;
  reported?: boolean;
  gated?: string;
};
export type ContextSession = {
  name: string;
  pid: number;
  kind?: string;
  topic?: string;
  managed?: boolean;
  live: boolean;
  rotating?: boolean;
};
export type ContextAction =
  | { type: "clear"; session: string; askId: string | null }
  | { type: "nudge"; session: string; pid: number }
  | { type: "ask"; session: string; pid: number; topic: string; text: string; recommend: string }
  | { type: "answered"; session: string; pid: number; answer: "rotate" | "leave"; askId: string }
  | { type: "hold"; session: string }
  | { type: "gated"; session: string; why: string }
  | { type: "rotate"; session: string; pid: number; topic: string }
  | { type: "rotate-backlog"; session: string; pid: number; topic: string; brief: boolean }
  | { type: "rotate-inbox"; session: string; pid: number; topic: string };

/**
 * What stops the automatic rotations here (RISA-1084): `project`, the project's home is
 * another machine's (or unreadable); `inbox`, the inbox session's own gate (home.ts's
 * `inboxWhy`); `lanes`, the topics this machine holds a running claim for in this project
 * away from its home (fleet-placement-2): their sessions pass `project`. Null or absent: none.
 */
export type RotationGates = { project?: string | null; inbox?: string | null; lanes?: string[] };

/**
 * Why a session of KIND (and TOPIC) isn't rotated into a fresh one here, or null. The inbox
 * session reads its own gate; a claimed lane's session is never held by `project`.
 */
export const rotationGate = (
  kind: string | undefined,
  gates: RotationGates = {},
  topic: string | null | undefined = null,
) =>
  kind === "inbox"
    ? gates.inbox || null
    : topic && gates.lanes?.includes(topic)
      ? null
      : gates.project || null;

/** What a context question's answer means; anything unclear leaves the session alone. */
export function contextAnswer(answer: string | null | undefined) {
  const a = String(answer ?? "")
    .trim()
    .toLowerCase();
  return a === CONTEXT_OPTIONS[0] || /^(1|rotate)\b/.test(a) ? "rotate" : "leave";
}

export const contextQuestion = (session: string, size: number, kind: string | undefined) =>
  kind === "backlog"
    ? `${session} is at ${kilo(size)} context: hand it off, or leave it running (no answer keeps it going)?`
    : `${session} is at ${kilo(size)} context and hasn't rotated`;

const PRD_COMMAND =
  /(?:\bpnpm(?:\.c?js)?\s+(?:run\s+)?(?:prd|backlog)\b|(?:backlog\/backlog\.mjs|commands\/backlog-front\.ts)\b|(?:^|[\s;&|('"\x60])(?:\S*\/bin\/)?risa(?=\s))([^;&|]*)/g;

/** Whether a command's arguments ("watch x --wait") are a wait a rotation may cut. */
const isWait = (rest: string) =>
  /^\s*(?:(?:ask|messages?)\s+--wait|wait\s+any)\b/.test(rest) || /^\s*watch\b[^;&|]*\s--wait\b/.test(rest);

/**
 * Whether a command line runs a `risa`, `prd` or `backlog` command that a rotation must not
 * cut: a shell line naming one, or a process of the front door or a route's file
 * (COMMANDLINEARGS). A wait on a question, a message or a watch never counts.
 */
export function runsPrdCommand(args: string, commandLineArgs: CommandOf) {
  if ([...(args ?? "").matchAll(PRD_COMMAND)].some((m) => !isWait(m[1]))) return true;
  const command = commandLineArgs(args ?? "");
  return command !== null && !isWait(command);
}

export type CommandOf = Handed["commandLineArgs"];

/** Whether a process under PID (never PID itself: its arguments hold the prompt) runs one. */
export function commandUnder(
  pid: number,
  table: Map<number, { ppid: number; args: string }>,
  commandLineArgs: CommandOf,
) {
  const children: Map<number, number[]> = new Map();
  for (const [p, row] of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), p]);
  const seen = new Set([pid]);
  const todo = [...(children.get(pid) ?? [])];
  while (todo.length) {
    const p = todo.pop() as number;
    if (seen.has(p)) continue;
    seen.add(p);
    if (runsPrdCommand(table.get(p)?.args ?? "", commandLineArgs)) return true;
    todo.push(...(children.get(p) ?? []));
  }
  return false;
}

/**
 * This tick's context actions, in the order to apply them. `briefs`: a session's usable brief
 * file, by when it was written (ms); `inboxLimit`: the inbox session's follow-up limit,
 * else `limit`; `gates`: what stops a rotation on this machine (rotationGate)
 */
export function contextDecision({
  sessions,
  sizes = {},
  entries = {},
  asks = {},
  running = new Set(),
  briefs = {},
  paused = false,
  limit,
  inboxLimit = limit,
  waitMs,
  now,
  gates = {},
}: {
  sessions: ContextSession[];
  sizes?: Record<string, any>;
  entries?: Record<string, ContextEntry>;
  asks?: Record<string, any>;
  running?: Set<string>;
  briefs?: Record<string, number>;
  paused?: boolean;
  limit: number;
  inboxLimit?: number;
  waitMs: number;
  now: number;
  gates?: RotationGates;
}): ContextAction[] {
  // `limit` is the hard limit.
  if (paused) return [];
  const actions: ContextAction[] = [];
  const openAsk = (e: ContextEntry) => {
    const ask = e.askId ? asks[e.askId] : null;
    return ask && awaitsAnswer(ask) ? (e.askId as string) : null;
  };
  const watched = new Map(
    sessions
      .filter(
        (s) =>
          s.live &&
          s.managed &&
          ((s.kind === "prd" && s.topic) || s.kind === "backlog" || s.kind === "inbox"),
      )
      .map((s) => [s.name, s]),
  );
  for (const [session, e] of Object.entries(entries)) {
    const s = watched.get(session);
    if (!s || s.pid !== e.pid) actions.push({ type: "clear", session, askId: openAsk(e) });
  }

  for (const s of watched.values()) {
    const session = s.name;
    const pid = s.pid;
    // A backlog or inbox session has no topic: its questions and reports go under its name.
    const topic = s.kind === "prd" ? (s.topic as string) : session;
    const e = entries[session]?.pid === pid ? entries[session] : null;
    const rec = sizes[session]?.pid === pid ? sizes[session] : null;
    const hard = s.kind === "inbox" ? inboxLimit : limit;
    if (!(typeof rec?.size === "number" && rec.size > hard)) {
      if (e && e.answer !== "leave") actions.push({ type: "clear", session, askId: openAsk(e) });
      continue;
    }
    if (s.rotating) continue;

    let answer = e?.answer ?? null;
    if (!answer && e?.askId) {
      const ask = asks[e.askId];
      if (ask && awaitsAnswer(ask)) continue;
      answer = ask?.answeredAt ? contextAnswer(ask.answer) : "leave";
      actions.push({ type: "answered", session, pid, answer, askId: e.askId });
    }
    if (answer === "leave") continue;
    if (rec.keep && Date.parse(rec.keep.until) > now) continue;

    if (answer === "rotate") {
      if (e?.triedAt && now - e.triedAt < waitMs) continue;
      const gated = rotationGate(s.kind, gates, s.topic);
      if (gated) actions.push({ type: "gated", session, why: gated });
      else if (running.has(session)) actions.push({ type: "hold", session });
      else if (s.kind === "backlog") {
        const delivered = Date.parse(rec.nudgeDeliveredAt ?? "");
        const brief = briefs[session] !== undefined && briefs[session] > delivered;
        actions.push({ type: "rotate-backlog", session, pid, topic, brief });
      } else if (s.kind === "inbox") actions.push({ type: "rotate-inbox", session, pid, topic });
      else actions.push({ type: "rotate", session, pid, topic });
      continue;
    }
    if (rec.nudgeDeliveredAt) {
      if (now - Date.parse(rec.nudgeDeliveredAt) >= waitMs)
        actions.push({
          type: "ask",
          session,
          pid,
          topic,
          text: contextQuestion(session, rec.size, s.kind),
          recommend: contextDefault(s.kind),
        });
    } else if (!rec.nudgeAt && rec.hardOverAt && now - Date.parse(rec.hardOverAt) >= waitMs)
      actions.push({ type: "nudge", session, pid });
  }
  return actions;
}
