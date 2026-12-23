// Planning's door (RISA-4925): the only module of loops/planning/ another context imports
// (seal.json, which also lists what it may export); what planning is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and nothing here
// ends the process as it loads (config-or-exit.ts does): status-trim.ts, which is run by path,
// is never exported here, nor plan-sync.ts.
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
export {
  FILE_EXT,
  NO_CHECK,
  formatFields,
  isFieldsLine,
  landedParts,
  lineAnchors,
  mergedSlices,
  opusReason,
  parseFieldsLine,
  planKind,
  sliceFields,
  sliceRows,
  sliceSections,
} from "./slice-fields.ts";
export {
  fromUserLines,
  openRows,
  runsThrough,
  slicesLeft,
  statusRows,
  writeRows,
  writeWaveLine,
} from "./status.ts";
export type { PlanKind, ReadOpts as PlanReadOpts } from "./plan-home.ts";
export type { SliceFields, UnitKind } from "./slice-fields.ts";
export type { StatusRow } from "./status.ts";
