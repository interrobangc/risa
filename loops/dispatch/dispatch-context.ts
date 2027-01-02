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
// An area's lead (a backlog session of role `lead`, RISA-1427) starts at its own hard limit, is nudged the same way
// and is then rotated with no question, as its notes hold what the next one needs.
//
// A session that drops under the hard limit (unless left alone) or ends clears its
// entry and dismisses its open question. The entry is `context` in the
// dispatcher's state; its asks carry the session CONTEXT_SESSION, so the reopen
// question's matching (session "dispatch") never sees them.
import { awaitsAnswer } from "../attention/door.ts";
import { isLead, kilo } from "../sessions/door.ts";
import { COORDINATOR_KIND, TENDER_KIND } from "../shared/dispatch-names.ts";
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
  role?: string;
  /** A lead's (`--here`): the one machine it runs on. */
  leadHere?: string;
  topic?: string;
  managed?: boolean;
  live: boolean;
  rotating?: boolean;
};
export type ContextAction =
  | { type: "clear"; session: string; askId: string | null }
  | { type: "nudge"; session: string; pid: number; limit: number }
  | { type: "ask"; session: string; pid: number; topic: string; text: string; recommend: string }
  | { type: "answered"; session: string; pid: number; answer: "rotate" | "leave"; askId: string }
  | { type: "hold"; session: string }
  | { type: "gated"; session: string; pid: number; why: string }
  | { type: "rotate"; session: string; pid: number; topic: string }
  | { type: "rotate-backlog"; session: string; pid: number; topic: string; brief: boolean }
  | { type: "rotate-inbox"; session: string; pid: number; topic: string };

/**
 * What stops the automatic rotations here (RISA-1084): `project`, another machine leads the
 * project (or nobody says who does), which holds its standing sessions' rotations; `inbox`, the
 * inbox session's own gate (the lead step's `inboxWhy`). Null or absent: none.
 */
export type RotationGates = {
  project?: string | null;
  inbox?: string | null;
  /** The repo's work switch is off: what holds a lead kept on one machine, which no other gate does. */
  workOff?: string | null;
  /** By kind, over `project`: whose each standing session is, where each has a seat of its own (step-seats.ts). */
  seats?: Record<string, string | null>;
};

/**
 * Why a session of KIND (and TOPIC) isn't rotated into a fresh one here, or null. The inbox
 * session reads its own gate; a topic's session is its own machine's, never held by `project`.
 */
export const rotationGate = (
  kind: string | undefined,
  gates: RotationGates = {},
  topic: string | null | undefined = null,
) =>
  kind === "inbox"
    ? gates.inbox || null
    : topic || !STANDING.has(kind ?? "")
      ? null
      : (gates.seats ? gates.seats[kind ?? ""] : gates.project) || null;

/** The kinds the lead alone keeps: one per project, never a topic's own. */
const STANDING = new Set(["backlog", COORDINATOR_KIND, TENDER_KIND]);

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

/** What a tick's context actions are decided from (contextDecision). */
export type ContextDecisionFacts = {
  sessions: ContextSession[];
  sizes?: Record<string, any>;
  entries?: Record<string, ContextEntry>;
  asks?: Record<string, any>;
  running?: Set<string>;
  briefs?: Record<string, number>;
  paused?: boolean;
  limit: number;
  inboxLimit?: number;
  leadLimit?: number;
  waitMs: number;
  now: number;
  gates?: RotationGates;
};

/** What the answer "rotate" on S's question does now. */
function rotateNow(
  s: ContextSession,
  topic: string,
  rec: any,
  { gates, running, briefs }: { gates: RotationGates; running: Set<string>; briefs: Record<string, number> },
): ContextAction {
  const { name: session, pid } = s;
  // A lead kept on one machine is that machine's, whichever leads the project.
  const gated = s.leadHere ? (gates.workOff ?? null) : rotationGate(s.kind, gates, s.topic);
  if (gated) return { type: "gated", session, pid, why: gated };
  if (running.has(session)) return { type: "hold", session };
  if (s.kind === "inbox") return { type: "rotate-inbox", session, pid, topic };
  if (s.kind !== "backlog") return { type: "rotate", session, pid, topic };
  const delivered = Date.parse(rec.nudgeDeliveredAt ?? "");
  const brief = briefs[session] !== undefined && briefs[session] > delivered;
  return { type: "rotate-backlog", session, pid, topic, brief };
}

/** What S, whose size REC says is over its LIMIT, needs now; E: its entry. */
function overLimit(
  s: ContextSession,
  rec: any,
  limit: number,
  e: ContextEntry | null,
  facts: Required<Pick<ContextDecisionFacts, "asks" | "running" | "briefs" | "waitMs" | "now" | "gates">>,
): ContextAction[] {
  const { asks, waitMs, now } = facts;
  if (s.rotating) return [];
  const { name: session, pid } = s;
  // A backlog or inbox session has no topic: its questions and reports go under its name.
  const topic = s.kind === "prd" ? (s.topic as string) : session;
  const actions: ContextAction[] = [];
  let answer = e?.answer ?? null;
  if (!answer && e?.askId) {
    const ask = asks[e.askId];
    if (ask && awaitsAnswer(ask)) return [];
    answer = ask?.answeredAt ? contextAnswer(ask.answer) : "leave";
    actions.push({ type: "answered", session, pid, answer, askId: e.askId });
  }
  // A lead is asked nothing: its nudge given and its time up, it is rotated.
  if (isLead(s) && rec.nudgeDeliveredAt && now - Date.parse(rec.nudgeDeliveredAt) >= waitMs)
    answer = "rotate";
  if (answer === "leave") return actions;
  if (rec.keep && Date.parse(rec.keep.until) > now) return actions;

  if (answer === "rotate") {
    if (!(e?.triedAt && now - e.triedAt < waitMs)) actions.push(rotateNow(s, topic, rec, facts));
    return actions;
  }
  if (rec.nudgeDeliveredAt) {
    if (!isLead(s) && now - Date.parse(rec.nudgeDeliveredAt) >= waitMs)
      actions.push({
        type: "ask",
        session,
        pid,
        topic,
        text: contextQuestion(session, rec.size, s.kind),
        recommend: contextDefault(s.kind),
      });
  } else if (!rec.nudgeAt && rec.hardOverAt && now - Date.parse(rec.hardOverAt) >= waitMs)
    actions.push({ type: "nudge", session, pid, limit });
  return actions;
}

/**
 * This tick's context actions, in the order to apply them. `briefs`: a session's usable brief
 * file, by when it was written (ms); `inboxLimit`: the inbox session's follow-up limit,
 * else `limit`; `leadLimit`: a lead's; `gates`: what stops a rotation on this machine (rotationGate)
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
  leadLimit = limit,
  waitMs,
  now,
  gates = {},
}: ContextDecisionFacts): ContextAction[] {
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
    const e = entries[session]?.pid === s.pid ? entries[session] : null;
    const rec = sizes[session]?.pid === s.pid ? sizes[session] : null;
    const hard = s.kind === "inbox" ? inboxLimit : isLead(s) ? leadLimit : limit;
    if (typeof rec?.size === "number" && rec.size > hard)
      actions.push(...overLimit(s, rec, hard, e, { asks, running, briefs, waitMs, now, gates }));
    else if (e && e.answer !== "leave") actions.push({ type: "clear", session, askId: openAsk(e) });
  }
  return actions;
}
