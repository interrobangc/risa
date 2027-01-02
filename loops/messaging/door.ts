// Messaging's door (RISA-4928): the only module of loops/messaging/ another context imports
// (seal.json, which also lists what it may export); what messaging is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: every
// hub call's process and the session hooks load it. So the pickup, the watcher, the sweep, the
// mailbox's move, a wait and its tell (with jobs' door), which few callers need, load on a call. It never reaches the store's hub-ops.ts, which imports it.
import { createRequire } from "node:module";

export { consoleTo, parseConsole } from "./console-send.ts";
export type { ConsoleFacts } from "./console-send.ts";
export { readTakeMark, takeMark } from "./console-envelope.ts";
export { awaySig, readAwayRequest } from "./console-away.ts";
export type { AwayRequest } from "./console-away.ts";
export { topicInName } from "./address.ts";
export type { AddressFacts, Naming } from "./address.ts";
export type { PostResult, Reading, SweepTarget } from "./inbox-sweep.ts";
export { formatMessages, formatSent } from "./message-text.ts";
export { mailOps } from "./hub-messages.ts";
export { returnMail } from "./hub-mailbox.ts";
export { KEEP_MS, turnsOps } from "./hub-turns.ts";
export { NoCourier, askCourier, courierSocket } from "./courier-socket.ts";
export type { HandAnswer, HandAsk } from "./courier-socket.ts";
export { consoleMark, consoleOps } from "./hub-console.ts";
export type { CourierFacts, TakeId } from "./courier.ts";
export type { LogHere, RunRef, StopHere } from "./run-publish.ts";
export type { RunHere } from "./courier-pass.ts";
export type { MoveFacts, SessionHere } from "./mailbox-move.ts";
export {
  DONE_KEEP_MS,
  MAX_TEXT,
  MessageError,
  RISA_SENDER,
  backlogMailbox,
  hubFailed,
  isShownTo,
  listMessages,
  listMessagesHere,
  mailMoved,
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
  sessionMailbox,
  speakerOf,
} from "./messages.ts";
export type { Who } from "./messages.ts";
export { messageId, reply, sentList, sentStates, threadLines } from "./reply.ts";
export type { Caller, SentState } from "./reply.ts";
export type { RouteFacts } from "./route.ts";
export { deliverLocal, send, sendResult, sendResultHere } from "./send.ts";
export type { Leader, Reader, SendFacts, SendResult } from "./send.ts";
export { publishTurns } from "./turn-publish.ts";
export type { Cursor } from "./turn-publish.ts";
export type { Stuck, StuckTurns } from "./turn-stuck.ts";
export { OUTBOX, checkoutHere, clearOtherLeads, entries, outboxDir } from "./outbox.ts";
export type { LiveNow, PickupFacts } from "./pickup.ts";
export { STANDING, deliverHere, dropDue, readerOf, untakenLong } from "./deliver-here.ts";
export type { Untaken } from "./deliver-here.ts";
export type { SeatAt, Where } from "./deliver-here.ts";
export { WAIT_ENDED_EXIT, endOnSignal, noneUnsure, orphanTest } from "./wait-end.ts";
export type { Held } from "./wait.ts";
export { TOPIC_NAME, toldOf, waitMessage } from "./wait-message.ts";
export type { Told } from "./wait-message.ts";
export { pidOf, stopFromHere, stopOwned } from "./wait-stop.ts";
export { watchLockOf } from "./watch-lock.ts";
export { inboxKey, recordWatchedInbox, watchedInbox } from "./watch-record.ts";
export { WATCHER_ARGS, hookStartWatch, spawnWatcher } from "./watch-start.ts";

