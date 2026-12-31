// The skeptics' briefs: each part's words in words.md, filled in here
// with what code works out (the rules, the evidence, the card, the slices). Apart from the
// records (records.ts). What it is told is gathered by its callers (commands/review-facts.ts).
import type { AddedCase } from "./added-cases.ts";
import { isFixTopic } from "../shared/fix-topic.ts";
import { liveHot } from "../config/config.ts";
import { sectionOf } from "../shared/headings.ts";
import {
  cardIn,
  cardSection,
  planKind,
  readCard,
  sliceFields,
  sliceRows,
  sliceSections,
} from "../planning/door.ts";
import type { RunningHot } from "../planning/door.ts";
import { MAX_HINTS, brief, ordersText } from "./brief-words.ts";
import type { OtherOrders } from "./brief-words.ts";
import { AREA_LINE } from "./code-area.ts";
import { GOAL_LINE, type Goal } from "./card-goals.ts";
import { FINDING_LINE } from "./findings.ts";
import { CODE_ROUNDS, DESIGN_RETIRED, FULL_SHA, SkepticError, roundError } from "./verdict-values.ts";
import type { readRules } from "./review-rules.ts";

/** The rules a skeptic judges by (readRules). */
type Rules = ReturnType<typeof readRules>;

/** A brief's kinds. */
type Kind = "ask" | "land" | "plan" | "stall" | "hard" | "code";

/** A code brief's input (briefParts' `code`). */
type CodeInput = {
  tip: string;
  round: 1 | 2 | 3;
  /** the project's code reviews are short (`landing.shortReviews`): their bar for a blocker, and an area line */
  short?: boolean;
  /** a short review's second round: the named faults alone (shortReview) */
  namedOnly?: boolean;
  /** a later round of a review that kept its three rounds: a short review's full bar (keepsFullBar) */
  keepsBar?: boolean;
  diffStat: string;
  from?: string | null;
  fromBlockers?: boolean;
  /** the numbers of the slices merged since `from` or the trunk; null: git couldn't say */
  merged?: ReadonlySet<number> | null;
  rerun?: (n: number) => string | null;
  hot?: RunningHot;
  items?: ItemText[];
  /** a builder's landing with no PRD whose parts name no item */
  itemless?: boolean;
  /** a hotfix's review: its commits' messages, which say what it set out to fix when it has no
   * item, and the words it was opened with */
  hotfix?: { messages: string; opening?: string };
  /** the card's goals, each to be answered, and the last review's answers to them */
  goals?: string[];
  earlierGoals?: Goal[];
  /** the cases the diff adds to slow test files, or why they can't be told; unset: the project times no files */
  newCases?: AddedCase[] | { why: string };
};

/** A backlog item a part or a hotfix names: its text as `backlog show` prints it, or why it can't be read. */
export type ItemText = { id: string } & ({ text: string } | { why: string });

/** A brief's input (skepticBrief's). */
type BriefInput = {
  evidence: string;
  rules: Rules;
  plan?: { topic: string; text: string | null; prd?: string | null; parts?: boolean };
  earlier?: string;
  /** a code review's: why the last answer couldn't be read */
  refused?: string;
  code?: CodeInput;
  principles?: string;
  /** a plan's or a code review's: the other projects' orders it is judged by beside the rules' own */
  orders?: OtherOrders;
};

/**
 * One ## section of the slice rules (readRules' sliceRules), its heading line left out;
 * refused when the doc lost it, so a review brief never goes out without it.
 */
const sliceRule = (sliceRules: string, heading: string) => {
  const part = sectionOf(sliceRules, heading);
  if (part === undefined)
    throw new SkepticError(
      `the brief needs the slice rules' _${heading}_, and they have none`,
      "doc-missing",
    );
  return part.split("\n").slice(1).join("\n").trim();
};

/**
 * The slice-size check the plan brief carries beside the closed list: judgement only. Its counts (B-596: about 4 files, one Check file, a running
 * topic's hot file) and a missing Blocked by are `check-plan.mjs --plan`'s,
 * which the planner runs clean before the skeptic (RISA-1121).
 */
