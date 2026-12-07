// The lander's exception list (fix-lander, PRD _The exception list_): every case that calls a
// model, as one data table. No other file names a case's policy; changing the list is an edit
// to this table and its test (loops/dispatch/lander-plan.test.mjs).
//
//   EXCEPTIONS                      { [name]: { name, raised, before, brief, again? } }
//   landRefusal({ cause, exit, tries })   "again" (run the landing once more, no model) or "wake"
//
// The limits the steps (loops/dispatch/lander-plan.ts) count against are here too.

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

const END =
  "End by running one `risa lander resolve` (--by pass, retry, send-back --reason, drop, or ask --ask <id>).";

/**
 * The cases, by name. `raised`: what raises it; `before`: what code does before a model is
 * called; `brief`: the lines a wake is given; `again`: for `land-refused`, the causes that pass
 * with time and are run once more with no model.
 */
export const EXCEPTIONS: Record<
  string,
  { name: string; raised: string; before: string; brief: string; again?: string[] }
> = Object.freeze({
  "red-check": {
    name: "red-check",
    raised: "the check exits non-zero, not 125",
    before: "nothing",
    brief: `The slice's check failed at its head. Read the digest in the state, fix the slice in its worktree or send it back with the reason. ${END}`,
  },
  "time-gate": {
    name: "time-gate",
    raised: "the check exits 125",
    before: "nothing",
    brief: `The slice's check stopped at its time gate (exit 125). Decide whether the slice runs again, is sent back or dropped. ${END}`,
  },
  stalled: {
    name: "stalled",
    raised:
      "the watch flags the slice, or its session ended with no final hand-off and it isn't rotating; once per watch action and its start time",
    before:
      "a slice stopped by a usage limit waits for the reset, then code restarts it once; a slice with no live session and no final hand-off is restarted once by code, and dead again is raised held (no wake) with the coordinator told",
    brief: `The slice stalled: the watch flagged it, or its session ended with no final hand-off. Find out why, get it moving, and mark the watch for this action. ${END}`,
  },
  "send-back": {
    name: "send-back",
    raised: "the diff review's verdict is send-back",
    before: "nothing",
    brief: `The diff review sent the slice back. Read its findings in the state: send it back with the reason, or pass it if the findings are wrong. ${END}`,
  },
  conflict: {
    name: "conflict",
    raised: "the merge fails",
    before: "the merge is aborted",
    brief: `The slice's merge into the topic branch conflicted and was aborted. Merge it by hand in the topic's worktree, or send it back. ${END}`,
  },
  "judgment-path": {
    name: "judgment-path",
    raised: "the diff touches a paths.judgment prefix",
    before: "nothing",
    brief: `The slice's diff touches paths the project marks for judgment (named in the state). Read that part of the diff and pass or send it back. ${END}`,
  },
  "review-finding": {
    name: "review-finding",
    raised: "Codex's verdict has findings",
    before: "nothing",
    brief: `Codex's review of the wave has findings. Fix them on the topic branch and commit, then end with \`--by retry\` (the retry pushes the fix and Codex reviews it again); \`--by pass\` only for findings you pass with no commit, giving the reason. ${END}`,
  },
  "land-refused": {
    name: "land-refused",
    raised: "risa land is refused",
    before:
      "stale-head, drift, tip-moved, gh: the landing runs once more; exit 75: again, three runs at most; any other cause, a second refusal or a fourth 75: a model",
    again: ["stale-head", "drift", "tip-moved", "gh"],
    brief: `The wave's landing was refused (the cause and its line are in the state). Fix what it names and retry, or ask the user; a code-review refusal (Codex out of credits): run the review its line names on a fresh agent, record its verdict, then retry. ${END}`,
  },
  unrecognised: {
    name: "unrecognised",
    raised:
      "a step ends in a way this table doesn't name: an exit code not listed, a job lost twice, a hand-off whose head isn't the branch tip, a dirty worktree, a review agent that ends twice with no verdict, Codex with no verdict after three waits, a wave with no step for two hours with nothing running",
    before:
      "nothing; raised again with no step since the last one closed, it is held (no wake) and the coordinator told",
    brief: `A step ended in a way the lander doesn't know (its evidence is in the state). Find what happened and put the wave back on its path. ${END}`,
  },
});

/**
 * What a refused landing does next: "again" (run once more, no model) or "wake".
 * TRIES counts this refusal's runs so far, this one included: refusals by cause for a cause
 * (exit 1), runs ended in 75 for exit 75.
 */
export function landRefusal({
  cause,
  exit,
  tries,
}: {
  cause?: string | null;
  exit: number;
  tries: number;
}): "again" | "wake" {
  if (exit === 75) return tries <= LAND_BUSY_RUNS ? "again" : "wake";
  const again = EXCEPTIONS["land-refused"].again ?? [];
  return cause && again.includes(cause) && tries <= 1 ? "again" : "wake";
}
