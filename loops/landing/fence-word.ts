// The landing check (land-fence.ts) as a landing's phases ask it, in their own process.
import { REPLACED_EXIT, run as landFence } from "./land-fence.ts";
import { fenceAnswer } from "./land-preconditions.ts";
import type { PhaseResult } from "./phase-result.ts";
import { trimmed } from "./phase-run.ts";

/** A gate's command in this process, its crash an exit past its refusal's. */
export function said(run: () => { code: number; out: string }): { code: number; out: string } {
  try {
    const { code, out } = run();
    return { code, out: trimmed(out) };
  } catch (e) {
    return { code: 2, out: (e as Error).message };
  }
}

export type FenceAsk = {
  branch: string;
  main: string;
  force: boolean;
  byUser: boolean;
  /** wait for a hub that doesn't answer */
  wait: boolean;
  /** the skip the landing has said already */
  skipped: string;
  say(line: string): void;
};

/**
 * Whether another machine's claim on the topic, or the caller's own lost seat, stops the landing; a go names
 * `fence_skipped`. Asked for every kind of branch: land-fence.ts calls the hub only where there is something to ask.
 */
export function askFence(a: FenceAsk): PhaseResult {
  const words = ["check", "--branch", a.branch, "--main", a.main, ...(a.wait ? ["--wait"] : [])];
  const answer = said(() => landFence(words));
  // The go that skips a claim is the user's, and this session no longer speaks for them.
  return fenceAnswer(answer, answer.code === REPLACED_EXIT ? { ...a, force: false } : a);
}
