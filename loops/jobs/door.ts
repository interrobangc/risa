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
  comesBack,
  followUpOver,
  jobState,
  liveWait,
  tailLines,
  waitExitOf,
} from "./record.ts";
export { jobFolder, readRecord, readRecords } from "./reader.ts";
export type { Jobs, ReadJob as JobRecord } from "./reader.ts";
export { LIST_USAGE, SHOW_USAGE, list, show } from "./list.ts";
export { JOB_USAGE, jobCommand, runToExit } from "./command.ts";
export { startJob, stopJob, waitJob } from "./control.ts";
export { oldJobs } from "./prune.ts";
export { resultOf, startWait } from "./waits.ts";
export type { NewWait } from "./waits.ts";
