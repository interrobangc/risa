// A landing's own sync: the trunk merged into the branch in its worktree (`sync --force`), so that CI
// tests the synced tip and no check runs here, in place of the drift refusal (RISA-3211). Only where a
// check will read the result: a prd/ or hotfix/ branch, no --force, a tier above none (or the tooling
// tests, or a Markdown-only diff, which has no run to invalidate: RISA-4245), from a clean worktree at the
// branch's tip, and only so many times a landing. land.sh then asks the PR and its code review again.
import type { PhaseResult } from "./phase-result.ts";
import { type JudgeFacts, type Tip, brakeRefusal, driftRefusal, landAgain } from "./tip-judge.ts";

export type SyncFacts = JudgeFacts & {
  /** `risa sync --force` in the worktree: whether it went through, and all it said */
  sync(): Promise<{ ok: boolean; said: string }>;
  /** after it stopped, the trunk's commits it clashes with (trial-merge.ts syncClash) */
  clash(): string;
  /** the branch's tip, short */
  tip(): string;
  /** the branch to origin, never forced: "" once there, else git's reason */
  push(): string;
  say(line: string): void;
  warn(text: string): void;
};

export type SyncAsk = {
  reason: string;
  tier: string;
  /** the tooling tests asked for it, to run on the synced tip (RISA-2813) */
  forTooling: boolean;
  /** the most syncs a landing makes */
  most: number;
};

/** The branch synced, and on the PR path pushed; a go names the report's line, `synced_report`. */
export async function syncTip(l: Tip, a: SyncAsk, f: SyncFacts): Promise<PhaseResult> {
  const braked = brakeRefusal(l, f);
  if (braked) return braked;
  const { reason, tier, forTooling } = a;
  const markdown = tier === "none" && !forTooling && f.docsOnly();
  const refuse = (more = "") => driftRefusal(l, f, `${reason}${more}`);
  if (l.kind === "plan" || l.force || !tier || (tier === "none" && !forTooling && !markdown)) return refuse();
  if (f.state.syncs >= a.most) return refuse(`; land synced it ${f.state.syncs} times already`);
  if (!f.hasWorktree()) return refuse();
  if (!f.atTip()) return refuse(`; ${l.worktree} isn't at ${l.branch}'s tip`);
  if (!f.isClean()) return refuse(`; uncommitted changes in ${l.worktree}`);

  const [now, report] = markdown
    ? [
        "its diff is Markdown only, so no check runs on it",
        "its diff is Markdown only, so no check ran on the synced tip",
      ]
    : forTooling
      ? ["the tooling tests run on the synced tip", "the tooling tests ran on the synced tip"]
      : ["CI tests the synced tip", `no local check ran on the synced tip, only CI's ${tier} tier`];
  f.say(`${l.base} moved (${reason}): land syncs ${l.branch}, and ${now}`);
  const { ok, said } = await f.sync();
  if (!ok) {
    f.warn(said);
    const kept = f.keepPlace();
    const clash = f.clash();
    // A landing's own worktree goes with it, the half-made merge too.
    const own = l.home !== undefined && l.home !== l.worktree;
    const put = own
      ? `run \`${l.risa} sync --force\` in ${l.home} and finish the merge there`
      : `finish the merge in ${l.worktree} (or \`${l.risa} sync --force\` there)`;
    return {
      outcome: "refuse",
      cause: "drift",
      why: `${l.base} has moved since ${l.branch} last synced (${reason}), and land's sync stopped: ${put}${clash && `; the clash: ${clash}`}, ${landAgain(l, f.docsOnly)}${kept && `; ${kept}`}`,
      exit: 1,
    };
  }
  f.state.syncs += 1;
  f.state.unsynced = "";
  const { syncs } = f.state;
  f.say(`synced: ${f.tip()}`);
  if (l.path === "pr") {
    const failed = f.push();
    if (failed)
      return {
        outcome: "refuse",
        cause: "stale-head",
        why: `land synced ${l.branch} but couldn't push it: ${failed} (never forced: if origin's copy has moved, find out why first); nothing landed`,
        exit: 1,
      };
  }
  return {
    outcome: "go",
    values: {
      synced_report: `land synced \`${l.trunk}\` into the branch (${syncs} time${syncs === 1 ? "" : "s"}, last: ${reason}): ${report}`,
      syncs: String(syncs),
    },
  };
}
