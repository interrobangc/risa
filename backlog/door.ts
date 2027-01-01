// Backlog's door: all other code imports of it (PAGE.md; its names are listed in seal.json). It
// gives parsed items and topics, never the text, and is handed its config. It loads with
// require() too, so nothing it reaches has a top-level await; what reads the project's config as
// it loads, or is large, loads on a call.
import { createRequire } from "node:module";
import type { Given } from "./command.ts";

export { backlogFiles, isBacklogMessage, isBacklogSubject } from "./storage/amend.ts";
export { checkpointWhy, heldText, isCheckpoint, isFinished, waitsOnHold } from "./questions.ts";
export {
  newInboxLines,
  onHub,
  openTopics,
  openTopicsOn,
  CLONE_FRESH_MS,
  queueFolder,
  readBacklog,
  stillQueued,
  subjectIds,
  topicState,
  unfiledEntries,
} from "./reads.ts";
export {
  RANKS_FILE,
  checkRank,
  closedRanks,
  dropRank,
  parseRanks,
  placeOf,
  ranksFor,
  renderRanks,
  setRank,
} from "./ranks.ts";
export { BacklogError, isSentId } from "./items.ts";
export { hubStatuses } from "./storage/hub-home.ts";
export type { Marked as MarkedRank, NewRank, Rank, Ranks } from "./ranks.ts";
export { waitOnItem } from "./unblock.ts";
export type { Notice } from "./notices.ts";
export type { Resolved, Wait } from "./unblock.ts";
export type { TrunkEdit, TrunkFiling } from "./trunk-filing.ts";
export type { Given, Ran, WordRun } from "./command.ts";
export type { Filed, Match, Report } from "./report-filing.ts";
export type { LoadedConfig, Offering, OrderItem, OrderItems } from "./run.ts";
export type { Releases } from "./moves/backlog-to-hub.ts";
export type { Areas } from "./topic-rows.ts";
export type { BacklogRead, Item, QueuedEntry, ReadOpts, Topic } from "./reads.ts";

const require = createRequire(import.meta.url);

// ---- the reads, and a report's filing, in the caller's process ----

const processReads = (): typeof import("./tick-read.ts") => require("./tick-read.ts");
/** The dispatcher tick's one read (tick-read.ts). */
export const tickRead: typeof import("./tick-read.ts").tickRead = (...a) => processReads().tickRead(...a);
/** A slice start's reads, from the store's copy its caller fetched (tick-read.ts). */
export const sliceRead: typeof import("./tick-read.ts").sliceRead = (...a) => processReads().sliceRead(...a);
/** One topic's items that aren't archived (tick-read.ts). */
export const topicItems: typeof import("./tick-read.ts").topicItems = (...a) =>
  processReads().topicItems(...a);
/** The topics on hold (tick-read.ts). */
export const heldTopics: typeof import("./tick-read.ts").heldTopics = (...a) =>
  processReads().heldTopics(...a);
/** The close-out's reads and its sweep (tick-read.ts). */
export const closeOut: typeof import("./tick-read.ts").closeOut = (...a) => processReads().closeOut(...a);

/** A report filed: noted, reopened or added, or what looks like it (report-filing.ts). */
export const fileReport: typeof import("./report-filing.ts").fileReport = (...a) =>
  (require("./report-filing.ts") as typeof import("./report-filing.ts")).fileReport(...a);

/** What of a notice no one has told yet, as the messages to send now (notices.ts). */
export const telling: typeof import("./notices.ts").telling = (n) =>
  (require("./notices.ts") as typeof import("./notices.ts")).telling(n);

/** One of them was told: no later run gives it again (notices.ts). */
export const told: typeof import("./notices.ts").told = (n) =>
  (require("./notices.ts") as typeof import("./notices.ts")).told(n);

/** The command, as GIVEN; the caller sends its notices, then ends it. */
export const runBacklog = async (given: Given) => (await import("./command.ts")).runBacklog(given);
