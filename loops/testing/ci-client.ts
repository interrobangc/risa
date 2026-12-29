// The CI client as others take it, through the door's ciClient(): runs on GitHub, requested, listed,
// waited for and read. Its files stay under ci/, where the workflow and other projects run them by path
// (the seal's `layers`: the client, and the tiers' data and a verdict's kind of the shape). It loads by a function alone: ci-runs.mjs and tier-data.mjs await as they load.
export { DEFAULT_WAIT_MIN, EXIT, realIo } from "../../ci/ci-io.mjs";
export {
  cancelRuns,
  commitRuns,
  findVerdict,
  joinRun,
  listRuns,
  requestRun,
  rerunInfra,
  verdictLines,
} from "../../ci/ci-runs.mjs";
export { ciStatus } from "../../ci/ci-status.mjs";
export { ciTiers } from "../../ci/tier-data.mjs";
export { kindOf } from "../../ci/verdict-shape.mjs";

/** What the client reaches the machine through. */
export type Io = import("../../ci/ci-io.mjs").Io;
/** One run on GitHub. */
export type Run = import("../../ci/ci-io.mjs").Run;
