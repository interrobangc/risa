// A verdict checked and recorded, and the records as lines. A skeptic is a fresh subagent a session
// spawns before it asks the user or takes a risky landing; nothing here calls a model. The session
// records what it answered, and the commands that act on it (`ask`, `land`) check that record
// (spending.ts).
//
// A `decide` on a `waits` question is refused here and again when it is used: the never list is
// the user's. A stall record (the watch's `skeptic` on a slice agent) is bound to its slice and
// class: `waits` is a step on the never list, which only `ask` answers. A hard record is Fable's
// answer on a HARD fleet call: an ask record (`user` in place of `ask`) plus the trigger that sent
// it there.
import type { Goal } from "./card-goals.ts";
import { checkFindings, findingCounts } from "./findings.ts";
import { planStartOf } from "./marks.ts";
import { type Document, type SkepticDir, listRecords, storeOf } from "./record-store.ts";
import { isAncestor } from "../shared/is-main.mjs";
import { checkReader } from "./past-rounds.ts";
import { codeRecordsSince } from "./rounds.ts";
import {
  BACKLOG_ID,
  CODE_ROUNDS,
  DESIGN_RETIRED,
  FULL_SHA,
  PAST_ROUNDS,
  type Finding,
  SkepticError,
  type SkepticRecord,
  TRIGGERS,
  VERDICTS,
  questionHash,
  roundError,
} from "./verdict-values.ts";

const isAction = (a: string | null | undefined): boolean =>
  a === "force" || a === "no-review" || a === PAST_ROUNDS || /^decline \S+$/.test(a ?? "");

