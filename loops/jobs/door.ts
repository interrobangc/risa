// Jobs' door (RISA-4773): the only module of loops/jobs/ another context imports
// (seal.json, which also lists what it may export); what jobs is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await:
// others require modules that import it. It never imports job.ts, the one module here that runs as
// a process.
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
  jobFolder,
  jobState,
  jobsDir,
  liveWait,
  logPath,
  readRecord,
  readRecords,
  runnerAlive,
  settledOf,
  tailLines,
  waitExitOf,
  writeRecord,
} from "./record.ts";
export type { JobRecord } from "./record.ts";
export { LIST_USAGE, SHOW_USAGE, list, show } from "./list.ts";
export { JOB_USAGE, jobCommand, runToExit, unknownOption } from "./command.ts";
export { cleanOnce } from "./clean-up.ts";
export { rerunWords, startJob, stopJob, waitJob } from "./control.ts";
export { spawnRunner } from "./runner.ts";
export { resultOf, startWait } from "./waits.ts";
export type { NewWait } from "./waits.ts";