export const SLICE_SIZE_RULE = () => brief("slice-size-rule");

/**
 * The plan pass's closed list (skeptic-placement): the plan brief carries it as its own
 * text, and the planner reads it there to check its draft before briefing the skeptic.
 */
export const SKEPTIC_CHECKLIST = (parts = false) => brief("checklist", {}, parts ? ["parts"] : []);

/**
 * The plan skeptic's checklist: the closed list and the slice-size rule. The plan brief
 * carries it, and the planner's prompt carries the same text before it writes
 * (build/topic-prompt.ts, RISA-1661), so the two can't drift. PARTS: a builder topic's,
 * whose plan has parts: no model marks and no slice size, but its waves are judged (RISA-4686).
 */
export const planChecklist = (parts = false) => brief("plan-checklist", {}, parts ? ["parts"] : []);

/** What the plan pass skips: a slice's own check, or not worth a pass. */
export const PLAN_SKIP = () => brief("plan-skip");

/** Each kind's job: R, the rules (readRules); a code review's, its CODE (briefParts' input). */
const JOB: Record<Kind, (r: Rules, input: { plan?: BriefInput["plan"]; code?: CodeInput }) => string> = {
  ask: (r) => brief("job-ask", { never_list: r.neverList }),
  land: (r) => brief("job-land", { never_list: r.neverList }),
  plan: (r, { plan }) => brief("job-plan", { never_list: r.neverList }, plan?.parts ? ["parts"] : []),
  stall: (r) => brief("job-stall", { never_list: r.neverList }),
  code: (r, { plan, code }) =>
    brief(
      "job-code",
      { never_list: r.neverList, tip: code!.tip, round: code!.round, from: code!.from ?? "" },
      [
        ...(code!.from ? ["from"] : []),
        ...(code!.fromBlockers ? ["from-blockers"] : []),
        ...(code!.round >= 2 ? ["later-round"] : []),
        ...(code!.short ? ["short"] : []),
        ...(code!.namedOnly ? ["named-only"] : []),
        ...(code!.keepsBar ? ["keeps-bar"] : []),
        ...(codeParts(plan?.text) ? ["parts"] : []),
        ...(code!.hotfix ? ["hotfix"] : []),
      ],
    ),
  hard: (r) => brief("job-hard", { never_list: r.neverList }),
};

/** The question of a run on landing TOPIC's TIP past its code review rounds, whatever its brief asks (RISA-5627). */
export const pastRoundsQuestion = (topic: string, tip: string): string =>
  brief("past-rounds", { topic, tip });

/** A plan pass (RISA-1551): every fault, not the first. */
export const EVERY_FAULT = () => brief("every-fault");

const ANSWER: Record<Kind, string> = {
  ask: "decide <option> | ask",
  land: "go | no",
  plan: "go | findings | redesign",
  stall: "restart | leave | ask",
  hard: "decide <option> | user",
  code: "go | blockers",
};

/** The evidence with its path hints capped at MAX_HINTS, and a note of how many it dropped. */
function capHints(evidence: string): { text: string; hints: number; dropped: number } {
  let hints = 0;
  const lines = evidence
    .trim()
    .split("\n")
    .filter((l) => !/^hint:/.test(l) || ++hints <= MAX_HINTS);
  const dropped = hints - MAX_HINTS;
  if (dropped > 0) lines.push(brief("hints-dropped", { dropped }, dropped === 1 ? [] : ["many"]));
  return { text: lines.join("\n"), hints: Math.min(hints, MAX_HINTS), dropped: Math.max(dropped, 0) };
}

/**
 * A plan brief's card block (card-gate): the PRD's \`## Card\` section as the tool wrote it
 * and the send-back line, or the line saying it has none and when that is right.
 * Its `card`: the card's state ("answered", "not waited"), or "none". With ITEMS (a code brief of a
 * fix topic's builder, RISA-4689, or a hotfix) their texts stand where the card would: its `items` and,
 * of them, `unread`. A HOTFIX with no item has its commit messages there; the words it was opened with
 * stand below either (`opening`).
 * @param topic @param prd the topic's PRD text
 */
