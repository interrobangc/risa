// The tender's plan (cut from tend.ts): the lane problems, the step for each, the marks and the text. Pure,
// over the facts tend-facts.ts gathers.
//
// The steps:
//   - nudge: a stall (key `stall:<session>:<since>`) whose question is open, not an idle
//     standing topic's, not yet nudged: `line` is the SendMessage text for the session.
//   - answer: an idle standing topic's stall (StuckEntry `idle`) with its question open, at
//     once: `line` is the `answer <id> "close it out"` (STUCK_IDLE_OPTIONS[0]) to run, then
//     the report to file.
//   - to-user: with no coordinator live, a nudged stall whose question is still open
//     RISA_TENDER_NUDGE_MIN (10) minutes after the nudge: `line` is `asks --to-user <id>`; or
//     a dead dispatcher after two restarts by the tender within 24 hours: `line` is what the
//     question should say (the tender files it past its skeptic).
//   - to-coordinator: the same two with a coordinator live (agent-roles-tender): the stall's
//     `line` is `asks --to-coordinator <id>`; the dead dispatcher's is a `message <project>
//     "The tender: …"` saying it died again and wasn't restarted. Marked `handed`, as to-user.
//     None for a stall whose question was filed for the live coordinator: it has it already.
//   - restart: the dispatcher's lock names a gone pid (key `dispatch:<pid>`) with no stop
//     mark for it (it died, RISA-1030): `line` is `dispatch --restart`. One stopped on
//     purpose is never restarted. A live lock pid whose last tick (its state's
//     lastTickAt) is older than the stale limit (RISA_DISPATCH_STALE, dispatch/dispatch-tick.ts) is
//     stuck (key `dispatch-stuck:<pid>`, RISA-1461): `line` is `tend --stop-stuck <pid>`,
//     then `dispatch --restart`; a repeat within a day says "stuck again", and past
//     RESTART_MAX restarts it goes to the user as a death does. An unknown age is never stuck.
//   - nudge (RISA-1493): with a coordinator live, the oldest message left undone in the
//     mailbox past UNDONE_MIN minutes (key `undone:<message id>`), not yet marked: `line` is
//     the SendMessage text for the coordinator, naming the message. Once per message id: the
//     tender marks it nudged. None with no coordinator live (dispatch/keep-alive.ts reopens a dead one).
//   - file (agent-roles-tender): one per report the tender owns (key `report:<message id>`),
//     its `text` the report's: `line` is `report file <id>`, which also marks it done. No mark:
//     it goes when the message is done, or when its window ends (then it is the coordinator's).
//   - ingest: the inbox store holds lines not filed yet (key `ingest:<count>`): `line` is the
//     project's own `backlog ingest`. No mark: it goes when none is left. None with no store.
//   - to-coordinator / to-user (RISA-2524): a live session waiting on the user (a permission
//     prompt or a dialog) RISA_TEND_WAIT_MIN (5) minutes or more (key `waiting:<session>:<since>`,
//     sessions/tend-waiting.ts): with a coordinator live, `line` is the `message` telling it;
//     with none, the question to ask. Marked `handed`.
//   - read (RISA-4138): one per undone message in the tender's own box (key `mail:<id>`,
//     sessions/tend-mail.ts), its `text` the message's: `line` is `tend --done <id>`, run once
//     it is acted on. No mark: it goes when the message is done.
// The file, read and ingest items come after the lane items.
// Never `rotate it now`: a stall that outlasts its nudge goes to the user (or the coordinator). A stall whose
// question is answered or gone, or that the state marks answered or handed, gives nothing.
import { awaitsAnswer, REPORT_MIN } from "../attention/door.ts";
import { STALE_S, STUCK_IDLE_OPTIONS, isStuck, minutesOf } from "../dispatch/door.ts";
import { COORDINATOR } from "./door.ts";
import { WAIT_MIN, waitingItems } from "./tend-waiting.ts";
import type { Waiting } from "./tend-waiting.ts";

/** Minutes after a nudge before a stall still open goes to the user (RISA_TENDER_NUDGE_MIN). */
export const NUDGE_MIN = 10;
/** Restarts by the tender within RESTART_WINDOW_MS before a death goes to the user. */
export const RESTART_MAX = 2;
export const RESTART_WINDOW_MS = 24 * 60 * 60_000;
/** The marks `tend --mark` takes. */
export const MARKS = ["nudged", "answered", "restarted", "handed"];

export type Stall = { pid?: number; since: number; askId?: string; idle?: boolean; answer?: string };
/**
 * `asks`: the open asks of STUCK_SESSION; `tickAge`: the dispatcher's last tick's age in
 * seconds (null: unknown); `staleS`: the stale limit; `coordinator`: whether one is live;
 * `project`: the project's name as `message` takes it; `reports`: the report messages the
 * tender owns; `undone`: the mailbox's messages left undone past the limit, oldest first;
 * `inboxNew`: the inbox store's lines not filed yet; `waiting`: the live sessions waiting
 * on the user (sessions/tend-waiting.ts, RISA-2524)
 */
