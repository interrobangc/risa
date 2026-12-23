// Scheduling's light constants and the caps on lanes: how many a project's rank or an account's budget may
// give, and what the pick takes when the caller names none. The door loads it at once, so it imports the config
// alone (and the wave minimum's default, until that moves here).
//
// A machine's own cap (`lanes` in its config, at most 12) is another number, in loops/config/machine.ts.
import { branchKinds } from "../config/config.ts";
import { DEFAULT_WAVE_MIN } from "../dispatch/wave-min.ts";

/** The budgets file's store name (budgets.ts). */
export const BUDGET_FILE = "fleet-budget.json";
/** A digest older than this is stale: left out of the offers, marked in the fleet view. */
export const DIGEST_STALE_MS = 45 * 60_000;
/** The most lanes a project's rank or an account's budget may give: the dispatcher's highest --cap (MAX_CAP). */
export const MAX_ROW_LANES = 19;
/** The caps when the caller gives none: RISA_MAX_PRDS, RISA_MAX_PLANNERS, the wave minimum (wave-min.ts). */
export const DEFAULT_CAPS = { prds: 4, planners: 1, fixesMin: DEFAULT_WAVE_MIN };

/** prd/<topic> or plan/<topic> → { kind, topic }; anything else → null. */
export function worktreeKind(branch: string): { kind: "prd" | "plan"; topic: string } | null {
  const kind = branchKinds().kindOf(branch);
  const topic = kind === "prd" || kind === "plan" ? branchKinds().nameOf(branch, kind) : null;
  return kind && topic && !topic.includes("/") ? { kind: kind as "prd" | "plan", topic } : null;
}