function cardBlock(
  topic: string,
  prd: string | null | undefined,
  kind = "plan",
  parts = false,
  items: ItemText[] = [],
  hotfix?: CodeInput["hotfix"],
  itemless = false,
): BriefPart {
  const card = prd ? readCard(prd) : null;
  const opening = hotfix?.opening?.trim();
  const on = [
    ...(card ? ["carded"] : []),
    ...(kind === "code" ? ["code"] : []),
    ...(kind === "plan" && isFixTopic(topic) ? ["fixes"] : []),
    ...(parts ? ["parts"] : []),
    ...(prd && cardIn(prd) !== null ? ["unreadable"] : []),
    ...(items.length ? ["items"] : []),
    ...(hotfix ? ["hotfix"] : []),
    ...(opening ? ["opening"] : []),
    ...(itemless ? ["itemless"] : []),
  ];
  const texts = items.map((it) =>
    "text" in it
      ? brief("item", { id: it.id, item_text: it.text.trim() })
      : brief("item-unread", { id: it.id, why: it.why }),
  );
  const values = {
    topic,
    ...(card
      ? { card_section: cardSection(card, { unwaited: card.state === "not waited", read: card.read }) }
      : {}),
    ...(items.length ? { item_texts: texts.join("\n\n") } : {}),
    ...(hotfix && !items.length ? { messages: hotfix.messages } : {}),
    ...(opening ? { opening } : {}),
  };
  const named = items.length
    ? { items: items.map((it) => it.id), unread: items.filter((it) => "why" in it).map((it) => it.id) }
    : {};
  const alone = { ...(itemless ? { itemless } : {}), ...(opening ? { opening: true } : {}) };
  return {
    part: "card",
    card: card?.state ?? "none",
    ...named,
    ...alone,
    text: `\n${brief("card", values, on)}\n`,
  };
}

/** A plan or code brief's orders: `projects` and `unread` name the other projects', each only by its name. */
const ordersBlock = (
  rules: Rules,
  others: OtherOrders = { projects: [], unread: [] },
  plan = false,
): BriefPart => ({
  part: "orders",
  projects: others.projects.map((p) => p.project),
  unread: others.unread.map((u) => u.project),
  text: `\n${ordersText(rules.preferences, others, { plan })}\n`,
});

/** A code brief's goals, numbered from 1, and what the last review answered (EARLIER). */
const goalsBlock = (goals: string[], earlier: Goal[]): BriefPart => ({
  part: "goals",
  goals: goals.length,
  earlier: earlier.length,
  text: `\n${brief(
    "goals",
    {
      goals: goals.map((g, i) => `${i + 1}. ${g}`).join("\n"),
      goal_line: GOAL_LINE,
      ...(earlier.length
        ? { earlier: earlier.map((g) => `- ${g.goal}\n  ${g.state}: ${g.evidence}`).join("\n") }
        : {}),
    },
    earlier.length ? ["earlier"] : [],
  )}\n`,
});

/**
 * The commandments block of a plan or code brief: the merged principles doc (the role doc,
 * additions included), or the note naming what was missing (commands/review-facts.ts passes it).
 */
const commandmentsBlock = (principles: string | undefined) => {
  const given = Boolean(principles?.trim());
  return {
    part: "commandments",
    given,
    text: `\n${brief("commandments", given ? { principles: principles!.trim() } : {}, given ? ["given"] : [])}\n`,
  };
};

/** A plan brief's slice rules (closed-list item 6): Sonnet's four tests and the no-go areas, the project's additions included. */
const planSliceRules = (rules: Rules) => ({
  part: "slice-rules",
  text: `\n${brief("plan-slice-rules", {
    sonnet_tests: sliceRule(rules.sliceRules, "Sonnet's four tests"),
    no_go_areas: sliceRule(rules.sliceRules, "No-go areas"),
  })}\n`,
});

