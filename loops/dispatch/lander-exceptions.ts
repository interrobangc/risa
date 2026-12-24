// The lander's exception list (fix-lander, PRD _The exception list_): every case that calls a
// model, as one data table. No other file names a case's policy; changing the list is an edit
// to this table, its brief in loops/dispatch/words.md, and its test
// (loops/dispatch/lander-plan.test.mjs).
//
//   EXCEPTIONS                      { [name]: { name, raised, before, again? } }
//   exceptionBrief(name)            the case's brief, `unrecognised`'s for an unknown name
//   landRefusal({ cause, exit, tries })   "again" (run the landing once more, no model) or "wake"
//
// The limits the steps (loops/dispatch/lander-plan.ts) count against are here too.
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";

/** A wake's tries per exception: a third asks for a hand-back. */
export const WAKE_TRIES = 2;
/** Wakes per wave: a ninth asks for a hand-back. */
export const WAKE_CAP = 8;
/** Runs of Codex's wait with no verdict (exit 2 or 75) before `unrecognised`. */
export const CODEX_WAITS = 3;
/** A wave with nothing running and no step this long raises `unrecognised`. */
export const STUCK_MS = 2 * 60 * 60 * 1000;
/** An ended session whose record is `rotating` is not stalled inside this. */
export const ROTATING_GRACE_MS = 10 * 60 * 1000;
/** Runs of a landing refused with exit 75 (the queue or the hub couldn't answer) before a model. */
export const LAND_BUSY_RUNS = 3;

/**
 * The cases, by name. `raised`: what raises it; `before`: what code does before a model is
 * called; `again`: for `land-refused`, the causes that pass
 * with time and are run once more with no model.
 */
export const EXCEPTIONS: Record<string, { name: string; raised: string; before: string; again?: string[] }> =
  Object.freeze({
    "red-check": {
      name: "red-check",
      raised: "the check exits non-zero",
      before: "nothing",
    },
    stalled: {
      name: "stalled",
      raised:
        "the watch flags the slice, or its session ended with no final hand-off and it isn't rotating; once per watch action and its start time",
      before:
        "a slice stopped by a usage limit waits for the reset, then code restarts it once; a slice with no live session and no final hand-off is restarted once by code, and dead again is raised held (no wake) with the coordinator told",
    },
    "send-back": {
      name: "send-back",
      raised: "the diff review's verdict is send-back",
      before: "nothing",
    },
    conflict: {
      name: "conflict",
      raised: "the merge fails",
      before: "the merge is aborted",
    },
    "judgment-path": {
      name: "judgment-path",
      raised: "the diff touches a paths.judgment prefix",
      before: "nothing",
    },
    "review-finding": {
      name: "review-finding",
      raised: "Codex's verdict has findings",
      before: "nothing",
    },
    "land-refused": {
      name: "land-refused",
      raised: "risa land is refused",
      before:
        "stale-head, drift, tip-moved, gh: the landing runs once more; exit 75: again, three runs at most; any other cause, a second refusal or a fourth 75: a model",
      again: ["stale-head", "drift", "tip-moved", "gh"],
    },
    unrecognised: {
      name: "unrecognised",
      raised:
        "a step ends in a way this table doesn't name: an exit code not listed, a job lost twice, a hand-off whose head isn't the branch tip, a dirty worktree, a review agent that ends twice with no verdict, Codex with no verdict after three waits, a wave with no step for two hours with nothing running",
      before:
        "nothing; raised again with no step since the last one closed, it is held (no wake) and the coordinator told",
    },
  });

/** The lines a wake is given for the case NAME, read when called. */
export const exceptionBrief = (name: string): string =>
  fragmentText(
    `exception-${Object.hasOwn(EXCEPTIONS, name) ? name : "unrecognised"}`,
    wordsAt(new URL("./words.md", import.meta.url)),
    {
      values: new Map(),
      on: new Set(),
    },
  );

/**
 * What a refused landing does next: "again" (run once more, no model) or "wake".
 * STATE is what landing's door said the landing came to (`busy`, `refused`). TRIES counts this
 * refusal's runs so far, this one included: refusals by cause for a refusal, busy runs for busy.
 */
export function landRefusal({
  state,
  cause,
  tries,
}: {
  state: string;
  cause?: string | null;
  tries: number;
}): "again" | "wake" {
  if (state === "busy") return tries <= LAND_BUSY_RUNS ? "again" : "wake";
  const again = EXCEPTIONS["land-refused"].again ?? [];
  return cause && again.includes(cause) && tries <= 1 ? "again" : "wake";
}
