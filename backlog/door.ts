// Backlog's door: all other code imports of it (PAGE.md; its names are listed in seal.json). It
// gives parsed items and topics, never the text, and is handed its config. It loads with
// require() too, so nothing it reaches has a top-level await; what reads the project's config as
// it loads, or is large, loads on a call.
import { createRequire } from "node:module";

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
export type { BacklogRead, Item, QueuedEntry, ReadOpts, Topic } from "./reads.ts";

// ---- temporary: seal.json names the part each goes with ----

export { REMOVE, StoreError, storeIdOf } from "./inbox-store-read.ts";
export { findStoreRepo, storeFor, storeProjectList, storeProjects } from "./inbox-store-write.ts";
export { PLAN_KINDS, planHome, planPath, planText } from "./plan-home.ts";
export { prefsText } from "./prefs-home.ts";
export type { ReadOpts as PrefsReadOpts } from "./prefs-home.ts";
export {
  LandingRefusal,
  appendLanding,
  landingText,
  landingsPath,
  listLandings,
  writeLanding,
} from "./landing-home.ts";
export { CODE_SKEPTIC_FABLE, fableRow, plannerModel } from "./questions.ts";

const require = createRequire(import.meta.url);
type Plans = typeof import("./plan-copy.ts");
const plans = (): Plans => require("./plan-copy.ts");
export const fixesColumns: Plans["fixesColumns"] = (...a) => plans().fixesColumns(...a);
export const formatted: Plans["formatted"] = (...a) => plans().formatted(...a);
export const localPath: Plans["localPath"] = (...a) => plans().localPath(...a);
export const planAnswer: Plans["planAnswer"] = (...a) => plans().planAnswer(...a);
export const reformat: Plans["reformat"] = (...a) => plans().reformat(...a);

// ---- the commands' reads, in the caller's process ----

/** The dispatcher tick's one read (tick-read.ts). */
export const tickRead: typeof import("./tick-read.ts").tickRead = (...a) =>
  (require("./tick-read.ts") as typeof import("./tick-read.ts")).tickRead(...a);
/** `prd list --json`'s rows (backlog-cli.ts prdRows). */
export const prdRows = async () => (await import("./backlog-cli.ts")).prdRows();
/** The close-out's reads and its sweep (backlog-cli.ts closeOut). */
export const closeOut = async () => (await import("./backlog-cli.ts")).closeOut();
