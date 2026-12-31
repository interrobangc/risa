// A fake of the door a step acts through (step-door.ts), for the tests of a step's act: it writes down each
// call, keeps the dispatcher's state in memory, and answers what ANSWERS says.
import type { Outcome, StepDoor } from "./step-door.ts";
import type { DispatchState } from "./state.ts";

type Answers = {
  asked?: ReturnType<StepDoor["ask"]>;
  /** Why each of these goes wrong; unset: it goes well. */
  report?: string;
  rotate?: string;
  push?: string;
  notice?: string;
  /** What marking a session as stalled fails with. */
  unmarked?: string;
  /** How a command it runs goes; unset: well. */
  outcome?: Outcome;
  finished?: ReturnType<StepDoor["finish"]>;
  /** The kept kinds that are up already. */
  up?: string[];
  accountAt?: string;
  /** Why no slice slot is free, a restart fails, or a slice needs none. */
  noSlot?: string;
  restart?: string;
  sliceDone?: string;
  /** The session records as they are now. */
  records?: Record<string, ReturnType<StepDoor["recordOf"]>>;
  /** Why a message can't be sent. */
  mail?: string;
  /** Why a requested session doesn't open. */
  unopened?: string;
  /** Why a lead's row can't be put, or taken back, and whether the open one is another request's. */
  unput?: string;
  undropped?: string;
  othersLead?: boolean;
  /** Whether another machine told of a request meanwhile. */
  taken?: boolean;
  /** Why an open lead may not open again after all. */
  leadGone?: string;
  /** Whether a session's turn holds a phone message. */
  holdsMail?: boolean;
  /** How ending a session goes; unset: well. */
  ended?: string;
  /** What a session's record reads now; unset: live. */
  state?: ReturnType<StepDoor["sessionState"]>;
  /** Whether a hotfix doesn't open. */
  noHotfix?: boolean;
  /** Whether the session a launch supersedes is mid-call. */
  midCall?: boolean;
};
const failure = (failed: string) => ({ failed, exit: 1, said: `failed (exit 1): ${failed}` });

/** The fake, its CALLS in order (each the name, then what it was handed) and its STATE. */
export function fakeDoor(answers: Answers = {}, state: DispatchState = {}) {
  const calls: unknown[][] = [];
  const noted = (...call: unknown[]) => void calls.push(call);
  const outcome = answers.outcome ?? { ok: true, said: "ok" };
  const door: StepDoor = {
    ask(q) {
      noted("ask", q);
      return answers.asked ?? { id: "a7", push: "the line to push", noPush: "" };
    },
    report: (r) => (noted("report", r), answers.report ?? null),
    settle: (id) => noted("settle", id),
    push: (line) => (noted("push", line), answers.push === undefined ? null : failure(answers.push)),
    helper: (line) => (noted("helper", line), outcome),
    queuePush: (id) => noted("queuePush", id),
    markPushed: (id) => noted("markPushed", id),
    rotate: (r) => (noted("rotate", r), answers.rotate ?? null),
    rotateIdle: (topic) => (noted("rotateIdle", topic), outcome),
    end: (s) => (noted("end", s), answers.ended ?? "sent"),
    closeChat: (session) => (noted("closeChat", session), answers.holdsMail === true),
    wake: (worktree) => (noted("wake", worktree), outcome),
    clearStalled: (session) => noted("clearStalled", session),
    markStalled(session, mark) {
      noted("markStalled", session, mark);
      if (answers.unmarked) throw new Error(answers.unmarked);
    },
    markSwapEnded: (session, how) => noted("markSwapEnded", session, how),
    claimSlice: (worktree) => (noted("claimSlice", worktree), answers.noSlot ?? null),
    restartSlice: (topic, n) => (noted("restartSlice", topic, n), answers.restart ?? null),
    sliceDone: () => answers.sliceDone ?? null,
    supersede: (session) => (noted("supersede", session), !answers.midCall),
    reopen: (worktree) => (noted("reopen", worktree), outcome),
    writeRecord: (session, fields) => noted("writeRecord", session, fields),
    clearIdleEnd: (session, at) => (noted("clearIdleEnd", session, at), true),
    recordOf: (session) => answers.records?.[session] ?? null,
    swapAccount: (file, state) => noted("swapAccount", file, state),
    isUp: (kind) => answers.up?.includes(kind) === true,
    accountAt: () => answers.accountAt ?? null,
    recordKept: (kind, lead) => noted("recordKept", kind, ...(lead ? [lead] : [])),
    openKept: (kind) => (noted("openKept", kind), outcome),
    finish: (d, name) => (
      noted("finish", d.kind, name),
      answers.finished ?? { ok: true, ended: [], filed: true, kept: false, report: "done" }
    ),
    hotfix: (h) => (noted("hotfix", h.name, h.by), !answers.noHotfix),
    tellOnce: (key, text) => (noted("tellOnce", key, text), true),
    rotateInto: (r) => (noted("rotateInto", r), answers.rotate ?? null),
    nudge: (r) => noted("nudge", r),
    mail(text, to, storeId) {
      noted("mail", text, ...(to ? [to] : []), ...(storeId ? [{ storeId }] : []));
      if (answers.mail) throw new Error(answers.mail);
    },
    tell: (request, what) => (noted("tell", request.id, what), true),
    notice(text) {
      noted("notice", text);
      if (answers.notice) throw new Error(answers.notice);
    },
    applyWatch: (due) => (
      noted(
        "applyWatch",
        due.map((d) => d.request.id),
      ),
      due
    ),
    markRequest: (id, fields) => noted("markRequest", id, fields),
    takeUntold: (id) => (noted("takeUntold", id), answers.taken !== true),
    stampRequest: (id) => noted("stampRequest", id),
    openerOf: (r) => () => (noted("open", r.session), answers.unopened ?? null),
    sessionState: (session) => (noted("sessionState", session), answers.state ?? "live"),
    putLead: (r) => (noted("putLead", r.id), answers.unput ?? null),
    dropLead: (r) => (noted("dropLead", r.id), answers.undropped ?? null),
    ownsLead: () => answers.othersLead !== true,
    takeLead: () => answers.leadGone ?? null,
    settleRequest: (id, fields) => noted("settleRequest", id, fields),
    update: (change) => change(state),
  };
  return { door, calls, state };
}
