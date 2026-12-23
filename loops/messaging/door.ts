// Messaging's door (RISA-4928): the only module of loops/messaging/ another context imports
// (seal.json, which also lists what it may export); what messaging is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: every
// hub call's process and the session hooks load it. It never reaches the store's hub-ops.ts, which
// imports it.
export { machineKey, signEnvelope, verifyEnvelope } from "./envelope.ts";
export { mailOps } from "./hub-messages.ts";
export { turnsOps } from "./hub-turns.ts";
export {
  MAX_QUEUED,
  MAX_TEXT,
  MessageError,
  NOTE_STALE_MS,
  RISA_SENDER,
  backlogMailbox,
  checkText,
  createMessage,
  dropNotice,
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
  markReadSent,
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
  setAside,
  speakerOf,
  stampGen,
  stampHubId,
  undoneFiles,
  unsentReads,
  writeMarker,
  writeNote,
} from "./messages.ts";
export type { NewMessage, Who } from "./messages.ts";
export { publishTurns } from "./turn-publish.ts";
export type { Cursor } from "./turn-publish.ts";
