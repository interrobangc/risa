// A fake of the door a step acts through (step-door.ts), for the tests of a step's act: it writes down each
// call, keeps the dispatcher's state in memory, and answers what ANSWERS says.
import type { StepDoor } from "./step-door.ts";
import type { DispatchState } from "./state.ts";

type Answers = {
  asked?: ReturnType<StepDoor["ask"]>;
  /** Why each of these goes wrong; unset: it goes well. */
  report?: string;
  rotate?: string;
  push?: string;
  notice?: string;
};

/** The fake, its CALLS in order (each the name, then what it was handed) and its STATE. */
export function fakeDoor(answers: Answers = {}, state: DispatchState = {}) {
  const calls: unknown[][] = [];
  const noted = (...call: unknown[]) => void calls.push(call);
  const door: StepDoor = {
    ask(q) {
      noted("ask", q);
      return answers.asked ?? { id: "a7", push: "the line to push", noPush: "" };
    },
    report: (r) => (noted("report", r), answers.report ?? null),
    settle: (id) => noted("settle", id),
    push: (line) => (noted("push", line), answers.push ?? null),
    rotate: (r) => (noted("rotate", r), answers.rotate ?? null),
    rotateInto: (r) => (noted("rotateInto", r), answers.rotate ?? null),
    nudge: (r) => noted("nudge", r),
    tell: (request, text) => (noted("tell", request.id, text), true),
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
    settleRequest: (id, fields) => noted("settleRequest", id, fields),
    update: (change) => change(state),
  };
  return { door, calls, state };
}
