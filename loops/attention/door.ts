// Attention's door (RISA-4986): the only module of loops/attention/ another context imports
// (seal.json, which also lists what it may export); what attention is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: the front
// door loads it before every gated command. It never reaches the store's hub-ops.ts. Reports and signals
// load on a call, as they bring backlog's and messaging's doors; so does the wait, which
// no hub call needs. A module loaded on a call is a second copy under vitest, blind to a store a test
// stubs, so what writes to the store loads with the door.
import { createRequire } from "node:module";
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
  ARCHIVE_DAYS,
  AskError,
  BLOCKS,
  DEFAULT_WAIT_MIN,
  DISPATCHER_SESSIONS,
  NEVER_DEFAULT,
  REPORT_DAYS,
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
export { doneTopicsOf, movedPastWhy, tidyAsks } from "./tidy.ts";
export { answersOps } from "./hub-answers.ts";
export {
  AnswerError,
  KEEP_MS,
  addAnswer,
  answersFileFor,
  answersStep,
  onHubAnswers,
  parseAnswers,
  renderAnswers,
  resolveReply,
} from "./answers.ts";
export type { Answers, Entry } from "./answers.ts";
export { askOrMessage, askState, messageState, messagesById } from "./wait-states.ts";
export { ReportError } from "./report-error.ts";
export type { ReportPorts } from "./report.ts";
export type { FilePorts } from "./report-file.ts";
export { gateText, statusText } from "./notice-gate.ts";
export { MAX_TEXT, createNotice, listNotices, noticesDirOf, oneLine, withdrawNotice } from "./notices.ts";
export type { Notice } from "./notices.ts";

const require = createRequire(import.meta.url);
/** The function NAME of a module loaded by LOAD on the first call. */
const onCall = <M, K extends keyof M>(load: () => M, name: K): M[K] =>
  // One module's own function, its arguments passed on as they come.
  ((...args: unknown[]) => (load()[name] as (...a: unknown[]) => unknown)(...args)) as M[K];

const reports = (): typeof import("./report.ts") => require("./report.ts");
export const reportUsage = onCall(reports, "reportUsage");
export const runReport = onCall(reports, "runReport");

const filing = (): typeof import("./report-file.ts") => require("./report-file.ts");
export const runReportFile = onCall(filing, "runReportFile");

const signals = (): typeof import("./signal.ts") => require("./signal.ts");
export const foldLabel = onCall(signals, "foldLabel");
export const parseSignal = onCall(signals, "parseSignal");
export const rescueDue = onCall(signals, "rescueDue");
export const signalReport = onCall(signals, "signalReport");
export const signalUsage = onCall(signals, "signalUsage");

const waits = (): typeof import("./listen.ts") => require("./listen.ts");
export const asksWaiter = onCall(waits, "asksWaiter");
export const waitAsk = onCall(waits, "waitAsk");
export const watchAsks = onCall(waits, "watchAsks");
