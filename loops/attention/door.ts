// Attention's door (RISA-4986): the only module of loops/attention/ another context imports
// (seal.json, which also lists what it may export); what attention is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and quickly: the front
// door loads it before every gated command, and every hub call through the store's hub-ops.ts, which it
// never reaches. So what no hub call needs loads on a call: reports and signals (they bring backlog's
// and messaging's doors), the wait, the notice board, the report hold and what an ask says to an item
// that waits on it. A module loaded on a call is a second copy under vitest, blind to a store a test
// stubs, so what writes to the asks' store loads with the door.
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
  answerLines,
  answeredLine,
  decidedHow,
  reviewGroup,
} from "./ask-text.ts";
export { isListed, listAsks, rankAsks, recordShown, lastShown, clearShown, reportsOf } from "./ask-list.ts";
export type { AskFacts, SessionFact } from "./ask-list.ts";
export {
  ARCHIVE_DAYS,
  AskError,
  BLOCKS,
  DEFAULT_WAIT_MIN,
  DISPATCHER_SESSIONS,
  KEPT_TOPIC,
  NEVER_DEFAULT,
  MAX_TEXT,
  REPORT_DAYS,
  REPORT_MIN,
  awaitsAnswer,
  blocksOf,
  decidedForYou,
  fromHere,
  holdsTopic,
  inOneWait,
  isDue,
  isUsers,
  markNeedsUser,
  needsUser,
  noOrderOn,
  nowIso,
  openNotice,
  sameStandingReport,
  toldAt,
  validateAsk,
  wordAsked,
} from "./ask-record.ts";
export type { Ask, AskInput, AskSkeptic, Owed, Word } from "./ask-record.ts";
export {
  answerAsk,
  awaitingAsks,
  changeAsk,
  createAsk,
  dismissAsk,
  dismissAsks,
  dismissUnanswered,
  endReport,
  getAsk,
  settleAsk,
  settleDue,
  standingReportIn,
} from "./asks.ts";
export { entries as queueEntries, hubOut } from "./asks-queue.ts";
export { markMoved, unseenFrom } from "./asks-aside.ts";
export {
  asksConfigOf,
  asksDirOf,
  asksIn,
  askNamed,
  asksProjectOf,
  drainQueue,
  listStored,
  onHub,
} from "./asks-store.ts";
export type { AsksAt } from "./asks-store.ts";
export {
  ALL_THERE,
  COORDINATOR_MIN,
  IDLE_MIN,
  RELAY_MIN,
  TENDER_ASKER,
  TENDER_MIN,
  filedReach,
  heldFor,
  joinPlans,
  rankedQuestions,
  relayFrom,
  relayOverdue,
  relayPlan,
} from "./reach.ts";
export type { Live, RankedQuestion, RelayFacts, RelayPlan, Windows } from "./reach.ts";
export { handToCoordinator, handToUser, markRelayed, setVerdict } from "./reach-marks.ts";
export { COORDINATOR_LINE, RELAY_LINE, TENDER_LINE, UNRELAYED_LINE, formatRelay } from "./reach-text.ts";
export { asksOps } from "./hub-asks.ts";
export { AGENT_TAG, PHONE_DEVICES, phoneOps } from "./hub-phone.ts";
export type { PhoneKind, PhoneNotice } from "./hub-phone.ts";
export { endAlarm, fileRang, openAlarms, ring } from "./phone-ring.ts";
export type { Ended, NewNotice, RingBy, Rung } from "./phone-ring.ts";
export { keepPhone, phoneKept } from "./phone-kept.ts";
export type { PhoneKept } from "./phone-kept.ts";
export { checkSender, sendNotice } from "./phone-send.ts";
export type { SenderRun, Sent } from "./phone-send.ts";
export { doneTopicsOf, movedPastWhy, tidyAsks } from "./tidy.ts";
export { answersOps } from "./hub-answers.ts";
export {
  ANSWERS_SUFFIX,
  AnswerError,
  KEEP_MS,
  addAnswer,
  answersStep,
  askedOf,
  onHubAnswers,
  parseAnswers,
  resolveReply,
} from "./answers.ts";
export type { Answers, Entry } from "./answers.ts";
export { ReportError } from "./report-error.ts";
export type { ReportPorts } from "./report.ts";
export type { FilePorts } from "./report-file.ts";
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

const board = (): typeof import("./notices.ts") => require("./notices.ts");
export const createNotice = onCall(board, "createNotice");
export const listNotices = onCall(board, "listNotices");
export const noticesDirOf = onCall(board, "noticesDirOf");
export const oneLine = onCall(board, "oneLine");
export const withdrawNotice = onCall(board, "withdrawNotice");

const boardGate = (): typeof import("./notice-gate.ts") => require("./notice-gate.ts");
export const gateText = onCall(boardGate, "gateText");
export const statusText = onCall(boardGate, "statusText");

const hold = (): typeof import("./report-hold.ts") => require("./report-hold.ts");
export const heldLine = onCall(hold, "heldLine");
export const heldReports = onCall(hold, "heldReports");
export const heldRows = onCall(hold, "heldRows");
export const isReport = onCall(hold, "isReport");
export const leftToTender = onCall(hold, "leftToTender");
export const reportMinOf = onCall(hold, "reportMinOf");
export const reportWindowEnd = onCall(hold, "reportWindowEnd");
export const staleUndone = onCall(hold, "staleUndone");
export const undoneMinOf = onCall(hold, "undoneMinOf");

const states = (): typeof import("./wait-states.ts") => require("./wait-states.ts");
export const askOrMessage = onCall(states, "askOrMessage");
export const askState = onCall(states, "askState");
export const messageState = onCall(states, "messageState");
export const messagesById = onCall(states, "messagesById");
export const sentState = onCall(states, "sentState");
