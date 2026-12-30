// Usage's door (RISA-4926): the only module of loops/usage/ another context imports (seal.json,
// which also lists what it may export); what usage is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: the
// hub's child process and every status line load it. None of them imports config-or-exit.ts, which
// exits as it loads: a broken config is the fronts' to tell. Nor does one import the store's
// hub-ops.ts, which imports this door for costOps and providerUsageOps.
import { createRequire } from "node:module";

export {
  accountReading,
  lastLimits,
  nextAsked,
  readAccounts,
  usageFolder,
  usageFolderFor,
  usageFolders,
} from "./accounts.ts";
export type { AccountUsage, Asked, LastFigure, LastUse } from "./accounts.ts";
export {
  clearStalled,
  envAccount,
  markStalled,
  modelLimit,
  readReadings,
  readUsage,
  runStatusLine,
  runStopFailure,
  sameReset,
  staleMsOf,
  stallHolds,
  usageDirOf,
  writeReading,
} from "./limits.ts";
export type { Merged, ModelLimit, PidOf, Reading, Window } from "./limits.ts";
export { clock, report as limitsReport, statusLine, usageWord } from "./limits-text.ts";
export { logRoots, topicFolders, transcriptRows } from "./collect.ts";
export type { SessionFacts } from "./collect.ts";
export { backfillNamed, sweepStanding, unsweptHotfixRows } from "./cost-standing.ts";
export { itemTopics, landedByDay, topicKinds } from "./cost-items.ts";
export type { Churn } from "./cost-items.ts";
export { itemsBody, reportBody, unpricedLine } from "./cost-report.ts";
export type { ItemsFacts } from "./cost-report.ts";
export type { LanesFacts } from "./lane-report.ts";
export { costOps, costProjects, costRows, putCostRows } from "./hub-cost.ts";
export type { HubFn } from "./hub-cost.ts";
export { LIMIT_MINUTES, providerUsageOps } from "./hub-provider-usage.ts";
export type { AccountLimits, LimitTold } from "./hub-provider-usage.ts";
export {
  checkHub,
  hubConfigured,
  hubDownLine,
  hubFault,
  importLedgers,
  ledgerDir,
  notImported,
  projectRows,
  writeLedger,
} from "./ledger.ts";
export { isDay } from "./rows.ts";
export type { Row } from "./rows.ts";
export { BASE_MODEL, PRICES, priceOf, unpricedModels, weightedTokens } from "./token-price.ts";
export type { Price, Prices, WeightRow } from "./token-price.ts";
export {
  NOTICE_KIND,
  NOTICE_TOPIC,
  accountReadings,
  noticeDue,
  noticeKey,
  noticeText,
  tellUsage,
} from "./usage-notice.ts";
export type { AccountReading, Notice } from "./usage-notice.ts";

// The lanes' report (RISA-5241) loads on a call: only `risa cost --lanes` needs it.
type LaneReport = typeof import("./lane-report.ts");
const laneReportModule = () => createRequire(import.meta.url)("./lane-report.ts") as LaneReport;
export const landedBetween: LaneReport["landedBetween"] = (...a) => laneReportModule().landedBetween(...a);
export const lanesBody: LaneReport["lanesBody"] = (...a) => laneReportModule().lanesBody(...a);