/** Throws a SkepticError unless the verdict is well formed for its kind. */
function validate({
  kind,
  verdict,
  why,
  option,
  tip,
  action,
  question,
  offers,
  askerClass,
  topic,
  slice,
  trigger,
  round,
  pass,
}: {
  kind: string;
  verdict: string;
  why: string;
  option: string | null;
  tip: string | null;
  action: string | null;
  question: string | null;
  offers: string[];
  askerClass: "defaults" | "waits" | null;
  topic: string;
  slice: string | null;
  trigger: string | null;
  round: number | null;
  pass: number | null;
}): void {
  if (kind === "design") throw new SkepticError(DESIGN_RETIRED(), "retired");
  if (!VERDICTS[kind])
    throw new SkepticError(`unknown kind ${kind} (ask, land, plan, stall, hard or code)`, "kind");
  if (!VERDICTS[kind].includes(verdict))
    throw new SkepticError(
      `a ${kind} skeptic answers ${VERDICTS[kind].join(", ").replace(/, (?=[^,]*$)/, " or ")}, not ${verdict}`,
      "verdict",
    );
  if (!topic) throw new SkepticError("a verdict needs a topic", "topic");
  if (!why?.trim()) throw new SkepticError("a verdict needs one line of why", "why");
  if (/[\r\n]/.test(why)) throw new SkepticError("the why is one line", "why-lines");
  if (kind === "land") {
    if (!isAction(action))
      throw new SkepticError(
        'a land verdict names its action: force, no-review, past-rounds or "decline <thread>"',
        "action",
      );
    if (!FULL_SHA.test(tip ?? ""))
      throw new SkepticError(
        "a land verdict needs the full tip it judged (--tip $(git rev-parse HEAD))",
        "tip",
      );
  } else if (kind === "code") {
    if (!FULL_SHA.test(tip ?? ""))
      throw new SkepticError("a code verdict needs the full tip it reviewed (--tip <40-hex sha>)", "tip");
    if (action != null) throw new SkepticError("only a land verdict has an action", "stray-action");
    if (round == null ? verdict !== "override" : !CODE_ROUNDS.includes(round)) throw roundError(round);
    if (verdict === "override" && !BACKLOG_ID.test(why))
      throw new SkepticError(
        "an override's why names the urgent item it filed (its backlog id, RISA-<n>)",
        "override-why",
      );
  } else if (tip != null || action != null)
    throw new SkepticError(
      "only a land verdict has a tip and an action (a code verdict, a tip)",
      "stray-tip",
    );
  if (kind === "plan") {
    if (pass !== 1 && pass !== 2)
      throw new SkepticError("a plan verdict's pass is 1 or 2: there is no third pass", "pass");
  } else if (pass != null) throw new SkepticError("only a plan verdict has a pass", "stray-pass");
  if (kind === "hard") {
    if (!TRIGGERS.includes(trigger as string))
      throw new SkepticError(`a hard verdict names its trigger: --trigger ${TRIGGERS.join("|")}`, "trigger");
  } else if (trigger != null) throw new SkepticError("only a hard verdict has a trigger", "stray-trigger");
  if (kind === "ask" || kind === "hard") {
    const a = `a${kind === "ask" ? "n" : ""} ${kind} verdict`;
    if (!question?.trim()) throw new SkepticError(`${a} needs the question it judged`, "question");
    if (askerClass !== "defaults" && askerClass !== "waits")
      throw new SkepticError(`${a} needs the asker's class: --defaults or --waits`, "class");
    if (new Set(offers).size !== offers.length) throw new SkepticError("options must differ", "offers");
  } else if (kind === "stall") {
    if (!/^\d+$/.test(slice ?? ""))
      throw new SkepticError("a stall verdict names its slice: --slice <n>", "slice");
    if (askerClass !== "defaults" && askerClass !== "waits")
      throw new SkepticError(
        "a stall verdict needs the step's class: --defaults, or --waits for the never list",
        "class",
      );
    if (askerClass === "waits" && verdict !== "ask")
      throw new SkepticError(
        "a step on the never list is the user's: a stall skeptic can only ask",
        "never-list",
      );
    if (question != null || offers.length)
      throw new SkepticError("a stall verdict has no question", "stray-question");
  } else if (question != null || askerClass != null || offers.length)
    throw new SkepticError(
      "only an ask or a hard verdict has a question, its options and a class",
      "stray-question",
    );
  if (kind !== "stall" && slice != null)
    throw new SkepticError("only a stall verdict names a slice", "stray-slice");
  if (verdict === "decide") {
    if (askerClass === "waits")
      throw new SkepticError(
        `a --waits question is the user's: a skeptic can't decide it (answer ${kind === "hard" ? "user" : "ask"})`,
        "never-list",
      );
    if (!offers.includes(option as string))
      throw new SkepticError("decide names one of the question's options", "option");
  } else if (option != null)
    throw new SkepticError("only a decide verdict chooses an option", "stray-option");
}

/**
 * Record a verdict; returns the stored record.
 * @param input pass: a plan verdict's, 1 by default; findings: a code go's or blockers' (parseFindings);
 *   goals: that answer's goal lines (parseGoals);
 *   slices: the slice numbers the code brief listed (codeSlices), each blocker naming one;
 *   repo: a checkout holding the tip, letting a code override follow a round-2 blockers tip's fix commits;
 *   reader: who gave a past-rounds verdict (past-rounds.ts)
 */
