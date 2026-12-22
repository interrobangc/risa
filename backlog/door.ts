// Backlog's door: all other code imports of it (PAGE.md; its names are listed in seal.json). It
// gives parsed items and topics, never the text, and is handed its config. It loads with
// require() too, so nothing it reaches has a top-level await; what reads the project's config as
// it loads, or is large, loads on a call.
import { createRequire } from "node:module";
import type { Given } from "./backlog-cli.ts";
import type { Planned } from "./backlog-context.ts";

export { backlogFiles } from "./amend.ts";
export { checkpointWhy, heldText, isCheckpoint, isFinished } from "./questions.ts";
export {
  newInboxLines,
  onHub,
  openTopics,
  queueFolder,
  readBacklog,
  stillQueued,
  subjectIds,
  topicState,
  unfiledEntries,
} from "./reads.ts";
export type { Given, WordRun } from "./backlog-cli.ts";
export type { Releases } from "./moves/backlog-to-hub.ts";
export type { BacklogRead, Item, QueuedEntry, ReadOpts, Topic } from "./reads.ts";

const require = createRequire(import.meta.url);

// ---- the commands' reads, in the caller's process ----

const processReads = (): typeof import("./tick-read.ts") => require("./tick-read.ts");
/** The dispatcher tick's one read (tick-read.ts). */
export const tickRead: typeof import("./tick-read.ts").tickRead = (...a) => processReads().tickRead(...a);
/** A slice start's reads, from the store's copy its caller fetched (tick-read.ts). */
export const sliceRead: typeof import("./tick-read.ts").sliceRead = (...a) => processReads().sliceRead(...a);
/** `prd list --json`'s rows (backlog-cli.ts prdRows). */
export const prdRows = async (planned: Planned) => (await import("./backlog-cli.ts")).prdRows(planned);
/** The close-out's reads and its sweep (backlog-cli.ts closeOut). */
export const closeOut = async (planned: Planned) => (await import("./backlog-cli.ts")).closeOut(planned);

/** The command: `risa backlog` on this process's arguments, with what its caller hands in. */
export const runBacklog = async (given: Given) => (await import("./backlog-cli.ts")).runBacklog(given);