/**
 * A code brief's slice rules (closed-list item 8): the code checks, and the running topics'
 * hot files (`backlog prd list --json`'s rows, the reviewed topic left out), or why they couldn't be read.
 * @returns its `hot`: "listed", "none" (no running topic), "unread" or "not passed"; its `topics`, those listed
 */
const codeSliceRules = (
  rules: Rules,
  hot: { ok: true; running: { topic: string; hot: string[] }[] } | { ok: false; error: string } | undefined,
): BriefPart => {
  const state = !hot ? "not passed" : !hot.ok ? "unread" : hot.running.length ? "listed" : "none";
  const rows = hot?.ok
    ? hot.running
        .map((r) =>
          brief("hot-row", {
            topic: r.topic,
            hot: liveHot(r.hot)
              .map((h) => `\`${h}\``)
              .join(", "),
          }),
        )
        .join("\n")
    : "";
  return {
    part: "code-checks",
    hot: state,
    topics: hot?.ok ? hot.running.map((r) => r.topic) : [],
    text: `\n${brief(
      "code-checks",
      {
        code_checks: sliceRule(rules.sliceRules, "Code checks"),
        error: hot?.ok === false ? hot.error : "",
        hot_rows: rows,
      },
      [`hot-${state.replace(" ", "-")}`],
    )}\n`,
  };
};

/** The fix topics' rules, under the config's plans folder. */
const FIXES_RULES = "plans/fixes-rules.md";

export { isFixTopic };

/** The topic an ask's evidence names on a `Topic: <t>` line, else null. */
export const evidenceTopic = (evidence: string) => /^\W*topic\W*:\W*([\w.-]+)/im.exec(evidence)?.[1] ?? null;

/** One part of a brief: its name, its text, and what it chose (a part's own fields). */
export type BriefPart = { part: string; text: string } & Record<string, any>;

/** The parts in order, joined: the brief. */
export const joinParts = (parts: BriefPart[]) => parts.map((p) => p.text).join("");

/**
 * The brief for a fresh skeptic (briefParts, joined). Pure. An ask brief embeds the fix topics' rules only for
 * a fix topic (its `plan.topic`, from --topic, else its evidence's `Topic:` line).
 * Its input:
 *   plan: a plan brief's topic and PRD (text null), for its card block, and `parts` for a builder
 *     topic's, whose plan has parts and no slices
 *     a code brief's topic, plan text (for its slice sections) and PRD (for its card block)
 *   earlier: a plan pass 2: pass 1's redesign and its answer
 *     (a code review's round 2 or 3: the last round's blockers)
 *   code.hot: the running topics' hot files (card-facts.ts's runningTopics), for item 8
 *   code: a code brief's tip, round, the diff's --stat from the trunk (from `from`, the last go's
 *     tip, when set: codeBriefBase; for a plan in parts the last review's, `fromBlockers` when that
 *     found blockers: codeReviewedBelow) and the slices
 *     merged in trunk..tip (`merged`: those the brief inlines, RISA-2808; null: git couldn't say)
 *   code.items: for a plan in parts with no PRD, the backlog items the brought parts name, and for a
 *     hotfix its own, each with its text or why it can't be read; they stand where the card would
 *   code.hotfix: a hotfix's review: no plan, so no slices or parts
 *   code.goals: for a plan in parts with a card, the card's goals, and `earlierGoals` the answers of the
 *     review the diff starts past, blockers or a go
 *   orders: a plan or code brief's: the other projects' orders (commands/order-facts.ts); the project's own
 *     are its rules' preferences
 *   principles: the merged commandments (a plan or code brief's), or a note naming what was missing
 */
export function skepticBrief(kind: Kind, input: BriefInput) {
  return joinParts(briefParts(kind, input));
}

