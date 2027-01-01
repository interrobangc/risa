// Planning's door (RISA-4925): the only module of loops/planning/ another context imports
// (seal.json, which also lists what it may export); what planning is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and nothing here
// ends the process as it loads (config-or-exit.ts does): the programs status-trim.ts, which does,
// and plan-sync.ts are never exported here (page.test.mjs). The backlog's and agent roles' doors
// are loaded on a call: every start of a hook or a prompt pays for what loads with this.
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
  storedPlan,
  withCopies,
} from "./plan-copy.ts";
export {
  PLAN_KINDS,
  fixRules,
  planFile,
  planFileIn,
  planHome,
  planPath,
  PlanUnread,
  planText,
  publishedPlan,
  storeTopics,
  writePlans,
} from "./plan-home.ts";
export { busyBranches, busyTopics, checkPlans, movePlans } from "./plans-move.ts";
export {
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
export type { SliceFields, UnitKind } from "./slice-fields.ts";
export type { StatusRow } from "./status.ts";
export {
  NO_CARD_WAIT,
  cardAt,
  cardIn,
  cardSection,
  oneLine,
  opensField,
  acceptorText,
  readCard,
  splitOutside,
  withCard,
} from "./card-text.ts";
export type { Card } from "./card-text.ts";
export { findCard, isGo, isUnread, secondCard, stampCard, verifyCard, whyNoGo } from "./card-gate.ts";
export type { AskPort, CardAsk, WaitLine } from "./card-gate.ts";
export { hotTopics, isStanding, runningHot } from "./hot-topics.ts";
export type { PrdRow, RunningHot } from "./hot-topics.ts";
export { fileLater, laterOf } from "./card-later.ts";
export { AS_CARDED, CARD_BUILDS, isLateCard, ownWords } from "./card-answer.ts";
export { anchorsRun } from "./anchors.ts";
export { planNeeds } from "./plan-needs.ts";
export { planCli } from "./plan-check.ts";
export type { RunningRead } from "./plan-check.ts";
export { builderDefault, markBuilder } from "./builder-default.ts";
export { builderTopic, rowFlags, topicFlags } from "./builder-topic.ts";
export { flagsOrNull } from "./planner-model.ts";