export type TendFacts = {
  stuck?: Record<string, Stall>;
  asks?: any[];
  lock?: { pid: number | null; alive: boolean };
  stopped?: { pid?: number; why?: string; stoppedAt?: string } | null;
  tickAge?: number | null;
  staleS?: number;
  coordinator?: boolean;
  project?: string;
  reports?: { id: string; text: string }[];
  undone?: { id: string; sentAt: string }[];
  inboxNew?: number;
  waiting?: Waiting[];
  mail?: { id: string; text: string; from?: string }[];
};
export type TendState = { marks?: Record<string, { mark: string; at: string }>; restarts?: string[] };
/** `text`: a file item's report */
export type TendItem = {
  key: string;
  step: "nudge" | "answer" | "to-user" | "to-coordinator" | "restart" | "file" | "read" | "ingest";
  session?: string;
  askId?: string;
  line: string;
  why: string;
  text?: string;
};

/** An ISO time as hh:mm UTC. */
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16) + " UTC";

/**
 * The lane problems and the step for each. Pure.
 * opts: cmd: the command's name in the lines; backlogCmd: the backlog command's (default
 *   `<cmd> backlog`); reportMin: the tender's report window, for the file items' why
 */
export function tendPlan(
  facts: TendFacts,
  state: TendState,
  now: number,
  {
    nudgeMin = NUDGE_MIN,
    cmd = "risa",
    backlogCmd = `${cmd} backlog`,
    reportMin = REPORT_MIN,
    waitMin = WAIT_MIN,
  }: { nudgeMin?: number; cmd?: string; backlogCmd?: string; reportMin?: number; waitMin?: number } = {},
): TendItem[] {
  const marks = state?.marks ?? {};
  const open = new Map((facts.asks ?? []).filter(awaitsAnswer).map((a) => [a.id, a]));
  const items: TendItem[] = [];
  for (const [session, e] of Object.entries(facts.stuck ?? {})) {
    const ask = e?.askId ? open.get(e.askId) : undefined;
    if (!ask || e.answer) continue; // no question, or answered or gone
    const key = `stall:${session}:${e.since}`;
    const mark = marks[key];
    if (mark?.mark === "handed" || mark?.mark === "answered") continue;
    const since = Number.isFinite(e.since) ? hhmm(e.since) : "a while";
    if (e.idle) {
      const close = STUCK_IDLE_OPTIONS[0];
      items.push({
        key,
        step: "answer",
        session,
        askId: ask.id,
        line:
          `${cmd} answer ${ask.id} "${close}"; then ${cmd} ask --topic ${ask.topic} --report ` +
          `"The tender answered ${ask.id} '${close}': ${session} was idle and holding a lane since ${since}. Veto: say so."`,
        why: `${session} is an idle standing topic stalled since ${since}; its question ${ask.id} is open`,
      });
      continue;
    }
    if (mark?.mark !== "nudged") {
      items.push({
        key,
        step: "nudge",
        session,
        askId: ask.id,
        line:
          `The dispatcher sees you stalled since ${since} (its question ${ask.id}). ` +
          "Check your waits and background jobs, and carry on with your topic.",
        why: `${session} stalled since ${since} with ${ask.id} open, not yet nudged`,
      });
      continue;
    }
    // Already the coordinator's, live: it settles it, or its window ends (RISA-5231).
    if (facts.coordinator && ask.for === "coordinator") continue;
    const at = Date.parse(mark.at);
    if (Number.isNaN(at) || now - at >= nudgeMin * 60_000)
      items.push({
        key,
        step: facts.coordinator ? "to-coordinator" : "to-user",
        session,
        askId: ask.id,
        line: `${cmd} asks --${facts.coordinator ? "to-coordinator" : "to-user"} ${ask.id}`,
        why: `${session} is still stalled ${nudgeMin}+ minutes after its nudge; ${ask.id} is still open`,
      });
  }
  const pid = facts.lock?.pid ?? null;
  const recentRestarts = () =>
    (state?.restarts ?? []).filter((t) => {
      const ms = Date.parse(t);
      return !Number.isNaN(ms) && now - ms < RESTART_WINDOW_MS && ms <= now;
    });
  const age = facts.tickAge;
  if (pid !== null && isStuck(facts.lock?.alive === true, age, facts.staleS ?? STALE_S)) {
    const key = `dispatch-stuck:${pid}`;
    const mark = marks[key]?.mark;
    if (mark !== "handed" && mark !== "restarted") {
      const recent = recentRestarts();
      const ago = minutesOf(age as number);
      const again = recent.length
        ? ` again, after ${recent.length} restart${recent.length > 1 ? "s" : ""} by the tender within a day`
        : "";
      items.push(
        recent.length >= RESTART_MAX
          ? {
              key,
              step: "to-user",
              line:
                `The dispatcher is stuck again (pid ${pid} alive, last ticked ${ago} min ago) after ${recent.length} ` +
                `restarts by the tender within a day. Stop and restart it once more, or leave it to look into why?`,
              why: `a third stuck dispatcher within 24 hours: the tender's restarts didn't hold`,
            }
          : {
              key,
              step: "restart",
              line: `${cmd} tend --stop-stuck ${pid} && ${cmd} dispatch --restart`,
              why: `the dispatcher's pid ${pid} is alive but last ticked ${ago} min ago: stuck${again}`,
            },
      );
    }
  }
  const stopped = facts.stopped && typeof facts.stopped.why === "string" ? facts.stopped : null;
  if (pid !== null && !facts.lock?.alive && !(stopped && stopped.pid === pid)) {
    const key = `dispatch:${pid}`;
    const mark = marks[key]?.mark;
    if (mark !== "handed" && mark !== "restarted") {
      const recent = recentRestarts();
      const died = `The dispatcher died again (pid ${pid} gone, no clean stop) after ${recent.length} restarts by the tender within a day`;
      items.push(
        recent.length >= RESTART_MAX
          ? facts.coordinator
            ? {
                key,
                step: "to-coordinator",
                line: `${cmd} message ${facts.project ?? "<project>"} "The tender: ${died}; I haven't restarted it. Restart it once more, or leave it stopped to look into why?"`,
                why: `a third death within 24 hours: the tender's restarts didn't hold`,
              }
            : {
                key,
                step: "to-user",
                line: `${died}. Restart it once more, or leave it stopped to look into why?`,
                why: `a third death within 24 hours: the tender's restarts didn't hold`,
              }
          : {
              key,
              step: "restart",
              line: `${cmd} dispatch --restart`,
              why: `the dispatcher's lock names pid ${pid}, gone, with no stop mark: it died`,
            },
      );
    }
  }
  items.push(
    ...waitingItems(facts.waiting ?? [], marks, now, {
      waitMin,
      coordinator: facts.coordinator === true,
      cmd,
      project: facts.project,
    }),
  );
  const oldest = facts.coordinator ? facts.undone?.[0] : undefined;
  if (oldest && !marks[`undone:${oldest.id}`]) {
    const at = Date.parse(oldest.sentAt);
    const since = Number.isFinite(at) ? hhmm(at) : "a while";
    items.push({
      key: `undone:${oldest.id}`,
      step: "nudge",
      session: COORDINATOR,
      line:
        `Message ${oldest.id} has waited undone in your mailbox since ${since}. ` +
        `Read your messages (${cmd} messages) and act on it, or mark it done (${cmd} messages --done ${oldest.id}).`,
      why: `the coordinator is live but ${oldest.id} has been undone since ${since}, not yet nudged`,
    });
  }
  for (const r of facts.reports ?? [])
    items.push({
      key: `report:${r.id}`,
      step: "file",
      line: `${cmd} report file ${r.id}`,
      text: r.text,
      why: `report ${r.id} is the tender's to file for its first ${reportMin} minutes; after that it is the coordinator's`,
    });
  for (const m of facts.mail ?? [])
    items.push({
      key: `mail:${m.id}`,
      step: "read",
      line: `${cmd} tend --done ${m.id}`,
      text: m.text,
      why: `message ${m.id} was sent to the tender${m.from ? ` by ${m.from}` : ""}; act on it, then mark it done`,
    });
  const n = facts.inboxNew ?? 0;
  if (n > 0)
    items.push({
      key: `ingest:${n}`,
      step: "ingest",
      line: `${backlogCmd} ingest`,
      why: `the inbox store holds ${n} line${n > 1 ? "s" : ""} not filed yet`,
    });
  return items;
}