/**
 * The brief's parts, in order (skepticBrief's input): each named, with what it chose, so a
 * caller or a test reads the brief's shape, never its wording. The parts: "intro", "job" (its
 * `kind`), "what-to-ask", a plan's "orders" (`projects`, `unread`), "slice-rules" and "commandments" (`given`: principles were
 * passed), else "fix-rules" (`fixes`: the fix topics' rules embedded, or only the line saying
 * they don't bind), "evidence" (`hints` kept, `dropped`), a topic's "card" (`card`),
 * "last-round", "answer" (`everyFault`); a code brief's are codeBriefParts'.
 */
export function briefParts(
  kind: Kind,
  { evidence, rules, plan, earlier, refused, code, principles, orders }: BriefInput,
): BriefPart[] {
  if ((kind as string) === "design") throw new SkepticError(DESIGN_RETIRED(), "retired");
  if (!JOB[kind])
    throw new SkepticError(
      `the skeptic's brief is ask, land, plan or stall (or code, or hard, Fable's), not ${kind}`,
      "kind",
    );
  if (!evidence?.trim()) throw new SkepticError("the evidence file is empty", "evidence");
  if (kind === "code")
    return codeBriefParts({
      evidence,
      rules,
      plan,
      earlier,
      refused,
      code: code as CodeInput,
      principles,
      orders,
    });
  if (kind === "plan" && plan && !plan.topic)
    throw new SkepticError("a plan brief's topic: --topic <t>", "plan-topic");
  if (kind !== "plan" && kind !== "ask" && plan)
    throw new SkepticError("only a plan brief names a topic (or a code brief, or an ask)", "stray-plan");
  const review = kind === "plan";
  if (earlier?.trim() && !review)
    throw new SkepticError("only a plan brief has an earlier round", "stray-earlier");
  // An ask carries the fix topics' rules only for a fix topic's question (RISA-1783).
  const fixes = kind !== "ask" || isFixTopic(plan?.topic ?? evidenceTopic(evidence));
  const shown = review ? capHints(evidence) : { text: evidence.trim(), hints: 0, dropped: 0 };
  return [
    { part: "intro", text: `${brief("intro")}\n\n` },
    { part: "job", kind, text: `${brief("job", { job: JOB[kind](rules, { plan }) })}\n\n` },
    { part: "what-to-ask", text: `${brief("what-to-ask", { what_to_ask: rules.whatToAsk })}\n` },
    ...(review ? [ordersBlock(rules, orders, true)] : []),
    ...(review
      ? [...(plan?.parts ? [] : [planSliceRules(rules)]), commandmentsBlock(principles)]
      : [
          {
            part: "fix-rules",
            fixes,
            text: `\n${brief(
              "fix-rules",
              fixes ? { fixes_rules: rules.fixesRules } : { fixes_file: FIXES_RULES },
              fixes ? ["fixes"] : [],
            )}\n`,
          },
        ]),
    {
      part: "evidence",
      hints: shown.hints,
      dropped: shown.dropped,
      text: `\n${brief("evidence", { evidence: shown.text })}\n`,
    },
    ...(kind === "plan" && plan ? [cardBlock(plan.topic, plan.prd, "plan", plan.parts)] : []),
    ...(earlier?.trim()
      ? [{ part: "last-round", text: `\n${brief("last-round", { earlier: earlier.trim() })}\n` }]
      : []),
    {
      part: "answer",
      everyFault: review,
      text: `\n${brief("answer", { answer: ANSWER[kind] }, review ? ["every-fault"] : [])}\n`,
    },
  ];
}

/**
 * The slices a code brief lists, each with its model: the rerun's first (RERUN, a slice's rerun
 * model or null: build/redo-log.ts), else the plan's (sliceFields; opus when unmarked): those
 * the tip merged (MERGED, their numbers), else all of them, and why (`all`: "unnamed", no merge names a
 * slice of the plan; "unread", MERGED is null: git couldn't read the merges, RISA-2815), RISA-2808.
 * No MERGED given (undefined) lists all quietly. Pure.
 * @param text the plan
 */
