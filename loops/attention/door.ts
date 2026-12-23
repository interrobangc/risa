// Attention's door (RISA-4986): the only module of loops/attention/ another context imports
// (seal.json, which also lists what it may export); what attention is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: the front
// door loads it before every gated command. It never reaches the store's hub-ops.ts.
export {
  countdown,
  clock,
  shorten,
  formatAsk,
  formatAsks,
  formatAsksShort,
  formatArchived,
  formatReview,
  answeredLine,
  decidedHow,
  reviewGroup,
} from "./ask-text.ts";
export { isListed, listAsks, rankAsks, recordShown, lastShown, clearShown } from "./ask-list.ts";
export type { AskFacts, SessionFact } from "./ask-list.ts";
export {
  AskError,
  BLOCKS,
  DEFAULT_WAIT_MIN,
  DISPATCHER_SESSIONS,
  NEVER_DEFAULT,
  awaitsAnswer,
  blocksOf,
  decidedForYou,
  fromHere,
  holdsTopic,
  inOneWait,
  isDue,
  markNeedsUser,
  needsUser,
  nowIso,
  openNotice,
  sameStandingReport,
  toldAt,
  validateAsk,
} from "./ask-record.ts";
export type { Ask, AskInput, AskSkeptic, Owed } from "./ask-record.ts";
export {
  answerAsk,
  awaitingAsks,
  changeAsk,
  createAsk,
  dismissAsk,
  dismissAsks,
  folderAsks,
  getAsk,
  settleAsk,
  settleDue,
  standingReportIn,
} from "./asks.ts";
export { entries as queueEntries, hubOut } from "./asks-queue.ts";
export {
  MOVE_WAIT_MS,
  RENUMBERED_MS,
  askFileIds,
  asksConfigOf,
  asksDirOf,
  asksIn,
  asksProjectOf,
  drainQueue,
  highestNumber,
  listStored,
  onHub,
  readAskFile,
  readMarker,
  storeFor,
  takeAskLock,
  takeMoveLock,
  updateMarker,
  withAskLock,
  withSent,
} from "./asks-store.ts";
export {
  COORDINATOR_MIN,
  IDLE_MIN,
  RELAY_MIN,
  STALE_MS,
  TENDER_ASKER,
  TENDER_MIN,
  fallbackPushes,
  heldFor,
  relayFrom,
  relayOverdue,
  relayPlan,
  toPush,
} from "./reach.ts";
export type { Live, RelayFacts, RelayPlan, Windows } from "./reach.ts";
export {
  handToCoordinator,
  handToDispatcher,
  handToUser,
  markAskerPush,
  markPushed,
  markRelayed,
  queuePush,
} from "./reach-marks.ts";
export { RELAY_LINE, TENDER_LINE, formatRelay, pushLine, pushText } from "./reach-text.ts";
export {
  REPORT_MIN,
  heldLine,
  heldReports,
  heldRows,
  isReport,
  leftToTender,
  reportMinOf,
  reportWindowEnd,
  staleUndone,
  undoneMinOf,
} from "./report-hold.ts";
export { asksOps } from "./hub-asks.ts";
export { gateText, statusText } from "./notice-gate.ts";
export { MAX_TEXT, createNotice, listNotices, noticesDirOf, oneLine, withdrawNotice } from "./notices.ts";
export type { Notice } from "./notices.ts";
