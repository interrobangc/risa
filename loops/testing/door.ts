// Testing's door (RISA-4929): the only module of loops/testing/ another context imports (seal.json,
// which also lists what it may export and what is run or loaded by path); what testing is and must
// never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: light
// commands and tests' small copies of loops/ load it, and vitest.config.mjs's own graph reaches it.
export {
  FAILURE_COLUMNS,
  checkSignals,
  failureCounts,
  failureKind,
  parseLog,
  prdOf,
  signalRun,
} from "./check-times.ts";
export type { FailureCounts, FailureKind, Run, Signal } from "./check-times.ts";
export { LEASE_KINDS } from "./lease-kinds.ts";
export { TABLE_FILE, readTableFiles } from "./test-table.ts";
export { usualCheck, usualOfLast } from "./usual-time.ts";
export type { Usual } from "./usual-time.ts";

export type { Io as CiIo, Run as CiRun } from "./ci-client.ts";
/** The CI client, loaded when asked: it awaits as it loads, which this door may not. */
export const ciClient = () => import("./ci-client.ts");
/** CI's filing: the backlog's calls and what blame hands its findings to, loaded when asked. */
export const ciFiling = () => import("./ci-filing.ts");
/** The requested runs with no verdict yet, loaded alone: a small copy of loops/ needs no more of ci/. */
export const ciOutstanding = () => import("../../ci/outstanding.mjs");
