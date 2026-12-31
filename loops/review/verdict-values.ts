// The review's words and values: what each kind of verdict may be, the refusal every part of the
// domain throws, a stored record's shape, and what a verdict is bound to. It reads nothing.
//
// A record: { id, kind: "ask" | "land" | "plan" | "stall" | "hard" | "code", verdict, why, option,
// session, topic, tip, action, questionHash, askerClass, slice, trigger, at } (a plan one adds its
// pass, a code one its round). The design kind is retired (DESIGN_RETIRED): old design records
// stay, unread, and a new one is refused.
import { createHash } from "node:crypto";
import { toolCmd } from "../config/config.ts";
import type { Goal } from "./card-goals.ts";

export const ID = /^s(\d+)$/;

export const ID_FILE = /^s(\d+)\.json$/;

export const FULL_SHA = /^[0-9a-f]{40}$/;

/** How long a verdict counts, in minutes (RISA_SKEPTIC_MAX_MIN). */
export const DEFAULT_MAX_MIN = 60;

/** The verdicts each kind of skeptic can give. */
export const VERDICTS: Record<string, string[]> = {
  ask: ["decide", "ask"],
  land: ["go", "no"],
  plan: ["go", "findings", "redesign", "send-back"],
  stall: ["restart", "leave", "ask"],
  hard: ["decide", "user"],
  code: ["go", "blockers", "override"],
};

/** A backlog id, as an override's why must hold one (the urgent item it filed). */
export const BACKLOG_ID = /\b[A-Z][A-Z0-9]*-\d+\b/;

/** The action of a land verdict on landing past used-up code review rounds (past-rounds.ts). */
export const PAST_ROUNDS = "past-rounds";

/** What sends a fleet call to Fable (the session's judgment, named on its hard record). */
export const TRIGGERS = ["charters", "running", "sent-back"];

/** The line a design record or brief is refused with: the plan pass replaced the design review. Made on a call, as it reads the config: this module loads with a broken one. */
export const DESIGN_RETIRED = (): string =>
  `the design review is retired: a design topic's plan gets the plan pass (${toolCmd.prd} prompt skeptic plan --topic <t>, recorded with --kind plan)`;

/**
 * A refusal: its message for the user, and its code for a caller or a test (a short slug naming
 * what was wrong: "topic", "stale", "never-list", …), so neither reads the wording.
 */
export class SkepticError extends Error {
  code: string | null;
  constructor(message: string, code: string | null = null) {
    super(message);
    this.code = code;
  }
}

/** The `code` of a SkepticError for what a reviewer's answer itself has wrong, and the exit `risa skeptic` gives it. */
export const ANSWER_REFUSED = "answer";
export const ANSWER_REFUSED_EXIT = 65;

/** A refusal of a reviewer's own answer, WHY naming its line: the next review is told of it (RISA-5566). */
export const answerRefused = (why: string): SkepticError => new SkepticError(why, ANSWER_REFUSED);

/** VALUE: RISA_SKEPTIC_MAX_MIN; returns minutes. */
export function maxAgeMin(value: string | undefined): number {
  const n = Number(value);
  return value != null && value !== "" && Number.isFinite(n) && n >= 0 ? n : DEFAULT_MAX_MIN;
}

/** The hash an ask record is bound to. */
export const questionHash = (text: string, options: string[] = []): string =>
  createHash("sha256")
    .update(JSON.stringify([text.trim(), options]))
    .digest("hex");

export type Finding = { level: string; where: string; what: string; slice?: number };

/**
 * A stored record, as getRecord reads it back: its fields (a plan one adds its pass, a code one
 * its round and findings), then when it was spent, or null.
 */
export type SkepticRecord = {
  id: string;
  kind: string;
  verdict: string;
  why: string;
  option: string | null;
  session: string | null;
  topic: string;
  tip: string | null;
  action: string | null;
  questionHash: string | null;
  askerClass: "defaults" | "waits" | null;
  slice: string | null;
  trigger: string | null;
  pass?: number | null;
  round?: number | null;
  /** The rounds this review left the topic, where the project's are short (code-area.ts); none: three. */
  rounds?: 2 | 3;
  findings?: Finding[];
  /** A builder topic's review: the answer to each goal of its card; an older record has none. */
  goals?: Goal[];
  /** An ask verdict whose answer wants the question reworded: the change, as the skeptic wrote it. */
  wording?: string;
  /** The model that gave it, where its run was named. */
  model?: string;
  /** Who gave a past-rounds verdict (past-rounds.ts). */
  reader?: string;
  at: string;
  usedAt: string | null;
};

/** The trailer on the commit `risa check-and-land` makes of what `hooks.landPrepare` changed: no fix of the branch's own. */
export const PREPARE_TRAILER = "Risa-Land-Prepare";

/** A code review's rounds: 3 only for a fix past round-2 blockers (codeRoundRefusal). */
export const CODE_ROUNDS = [1, 2, 3];

const ROUND_USAGE = "a code verdict or brief names its round: --round 1, 2 or 3";

/** The refusal for a round outside CODE_ROUNDS: "round-4" past 3, else "round". */
export const roundError = (round: number | null | undefined): SkepticError =>
  round != null && round > 3
    ? new SkepticError(NO_ROUND_4, "round-4")
    : new SkepticError(ROUND_USAGE, "round");

/** What comes before asking the user, past the last round's blockers (RISA-5627). */
export const ORDER_FIRST =
  "where an order of the user's covers it, the coordinator and a Fable skeptic answer first, and a no goes back to the builder: the user is asked only where the builder still disagrees after a fix, or one of them can't answer (_Past the review rounds_ in the landing skill)";

/** No round is run past the last, the third or a short review's second: the user decides (RISA-2916, RISA-6229). */
export const NO_ROUND_4 = `no review round is left: a fix past the last round's blockers is the user's call. ${ORDER_FIRST.replace(/^w/, "W")}. Else ask the user: land it with --no-review on their word, or close the topic for a replan`;

/** Round 2 is spent and the tip is its blockers' own: a fix comes before round 3 (RISA-3137). */
export const FIX_FIRST =
  "round 2 is spent and this tip is its blockers' own: fix the blockers first, commit the fix on top, then review that commit with --round 3";
