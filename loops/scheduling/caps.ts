// Scheduling's light constants and the caps on lanes: how many a project's rank or an account's budget may
// give, and what the pick takes when the caller names none. The door loads it at once, so it imports the config
// alone.
//
// A machine's own cap (`lanes` in its config, at most 12) is another number, in loops/config/machine.ts.
import { branchKinds } from "../config/config.ts";

/** The fixes topic that goes before all other work (pick.ts rule 5). */
export const URGENT_TOPIC = "fixes-urgent";
/** The budgets file's store name (budgets.ts). */
export const BUDGET_FILE = "fleet-budget.json";
/** A digest older than this is stale: left out of the offers, marked in the fleet view. */
export const DIGEST_STALE_MS = 45 * 60_000;
/** The most lanes a project's rank or an account's budget may give: the dispatcher's highest --cap (MAX_CAP). */
export const MAX_ROW_LANES = 19;
/** The wave minimum when neither --wave-min nor RISA_FIXES_MIN sets one (wave-min.ts). */
export const DEFAULT_WAVE_MIN = 3;
/** The caps when the caller gives none: RISA_MAX_PRDS, RISA_MAX_PLANNERS, the wave minimum (wave-min.ts). */
export const DEFAULT_CAPS = { prds: 4, planners: 1, fixesMin: DEFAULT_WAVE_MIN };

/** prd/<topic> or plan/<topic> → { kind, topic }; anything else → null. */
export function worktreeKind(branch: string): { kind: "prd" | "plan"; topic: string } | null {
  const kind = branchKinds().kindOf(branch);
  const topic = kind === "prd" || kind === "plan" ? branchKinds().nameOf(branch, kind) : null;
  return kind && topic && !topic.includes("/") ? { kind: kind as "prd" | "plan", topic } : null;
}

/** What a row's `elsewhere` reads when the hub can't say who runs its topic, and this machine has no claim on it. */
export const MAYBE_ELSEWHERE = "another machine, for all this one can tell with the hub out,";
