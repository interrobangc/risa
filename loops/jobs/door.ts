// Jobs' door (RISA-4773): the only module of loops/jobs/ another context imports
// (seal.json, which also lists what it may export); what jobs is and must never know is in PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await:
// others require modules that import it. It never imports a module with one: job.ts, service-cli.ts
// and service-landed.ts, which run as processes.
export {
  JOB_BEGUN,
  JobRefusal,
  JobUsageError,
  LIVE_STATES,
  STATES,
  comesBack,
  followUpOver,
  jobOver,
  jobState,
  liveWait,
  runnerRead,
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
export { serviceRunner } from "./service.ts";
export { servicesPath } from "./service-config.ts";
export { servicesBehind } from "./service-opted.ts";
export { releaseServices } from "./service-release.ts";
export { runningServices, serviceLines } from "./services-here.ts";
