// Blame as evidence, through the door's ciEvidence(): whose a run's failures are, a failure's message
// on one line, and a verdict read again for a job that died in its setup.
export { messageLine } from "../../ci/blame.mjs";
export { blame } from "../../ci/ci-blame.mjs";
export { readInfra } from "../../ci/job-causes.mjs";

/** A failing test, file or job, as a verdict names it. */
export type Failure = import("../../ci/blame.mjs").Failure;
/** A failure blame has placed. */
export type Placed = import("../../ci/blame.mjs").Placed;
