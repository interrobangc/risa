// A door (mjs-to-ts): CT runs or imports this path from node_modules, where Node strips no
// types; it loads Risa's ts hook there, then loops/check-plan.ts.
import { isMain } from "./shared/is-main.mjs";

if (import.meta.url.includes("/node_modules/")) await import("./commands/ts-hook.mjs");
/** @typedef {import("./check-plan.ts").CheckPlan} CheckPlan */
const m = await import("./check-plan.ts");
export const {
  CheckPlanRulesError,
  checkPlan,
  checkPlanFor,
  checkPlanRulesProblems,
  guardCrossings,
  keepsVerdict,
  planToolingLint,
  proposedTiers,
  syncTier,
  tierRank,
} = m;

if (isMain(import.meta.url)) await m.main(process.argv.slice(2));
