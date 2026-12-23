// Usage's door (RISA-4926): the only module of loops/usage/ another context imports (seal.json,
// which also lists what it may export); what usage is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: the
// hub's child process and every status line load it. None of them imports config-or-exit.ts, which
// exits as it loads: a broken config is the fronts' to tell. Nor does one import the store's
// hub-ops.ts, which imports this door for costOps.
export { accountReading, readAccounts, usageFolder, usageFolderFor } from "./accounts.ts";
export type { AccountUsage } from "./accounts.ts";
export {
  clearStalled,
  envAccount,
  markStalled,
  readReadings,
  readUsage,
  runStatusLine,
  runStopFailure,
  staleMsOf,
  stallHolds,
  usageDirOf,
  writeReading,
} from "./limits.ts";
export type { Merged, PidOf, Reading, Window } from "./limits.ts";
export { clock, report as limitsReport, statusLine, usageWord } from "./limits-text.ts";
export { logRoots, topicFolders, transcriptRows } from "./collect.ts";
export type { SessionFacts } from "./collect.ts";
export { backfillNamed, sweepStanding } from "./cost-standing.ts";
export { costOps, costProjects, costRows, costTopics, putCostRows } from "./hub-cost.ts";
export type { CostOpts, CostRow, HubFn } from "./hub-cost.ts";
export { laneHours } from "./lane-hours.ts";
export type { IsHotfix, LaneRow } from "./lane-hours.ts";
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
export { COUNTS, dayOf, isDay } from "./rows.ts";
export type { Counts, RoleOf, Row } from "./rows.ts";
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
