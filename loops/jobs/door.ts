// Jobs' door (RISA-4773): the only module of loops/jobs/ another context imports
// (loops/checks/context-pairs.json `sealed`); what jobs is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await:
// sessions/context.ts requires modules that import it. It imports no module with a command line
// of its own.
export {
  JobRefusal,
  JobUsageError,
  LIVE_STATES,
  STATES,
  ageOf,
  comesBack,
  exitOf,
  exitPath,
  groupLive,
  inCheckout,
  isTwin,
  jobState,
  jobsDir,
  liveWait,
  logPath,
  newId,
  newRecord,
  readRecord,
  readRecords,
  runnerAlive,
  runnerCmdOf,
  runnerRead,
  settledOf,
  startLimit,
  tailLines,
  waitExitOf,
  writeRecord,
} from "./record.ts";
export type { JobRecord } from "./record.ts";
export { LIST_USAGE, SHOW_USAGE, list, show } from "./list.ts";
