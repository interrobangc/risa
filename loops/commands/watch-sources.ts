// What build's watch is handed of other areas (RISA-5043): the workers' facts, the jobs with each one's
// state read, and how long a slice usually takes. For `risa watch` and the lander's reading alike, so the
// two never disagree.
import type { WatchSources } from "../build/door.ts";
import { readData, usualTime } from "../cost/metrics.ts";
import { liveJobs } from "../dispatch/dispatch-stuck.ts";
import { readRecords } from "../jobs/door.ts";
import { runLogIn } from "../shared/run-log-path.ts";
import { workerFacts } from "./workers.ts";

export const watchSources: WatchSources = {
  workers: workerFacts,
  liveJobs: (where) => liveJobs(readRecords(where)),
  usual: ({ env, loops }) =>
    usualTime(readData({ runLog: runLogIn(env, loops) }), { kind: "slice", branchKind: "slice" }),
};