/** The state with KEY marked MARK at NOW (restarted also counts a restart). Pure. */
export function markState(state: TendState, key: string, mark: string, now: number): TendState {
  if (!MARKS.includes(mark)) throw new Error(`a mark is one of ${MARKS.join(", ")}: not ${mark}`);
  if (!key) throw new Error("a mark needs a key");
  const at = new Date(now).toISOString();
  return {
    ...state,
    marks: { ...state.marks, [key]: { mark, at } },
    restarts: mark === "restarted" ? [...(state.restarts ?? []), at] : (state.restarts ?? []),
  };
}

/**
 * The items as text: the tender and coordinator lines, then one block per item (a file
 * item's report text under its line, indented). Pure.
 */
export function formatPlan(live: boolean, coordinator: boolean, items: TendItem[]) {
  const head = `tender: ${live ? "live" : "none"}\ncoordinator: ${coordinator ? "live" : "none"}`;
  if (!items.length) return `${head}\nnothing to do`;
  const blocks = items.map(
    (i) =>
      `${i.step}  ${i.key}${i.session ? `  ${i.session}` : ""}${i.askId ? `  ${i.askId}` : ""}\n` +
      `    ${i.line}\n` +
      (i.text
        ? i.text
            .split("\n")
            .map((l) => `      ${l}\n`)
            .join("")
        : "") +
      `    why: ${i.why}`,
  );
  return [head, ...blocks].join("\n");
}
