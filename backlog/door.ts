// Backlog's door: all other code imports of it (PAGE.md; its names are listed in seal.json). It
// gives parsed items and topics, never the text, and is handed its config. It loads with
// require() too, so nothing it reaches has a top-level await; what reads the project's config as
// it loads, or is large, loads on a call.
import { createRequire } from "node:module";
import type { Given } from "./backlog-cli.ts";
import type { LoadedConfig } from "./backlog-cli.ts";
import type { Handed } from "./backlog-context.ts";

export { backlogFiles } from "./storage/amend.ts";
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
export { BacklogError } from "./items.ts";
export type { Marked as MarkedRank, NewRank, Rank, Ranks } from "./ranks.ts";
export { waitOnItem } from "./unblock.ts";
export type { Notice } from "./notices.ts";
export type { Resolved, Wait } from "./unblock.ts";
export type { TrunkEdit, TrunkFiling } from "./trunk-filing.ts";
export type { Given, Ran, WordRun } from "./backlog-cli.ts";
export type { Releases } from "./moves/backlog-to-hub.ts";
export type { Areas } from "./topic-rows.ts";
export type { BacklogRead, Item, QueuedEntry, ReadOpts, Topic } from "./reads.ts";

const require = createRequire(import.meta.url);

// ---- the commands' reads, in the caller's process ----

const processReads = (): typeof import("./tick-read.ts") => require("./tick-read.ts");
/** The dispatcher tick's one read (tick-read.ts). */
export const tickRead: typeof import("./tick-read.ts").tickRead = (...a) => processReads().tickRead(...a);
/** A slice start's reads, from the store's copy its caller fetched (tick-read.ts). */
export const sliceRead: typeof import("./tick-read.ts").sliceRead = (...a) => processReads().sliceRead(...a);
/** `prd list --json`'s rows, by CONFIG (backlog-cli.ts prdRows). */
export const prdRows = async (config: LoadedConfig, handed: Handed) =>
  (await import("./backlog-cli.ts")).prdRows(config, handed);
/** The close-out's reads and its sweep, by CONFIG (backlog-cli.ts closeOut). */
export const closeOut = async (config: LoadedConfig, handed: Handed) =>
  (await import("./backlog-cli.ts")).closeOut(config, handed);

/** What of a notice no one has told yet, as the messages to send now (notices.ts). */
export const telling: typeof import("./notices.ts").telling = (n) =>
  (require("./notices.ts") as typeof import("./notices.ts")).telling(n);

/** One of them was told: no later run gives it again (notices.ts). */
export const told: typeof import("./notices.ts").told = (n) =>
  (require("./notices.ts") as typeof import("./notices.ts")).told(n);

/** The command: `risa backlog` on this process's arguments, with what its caller hands in; the caller sends its notices, then ends it. */
export const runBacklog = async (given: Given) => (await import("./backlog-cli.ts")).runBacklog(given);
