// Messaging's door (RISA-4928): the only module of loops/messaging/ another context imports
// (seal.json, which also lists what it may export); what messaging is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: every
// hub call's process and the session hooks load it. So the pickup, the watcher, the sweep and the mailbox's move,
// which few callers need, load on a call. It never reaches the store's hub-ops.ts, which imports it.
import { createRequire } from "node:module";

export { consoleTo, parseConsole } from "./console-send.ts";
export type { ConsoleFacts } from "./console-send.ts";
export { topicInName } from "./address.ts";
export type { AddressFacts, Naming } from "./address.ts";
export type { PostResult, Reading, SweepTarget } from "./inbox-sweep.ts";
export { mailOps } from "./hub-messages.ts";
export { turnsOps } from "./hub-turns.ts";
export type { MoveFacts, SessionHere } from "./mailbox-move.ts";
export {
  MAX_TEXT,
  MessageError,
  backlogMailbox,
  hubFailed,
  isShownTo,
  lineOf,
  listMessages,
  listMessagesHere,
  mailboxDir,
  markDelivered,
  markDone,
  markDoneHere,
  markShown,
  markShownHere,
  mayHold,
  movedBox,
  ownMailbox,
  readConsoleKey,
  readNote,
  releaseDelivered,
  sentBySelf,
  sessionMailbox,
  speakerOf,
} from "./messages.ts";
export type { Who } from "./messages.ts";
export { messageId, reply, sentList, threadLines } from "./reply.ts";
export type { Caller, SentRow } from "./reply.ts";
export type { RouteFacts } from "./route.ts";
export { deliverLocal, send, sendResult, sendResultHere } from "./send.ts";
export type { SendFacts, SendResult } from "./send.ts";
export { publishTurns } from "./turn-publish.ts";
export type { Cursor } from "./turn-publish.ts";
export { OUTBOX, checkoutHere, entries, outboxDir } from "./outbox.ts";
export type { PickupFacts } from "./pickup.ts";
export { pidOf, stopFromHere, stopOwned } from "./wait-stop.ts";
export { liveHolder, watchLockOf } from "./watch-lock.ts";
export { inboxKey, recordWatchedInbox, watchedInbox } from "./watch-record.ts";
export { WATCHER_ARGS, hookStartWatch, spawnWatcher } from "./watch-start.ts";

const require = createRequire(import.meta.url);
type Move = typeof import("./mailbox-move.ts");
type Pickup = typeof import("./pickup.ts");
type Sweep = typeof import("./inbox-sweep.ts");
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
/** One sweep of the mailboxes, new mail posted to the sessions that take posts. */
export const sweepInboxes: Sweep["sweepInboxes"] = async (...a) =>
  (await import("./inbox-sweep.ts")).sweepInboxes(...a);
/** The pickup's loop, until it is stopped. */
export const watch: Watcher["watch"] = async (...a) => (await import("./watcher.ts")).watch(...a);
