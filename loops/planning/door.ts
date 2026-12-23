// Planning's door (RISA-4925): the only module of loops/planning/ another context imports
// (seal.json, which also lists what it may export); what planning is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and nothing here
// ends the process as it loads (config-or-exit.ts does). It never imports plan-sync.ts or
// status-trim.ts, which run as processes.
export {
  PlanError,
  status as copyStatus,
  formatted,
  localPath,
  planAnswer,
  pull as pullPlan,
  reformat,
  save as savePlan,
  show as showPlan,
} from "./plan-copy.ts";
export { PLAN_KINDS, planHome, planPath, planText, storeTopics, writePlans } from "./plan-home.ts";
export { busyBranches, busyTopics, checkPlans, movePlans } from "./plans-move.ts";
export type { PlanKind, ReadOpts as PlanReadOpts } from "./plan-home.ts";