export function codeSlices(
  text: string | null | undefined,
  merged: ReadonlySet<number> | null | undefined,
  rerun: (n: number) => string | null = () => null,
): {
  shown: { n: number; heading: string; body: string; model: string; rerun: boolean }[];
  all: "unread" | "unnamed" | null;
} {
  const sections = sliceSections(text ?? "");
  const picked = sections.filter((sl) => merged?.has(sl.n));
  const shown = (picked.length ? picked : sections).map((sl) => {
    const again = rerun(sl.n);
    return { ...sl, model: again ?? sliceFields(text ?? "", sl.n).model, rerun: again != null };
  });
  const quiet = !sections.length || picked.length > 0 || merged === undefined;
  return { shown, all: quiet ? null : merged === null ? "unread" : "unnamed" };
}

/**
 * The parts of a plan in parts (a builder topic's, RISA-4686) that a landing brings: those whose
 * row reads `done`, and the numbers of the others, landed or later. With no row reading `done`,
 * every part is brought. Null for a plan of slices. Pure.
 */
export function codeParts(
  text: string | null | undefined,
): { shown: { n: number; heading: string; body: string }[]; others: number[] } | null {
  if (!text || planKind(text) !== "part") return null;
  const all = sliceSections(text);
  const done = new Set(
    sliceRows(text)
      .filter((r) => /^\W*done\b/i.test(r.cells.state ?? ""))
      .map((r) => r.slice),
  );
  const picked = all.filter((p) => done.has(p.n));
  const shown = picked.length ? picked : all;
  return { shown, others: all.filter((p) => !shown.includes(p)).map((p) => p.n) };
}

/**
 * A code review's brief parts (skeptic-placement): "intro", "job" (`kind` code, `round`, `short`, `namedOnly`, `keepsBar`), the "card", the card's "goals" (`goals`, `earlier`: how many),
 * "code-checks" (codeSliceRules), "slices" (`slices`: the numbers inlined; `all`: why every slice is,
 * "unread" or "unnamed", else null; a plan in parts has "parts" in its place: `parts` inlined, `others`
 * named; a hotfix has neither), "diff", "what-to-ask", "orders" (as a plan's), "commandments", "evidence", "last-round", "answer",
 * and past an answer that couldn't be read "refused", which says why.
 */
