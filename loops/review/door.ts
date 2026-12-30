// Review's door (RISA-5024): the only module of loops/review/ another context imports (seal.json, which
// also lists what it may export and the few taken by path); what review is and must never know is in
// PAGE.md.
//
// It and what it imports load with require() too, so with no top-level await, and with a config that is
// missing or broken: nothing here reads it, or ends the process, as it loads. What a caller of a record
// doesn't need loads on a call: the briefs, the card's goals, a reviewer's run, the question's skeptic, the
// code review and the move to the hub. A module loaded on a call is a second copy under vitest, blind to a store a test
// stubs and with a SkepticError of its own, so what throws or stores loads with the door.
import { createRequire } from "node:module";
export { namedSkepticDir, skepticDir } from "./skeptic-dir.ts";
export {
  DESIGN_RETIRED,
  FIX_FIRST,
  NO_ROUND_4,
  PREPARE_TRAILER,
  ANSWER_REFUSED,
  ANSWER_REFUSED_EXIT,
  SkepticError,
  questionHash,
  type Finding,
  type SkepticRecord,
  FULL_SHA,
  PAST_ROUNDS,
} from "./verdict-values.ts";
export { getRecord, hubProject, listRecords, type SkepticDir } from "./record-store.ts";
export { formatRecords, recordVerdict } from "./records.ts";
export {
  checkReader,
  landAnswer,
  PAST_ROUNDS_MODEL,
  PAST_ROUNDS_SKEPTIC,
  pastRoundsYes,
  type Speaker,
  yesesLine,
} from "./past-rounds.ts";
export { checkFable, checkRecord, useRecord, type Wanted } from "./spending.ts";
export { lastLanded, markLanded, markPlanStart, planVerdict } from "./marks.ts";
export { codeNextRound, codeRecordsSince } from "./rounds.ts";
export { readRules } from "./review-rules.ts";
export { lastAnswer } from "./last-answer.ts";
export { gitOut, trunkRef } from "./code-diff.ts";
export type { Goal } from "./card-goals.ts";
export type { CodeReviewed } from "./code-review.ts";
export type { ItemText } from "./skeptic-briefs.ts";
export type { OtherOrders } from "./brief-words.ts";
export type { ListedSlices } from "./record-answer.ts";
export type { ReviewerLaunch } from "./skeptic-run.ts";

const require = createRequire(import.meta.url);
/** The function NAME of a module loaded by LOAD on the first call. */
const onCall = <M, K extends keyof M>(load: () => M, name: K): M[K] =>
  // One module's own function, its arguments passed on as they come.
  ((...args: unknown[]) => (load()[name] as (...a: unknown[]) => unknown)(...args)) as M[K];

const briefs = (): typeof import("./skeptic-briefs.ts") => require("./skeptic-briefs.ts");
export const pastRoundsQuestion = onCall(briefs, "pastRoundsQuestion");
export const briefParts = onCall(briefs, "briefParts");
export const codeParts = onCall(briefs, "codeParts");
export const codeSlices = onCall(briefs, "codeSlices");
export const isFixTopic = onCall(briefs, "isFixTopic");
const briefWords = (): typeof import("./brief-words.ts") => require("./brief-words.ts");
export const ordersText = onCall(briefWords, "ordersText");
export const joinParts = onCall(briefs, "joinParts");
export const planChecklist = onCall(briefs, "planChecklist");
export const skepticBrief = onCall(briefs, "skepticBrief");

const codeBriefs = (): typeof import("./code-brief.ts") => require("./code-brief.ts");
export const codeBriefStart = onCall(codeBriefs, "codeBriefStart");
export const codePart = onCall(codeBriefs, "codePart");

const goals = (): typeof import("./card-goals.ts") => require("./card-goals.ts");
export const cardGoals = onCall(goals, "cardGoals");
export const parseGoals = onCall(goals, "parseGoals");

const answers = (): typeof import("./record-answer.ts") => require("./record-answer.ts");
export const recordAnswer = onCall(answers, "recordAnswer");

const runs = (): typeof import("./skeptic-run.ts") => require("./skeptic-run.ts");
export const runSkeptic = onCall(runs, "runSkeptic");

const questions = (): typeof import("./ask-skeptic.ts") => require("./ask-skeptic.ts");
export const askSkeptic = onCall(questions, "askSkeptic");

const diffs = (): typeof import("./code-review.ts") => require("./code-review.ts");
export const codeReview = onCall(diffs, "codeReview");

const move = (): typeof import("./skeptic-move.ts") => require("./skeptic-move.ts");
export const formatMove = onCall(move, "formatMove");
export const moveSkeptics = onCall(move, "moveSkeptics");