export function recordVerdict(
  dir: SkepticDir,
  input: {
    kind: string;
    verdict: string;
    why: string;
    topic: string;
    session?: string | null;
    option?: string | null;
    tip?: string | null;
    action?: string | null;
    question?: string | null;
    offers?: string[];
    askerClass?: "defaults" | "waits" | null;
    slice?: string | null;
    trigger?: string | null;
    round?: number | null;
    /** a code go's or blockers' in a project of short reviews (code-area.ts) */
    rounds?: 2 | 3 | null;
    pass?: number | null;
    findings?: Finding[] | null;
    goals?: Goal[];
    slices?: number[] | null;
    repo?: string | null;
    wording?: string | null;
    /** the model that gave it */
    model?: string | null;
    reader?: string | null;
    now?: number;
  },
): SkepticRecord {
  const {
    kind,
    verdict,
    why,
    topic,
    session = null,
    option = null,
    tip = null,
    action = null,
    question = null,
    offers = [],
    askerClass = null,
    slice = null,
    trigger = null,
    round = null,
    rounds = null,
    findings = null,
    goals = [],
    slices = null,
    repo = null,
    wording = null,
    model = null,
    reader = null,
    now,
  } = input;
  const pass = kind === "plan" ? (input.pass ?? 1) : (input.pass ?? null);
  validate({
    kind,
    verdict,
    why,
    option,
    tip,
    action,
    question,
    offers,
    askerClass,
    topic,
    slice,
    trigger,
    round: kind === "code" ? round : null,
    pass,
  });
  checkReader({ action, reader, model: model ?? undefined });
  if (kind === "plan" && pass === 2) {
    const start = planStartOf(dir, topic);
    const redesigned = listRecords(dir, { topic }).some(
      (r) =>
        r.kind === "plan" &&
        r.verdict === "redesign" &&
        (r.pass ?? 1) === 1 &&
        (start == null || Date.parse(r.at) > start),
    );
    if (!redesigned)
      throw new SkepticError(
        `a second plan pass follows only a pass-1 redesign, and ${topic} has none since its draft began`,
        "no-redesign",
      );
  }
  if (findings != null) checkFindings(kind, verdict, findings, slices);
  if (kind === "code" && verdict === "override") {
    const atTip = listRecords(dir, { topic }).some(
      (r) => r.kind === "code" && r.verdict === "blockers" && r.round === 2 && r.tip === tip,
    );
    // A fix commit on the blocked tip: a round-2 blockers since the last landing, its tip
    // an ancestor of this one (RISA-2876).
    const below =
      !atTip &&
      repo != null &&
      codeRecordsSince(dir, topic).some(
        (r) => r.verdict === "blockers" && r.round === 2 && isAncestor(repo, r.tip, tip),
      );
    if (!atTip && !below)
      throw new SkepticError(
        `an override needs a round-2 blockers record for ${topic} at ${(tip as string).slice(0, 7)} or one of its ancestors: none is recorded`,
        "no-blockers",
      );
  }
  const base: Document = {
    kind,
    verdict,
    why: why.trim(),
    option,
    session,
    topic,
    tip,
    action,
    questionHash: kind === "ask" || kind === "hard" ? questionHash(question as string, offers) : null,
    askerClass,
    slice,
    trigger,
    ...(kind === "plan" ? { pass } : {}),
    ...(kind === "code" ? { round } : {}),
    ...(rounds != null ? { rounds } : {}),
    ...(findings != null ? { findings } : {}),
    ...(goals.length ? { goals } : {}),
    ...(wording != null ? { wording } : {}),
    ...(model ? { model } : {}),
    ...(reader != null ? { reader } : {}),
    at: new Date(now ?? Date.now()).toISOString(),
  };
  return storeOf(dir).record(base);
}

/** The records as lines for `skeptic`. */
export function formatRecords(records: SkepticRecord[]): string {
  if (!records.length) return "No skeptic verdicts.";
  return records
    .map((r) => {
      const bound =
        r.kind === "land"
          ? ` ${r.action} @${(r.tip as string).slice(0, 7)}${r.reader ? ` as ${r.reader}` : ""}`
          : r.kind === "stall"
            ? ` slice ${r.slice}`
            : r.kind === "hard"
              ? ` ${r.trigger}`
              : r.kind === "code"
                ? `${r.round ? ` round ${r.round}${r.rounds ? ` of ${r.rounds}` : ""}` : ""} @${(r.tip as string).slice(0, 7)}${r.findings ? ` (${findingCounts(r.findings)})` : ""}`
                : "";
      const chose = r.option ? ` "${r.option}"` : "";
      const by = r.model ? ` by ${r.model}` : "";
      const used = r.usedAt ? " (used)" : "";
      return `${r.id}  ${r.at}  ${r.topic}  ${r.kind}${bound}: ${r.verdict}${chose}${by}${used}: ${r.why}`;
    })
    .join("\n");
}
