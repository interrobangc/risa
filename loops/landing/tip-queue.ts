// A landing's turn in the project's landing queue, as land-queue-cli.ts's exits tell it: joined, still
// the head, its go for the merge. The holder that renews the entry while the landing lives is land.sh's
// own child, on its process id; the queue's rules are queueing's.
import type { PhaseResult } from "./phase-result.ts";

/** The queue's command when the hub can't answer. */
const DOWN = 75;
/** The refusals of the merge's go before the landing gives up. */
const MOST_LOSSES = 3;

const refuse = (cause: "queue" | "fence", why: string, exit = 1): PhaseResult => ({
  outcome: "refuse",
  cause,
  why,
  exit,
  // The queue's own line is on stderr already.
  ...(exit === DOWN ? { values: { said: "1" } } : {}),
});

export type Joined = { code: number; id: string; line: string };

/** The answer of an `enter`: its go names `queue_id`, or `queue_skipped` where the user's word lands without the queue. */
export function joinSays(branch: string, r: Joined, { skips }: { skips: boolean }): PhaseResult {
  if (r.code === 0) return { outcome: "go", values: { queue_id: r.id, queue_skipped: "" } };
  if (r.code !== DOWN)
    return refuse(
      "queue",
      `${branch} couldn't join the landing queue (landing/land-queue-cli.ts enter, exit ${r.code}): nothing landed`,
    );
  if (!skips) return refuse("fence", r.line || "the landing queue got no answer from the hub", DOWN);
  const skipped = `the landing queue was skipped (--force --by-user): ${r.line || "no answer from the hub"}`;
  return { outcome: "go", values: { queue_id: "", queue_skipped: skipped } };
}

/** Why the landing is no longer the head, by `place`'s exit; "" while it is, and when the hub can't say: `commit` asks again. */
export function placeSays(branch: string, code: number): string {
  if (code === 1) return `${branch} is no longer the landing queue's head (a hot landing passed it)`;
  if (code === 2) return `${branch}'s entry is gone from the landing queue (dropped)`;
  return "";
}

/** The answer of a `commit`: go, `lost` with why, or a refusal. STATE counts the losses. */
export function commitSays(
  branch: string,
  code: number,
  state: { losses: number },
): PhaseResult | { lost: string } {
  if (code === 0) return { outcome: "go" };
  if (code === DOWN)
    return refuse("fence", `the landing queue couldn't ask the hub for ${branch}'s merge`, DOWN);
  state.losses += 1;
  if (state.losses >= MOST_LOSSES)
    return refuse(
      "queue",
      `${branch} lost the landing queue's lock before its merge: nothing landed; land again (it lost it ${state.losses} times)`,
    );
  return { lost: `${branch} lost the landing queue's lock before its merge` };
}
