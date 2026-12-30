// Testing's door (RISA-4929): the only module of loops/testing/ another context imports (seal.json,
// which also lists what it may export and what is run or loaded by path); what testing is and must
// never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: light
// commands and tests' small copies of loops/ load it, and vitest.config.mjs's own graph reaches it.
export {
  FAILURE_COLUMNS,
  checkLogPath,
  checkSignals,
  failureCounts,
  failureKind,
  parseLog,
  prdOf,
  signalRun,
} from "./check-times.ts";
export type { FailureCounts, FailureKind, Run, Signal } from "./check-times.ts";
export { checkedCommit } from "./checked-commit.ts";
export { checkWeight } from "./heavy-command.ts";
export type { Project as HeavyProject } from "./heavy-command.ts";
export { LEASE_KINDS } from "./lease-kinds.ts";
export { TABLE_FILE, readTableFiles } from "./test-table.ts";
export { usualCheck, usualOfLast } from "./usual-time.ts";
export type { Usual } from "./usual-time.ts";

export type { Io as CiIo, Run as CiRun } from "./ci-client.ts";
/** The CI client, loaded when asked: it awaits as it loads, which this door may not. */
export const ciClient = () => import("./ci-client.ts");
export type { Failure as CiFailure, Placed as CiPlaced } from "./ci-evidence.ts";
/** Whose a failed run's failures are, loaded when asked. */
export const ciEvidence = () => import("./ci-evidence.ts");
/** The quarantine list, read and cut, loaded when asked. */
export const ciQuarantine = () => import("../../ci/ci-lists.mjs");
/** The durations table and the tiers' seconds, loaded when asked: test-times.mjs imports this door. */
export const ciDurations = () => import("../../ci/test-times.mjs");
/** CI's filing: the backlog's calls, the trunk's failures filed, `backlog ci-file`; loaded when asked. */
export const ciFiling = () => import("./ci-filing.ts");
/** The requested runs with no verdict yet, loaded alone: a small copy of loops/ needs no more of ci/. */
export const ciOutstanding = () => import("../../ci/outstanding.mjs");