/** The new cases of slow test files (`cases`), or why they aren't listed (`why`); no part with none. */
function newCasesBlock(listed: CodeInput["newCases"]): BriefPart[] {
  if (!listed) return [];
  if ("why" in listed)
    return [
      {
        part: "new-cases",
        cases: null,
        why: listed.why,
        text: `${brief("new-cases-unread", { why: listed.why })}\n\n`,
      },
    ];
  if (!listed.length) return [];
  const cases = listed.map(({ file, suite, title, row, maybe }) => {
    const named = [suite, title].filter(Boolean).join(" > ");
    const what = [named && `"${named}"`, row && `the row \`${row.replaceAll("`", "'")}\``].filter(Boolean);
    return `- ${maybe ? "maybe " : ""}\`${file}\`: ${what.join(", ")}`;
  });
  return [
    {
      part: "new-cases",
      cases: listed,
      why: null,
      text: `${brief("new-cases", { cases: cases.join("\n") })}\n\n`,
    },
  ];
}

function codeBriefParts({
  evidence,
  rules,
  plan,
  earlier,
  refused,
  code,
  principles,
  orders,
}: BriefInput & { code: CodeInput }): BriefPart[] {
  if (!plan?.topic) throw new SkepticError("a code brief names its topic: --topic <t>", "plan-topic");
  if (!FULL_SHA.test(code?.tip ?? ""))
    throw new SkepticError("a code brief needs the full tip: --tip <sha>", "tip");
  if (!CODE_ROUNDS.includes(code.round)) throw roundError(code.round);
  // Each slice whole (fields, stories, what to build, acceptance criteria), RISA-2749;
  // only the slices the tip merged, else all of them, said so (RISA-2808). No list given
  // (undefined) inlines all quietly; null means git couldn't read the merges (RISA-2815).
  // A plan in parts (codeParts) has no models, merges or reruns: its builder fixes every blocker.
  const parts = codeParts(plan.text);
  const { shown, all } = parts ? { shown: [], all: null } : codeSlices(plan.text, code.merged, code.rerun);
  const allNote = all
    ? `${brief("all-slices", { topic: plan.topic }, all === "unread" ? ["unread"] : [])}\n\n`
    : "";
  // Each slice headed with its model, so a blocker can be traced to it (RISA-2117).
  const slices = shown
    .map((sl) =>
      brief(
        "slice",
        { heading: sl.heading, model: sl.model, body: sl.body },
        sl.rerun ? ["rerun"] : [],
      ).trim(),
    )
    .join("\n\n");
  const planBlock = (): BriefPart =>
    parts
      ? {
          part: "parts",
          parts: parts.shown.map((p) => p.n),
          others: parts.others,
          text: `\n${brief(
            "parts",
            {
              parts: parts.shown.map((p) => `${p.heading}\n${p.body}`.trim()).join("\n\n"),
              others: parts.others.join(", "),
            },
            parts.others.length ? ["others"] : [],
          )}\n\n`,
        }
      : {
          part: "slices",
          slices: shown.map((sl) => sl.n),
          all,
          text: `\n${brief("slices", { all_note: allNote, slices, topic: plan.topic }, slices ? ["listed"] : [])}\n\n`,
        };
  const hinted = capHints(evidence);
  const stat = code.diffStat?.trim() ?? "";
  return [
    { part: "intro", text: `${brief("intro", {}, ["code"])}\n\n` },
    {
      part: "job",
      kind: "code",
      round: code.round,
      short: code.short === true,
      namedOnly: code.namedOnly === true,
      keepsBar: code.keepsBar === true,
      text: `${brief("job", { job: JOB.code(rules, { plan, code }) })}\n`,
    },
    cardBlock(plan.topic, plan.prd, "code", parts !== null, code.items, code.hotfix, code.itemless),
    ...(code.goals?.length ? [goalsBlock(code.goals, code.earlierGoals ?? [])] : []),
    codeSliceRules(rules, code.hot),
    code.hotfix ? { part: "no-plan", text: "\n" } : planBlock(),
    {
      part: "diff",
      from: code.from ?? null,
      text: `${brief("diff", { from: code.from ?? "", tip: code.tip, diff_stat: stat }, [
        ...(code.from ? ["from"] : []),
        ...(code.fromBlockers ? ["from-blockers"] : []),
        ...(stat ? ["stat"] : []),
      ])}\n\n`,
    },
    ...newCasesBlock(code.newCases),
    { part: "what-to-ask", text: `${brief("what-to-ask", { what_to_ask: rules.whatToAsk }, ["code"])}\n` },
    ordersBlock(rules, orders),
    commandmentsBlock(principles),
    {
      part: "evidence",
      hints: hinted.hints,
      dropped: hinted.dropped,
      text: `\n${brief("evidence", { evidence: hinted.text })}\n`,
    },
    ...(earlier?.trim()
      ? [
          {
            part: "last-round",
            text: `\n${brief("last-round", { earlier: earlier.trim(), last_round: code.round - 1 }, [
              "code",
              ...(code.namedOnly ? ["named-only"] : []),
            ])}\n`,
          },
        ]
      : []),
    {
      part: "answer",
      everyFault: false,
      text: `\n${brief(
        "answer",
        {
          answer: ANSWER.code,
          finding_line: FINDING_LINE,
          goal_line: GOAL_LINE,
          area_line: AREA_LINE,
          tip: code.tip,
          round: code.round,
        },
        [
          "code",
          ...(shown.length ? ["slice-named"] : []),
          ...(code.goals?.length ? ["goals"] : []),
          ...(code.short ? ["short"] : []),
        ],
      )}\n`,
    },
    ...(refused?.trim()
      ? [
          {
            part: "refused",
            text: `\n${brief("refused", { refused: refused.trim().replaceAll("\n", "\n> ") })}\n`,
          },
        ]
      : []),
  ];
}