const require = createRequire(import.meta.url);
type Move = typeof import("./mailbox-move.ts");
type Pickup = typeof import("./pickup.ts");
type WaitRules = typeof import("./wait-rules.ts");
type WaitTell = typeof import("./wait-tell.ts");
type Sweep = typeof import("./inbox-sweep.ts");
type Wait = typeof import("./wait.ts");
type Watcher = typeof import("./watcher.ts");
type Courier = typeof import("./courier.ts");
type RunTurnsOps = (typeof import("./hub-run-turns.ts"))["runTurnsOps"];
type SentFilesOps = (typeof import("./hub-sent-files.ts"))["sentFilesOps"];
type PictureFiles = typeof import("./picture-files.ts");
type SentFileStore = typeof import("./sent-file-store.ts");
type TopicMail = typeof import("./topic-mail.ts");
/** The operations of phone chat's published conversations, which the courier alone calls. */
export const runTurnsOps: RunTurnsOps = {
  "run_turns.append": async (...a) =>
    (await import("./hub-run-turns.ts")).runTurnsOps["run_turns.append"](...a),
  "run_turns.positions": async (...a) =>
    (await import("./hub-run-turns.ts")).runTurnsOps["run_turns.positions"](...a),
};
/** The operations of the files agents sent the user: the courier's, and tidy's. */
export const sentFilesOps: SentFilesOps = {
  "files.put": async (...a) => (await import("./hub-sent-files.ts")).sentFilesOps["files.put"](...a),
  "files.expire": async (...a) => (await import("./hub-sent-files.ts")).sentFilesOps["files.expire"](...a),
  "files.stale": async (...a) => (await import("./hub-sent-files.ts")).sentFilesOps["files.stale"](...a),
};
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
/** The session a wait's role is, the live waits that tell a session, and the telling. */
export const sessionOf: WaitRules["sessionOf"] = (...a) =>
  (require("./wait-rules.ts") as WaitRules).sessionOf(...a);
export const told: WaitRules["told"] = (...a) => (require("./wait-rules.ts") as WaitRules).told(...a);
export const tell: WaitTell["tell"] = (...a) => (require("./wait-tell.ts") as WaitTell).tell(...a);
/** One sweep of the mailboxes, new mail posted to the sessions that take posts. */
export const sweepInboxes: Sweep["sweepInboxes"] = async (...a) =>
  (await import("./inbox-sweep.ts")).sweepInboxes(...a);
/** `messages --wait`'s block until there is mail, and the backlog session's own folder taken at once. */
export const waitForMessages: Wait["waitForMessages"] = async (...a) =>
  (await import("./wait.ts")).waitForMessages(...a);
export const takeOwn: Wait["takeOwn"] = (...a) => (require("./wait.ts") as Wait).takeOwn(...a);
/** The undone messages a session or the user sent a session since a time; a program's notice is none. */
export const wordsSince: TopicMail["wordsSince"] = (...a) =>
  (require("./topic-mail.ts") as TopicMail).wordsSince(...a);
/** The pictures of phone chat's messages kept here that may go now, and their removal: how many went. */
export const stalePictures: PictureFiles["stalePictures"] = (...a) =>
  (require("./picture-files.ts") as PictureFiles).stalePictures(...a);
export const dropStalePictures: PictureFiles["dropStalePictures"] = (...a) =>
  (require("./picture-files.ts") as PictureFiles).dropStalePictures(...a);
/** The files agents sent the user that are kept here and may go now, and their removal: how many went. */
export const staleStaged: SentFileStore["staleStaged"] = (...a) =>
  (require("./sent-file-store.ts") as SentFileStore).staleStaged(...a);
export const dropStaleStaged: SentFileStore["dropStaleStaged"] = (...a) =>
  (require("./sent-file-store.ts") as SentFileStore).dropStaleStaged(...a);
/** The pickup's loop, until it is stopped. */
export const watch: Watcher["watch"] = async (...a) => (await import("./watcher.ts")).watch(...a);
/** The courier's loop, until it is stopped. */
export const runCourier: Courier["runCourier"] = async (...a) =>
  (await import("./courier.ts")).runCourier(...a);
