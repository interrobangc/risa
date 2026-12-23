// Messaging's door (RISA-4928): the only module of loops/messaging/ another context imports
// (seal.json, which also lists what it may export); what messaging is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: every
// hub call's process and the session hooks load it. So the pickup, the watcher and the mailbox's move,
// which few callers need, load on a call. It never reaches the store's hub-ops.ts, which imports it.
import { createRequire } from "node:module";

export { machineKey, signEnvelope } from "./envelope.ts";
export { mailOps } from "./hub-messages.ts";
export { turnsOps } from "./hub-turns.ts";
export type { MoveFacts, SessionHere } from "./mailbox-move.ts";
export {
  MAX_QUEUED,
  MAX_TEXT,
  MessageError,
  NOTE_STALE_MS,
  RISA_SENDER,
  backlogMailbox,
  checkText,
  createMessage,
  hubFailed,
  isShownTo,
  isText,
  listMessages,
  listMessagesHere,
  localId,
  localRecord,
  mailboxDir,
  markDelivered,
  markDone,
  markDoneHere,
  markShown,
  markShownHere,
  mayHold,
  movedBox,
  newStoreId,
  ownMailbox,
  readConsoleKey,
  readNote,
  releaseDelivered,
  sessionMailbox,
  speakerOf,
  stampGen,
} from "./messages.ts";
export type { NewMessage, Who } from "./messages.ts";
export { publishTurns } from "./turn-publish.ts";
export type { Cursor } from "./turn-publish.ts";
export { OUTBOX, checkoutHere, drain, entries, outboxDir, publishKey, put } from "./outbox.ts";
export type { DrainResult } from "./outbox.ts";
export type { PickupFacts } from "./pickup.ts";
export { pidOf, stopFromHere, stopOwned } from "./wait-stop.ts";
export { liveHolder, watchLockOf, watcherLive } from "./watch-lock.ts";
export { inboxKey, recordWatchedInbox, watchedInbox } from "./watch-record.ts";
export { WATCHER_ARGS, hookStartWatch, spawnWatcher } from "./watch-start.ts";

const require = createRequire(import.meta.url);
type Move = typeof import("./mailbox-move.ts");
type Pickup = typeof import("./pickup.ts");
type Watcher = typeof import("./watcher.ts");
/** A checkout's mailboxes moved to the hub, and what that did, as lines and an exit code. */
export const moveMail: Move["moveMail"] = async (...a) => (await import("./mailbox-move.ts")).moveMail(...a);
export const moveLines: Move["moveLines"] = (...a) => (require("./mailbox-move.ts") as Move).moveLines(...a);
/** One pass of the pickup, the seconds to the next, and an ended session's empty mailbox removed. */
export const pickupPass: Pickup["pickupPass"] = async (...a) =>
  (await import("./pickup.ts")).pickupPass(...a);
export const nextPassSec: Pickup["nextPassSec"] = (...a) =>
  (require("./pickup.ts") as Pickup).nextPassSec(...a);
export const dropEmptyMailbox: Pickup["dropEmptyMailbox"] = (...a) =>
  (require("./pickup.ts") as Pickup).dropEmptyMailbox(...a);
/** The pickup's loop, until it is stopped. */
export const watch: Watcher["watch"] = async (...a) => (await import("./watcher.ts")).watch(...a);
