// A reviewer's verdict recorded as it was given: whether it may be, its findings and goals read from the
// whole answer, the record, and what a blockers record says next.
import { parseGoals } from "./card-goals.ts";
import { roundsOf } from "./code-area.ts";
import { blockerLines, parseFindings } from "./findings.ts";
import { lastAnswer } from "./last-answer.ts";
import type { SkepticDir } from "./record-store.ts";
import { checkSpeaker, type Speaker } from "./past-rounds.ts";
import { recordVerdict } from "./records.ts";
import { codeRoundRefusal } from "./rounds.ts";
import type { codeSlices } from "./skeptic-briefs.ts";
import { programOf } from "./skeptic-model.ts";
import { DESIGN_RETIRED, type Finding, SkepticError, type SkepticRecord } from "./verdict-values.ts";

/** The slices a code brief listed (codeSlices); none for a plan in parts, whose one builder fixes every blocker. */
export type ListedSlices = { shown: ReturnType<typeof codeSlices>["shown"]; parts: boolean };

/** A verdict as it was given: each value as its flag had it, null for one left out. */
export type GivenVerdict = {
  kind: string;
  verdict: string;
  why: string;
  topic: string | null;
  session: string | null;
  option: string | null;
  tip: string | null;
  action: string | null;
  question: string | null;
  offers: string[];
  askerClass: "defaults" | "waits" | null;
  slice: string | null;
  trigger: string | null;
  round: string | null;
  pass: string | null;
  /** the model its run named */
  model: string | null;
  /** who gave a past-rounds verdict */
  reader: string | null;
  /** the reviewer's whole answer, a code verdict's */
  answer: (() => string) | null;
};

/** What recording one asks for, each only when it comes to it. */
export type RecordFacts = {
  /** the records' folder */
  records: () => SkepticDir;
  /** the checkout TIP is read in */
  repo: () => string;
  /** the slices the code brief of TOPIC at TIP listed, each with its model: a blocker names one (RISA-2117) */
  listed: (topic: string, tip: string) => ListedSlices;
  /** the goals that brief listed */
  goals: (topic: string, tip: string) => string[];
  /** whether the project's code reviews are short (`landing.shortReviews`) */
  short: () => boolean;
  /** what is known of this session */
  speaker: () => Speaker;
};

/** Record GIVEN, or throw why it can't be; LINES: a blockers record's, what to do on each. */
export function recordAnswer(
  given: GivenVerdict,
  facts: RecordFacts,
): { record: SkepticRecord; lines: string[] } {
  const { kind, verdict, topic, tip, round, pass, answer: read } = given;
  const refuse = (why: string): never => {
    throw new SkepticError(why);
  };
  const code = kind === "code";
  // Refused here, before anything is stored: a name no program runs is a slip.
  if (given.model != null) programOf(given.model, "--model");
  if (kind === "design") refuse(`${DESIGN_RETIRED()}; nothing recorded`);
  if (round != null && !code) refuse("--round is a code verdict's");
  if (pass != null && kind !== "plan") refuse("--pass is a plan verdict's");
  if (pass != null && pass !== "1" && pass !== "2")
    refuse("a plan verdict's --pass is 1 or 2: there is no third pass");
  if (code && topic && round != null && /^[0-9a-f]{40}$/.test(tip ?? "")) {
    const refused = codeRoundRefusal(facts.records(), topic, tip!, facts.repo(), round);
    if (refused) refuse(`${refused.message}; nothing recorded`);
  }
  checkSpeaker(given.reader, facts.speaker);
  if (read && !code) refuse("--findings is a code verdict's");
  if (code && (verdict === "go" || verdict === "blockers") && !read)
    refuse(
      "a code go or blockers records the skeptic's whole answer: --findings <its file>; nothing recorded",
    );
  // Of an answer given twice, the last (RISA-4789).
  const whole = read && read();
  const answer = whole && lastAnswer(whole);
  const findings = answer === null ? null : parseFindings(answer);
  const { shown: listed, parts } =
    findings && topic && tip ? facts.listed(topic, tip) : { shown: [], parts: false };
  const goals = answer !== null && topic && tip ? parseGoals(answer, facts.goals(topic, tip), verdict) : [];
  const record = recordVerdict(facts.records(), {
    kind,
    verdict,
    why: given.why,
    topic: topic ?? refuse("skeptic record needs --topic <topic> outside a worktree"),
    session: given.session,
    option: given.option,
    tip,
    action: given.action,
    question: given.question,
    offers: given.offers,
    askerClass: given.askerClass,
    slice: given.slice,
    trigger: given.trigger,
    round: code && round != null ? Number(round) : null,
    rounds: whole !== null && facts.short() ? roundsOf(whole) : null,
    pass: pass != null ? Number(pass) : null,
    findings,
    goals,
    slices: listed.length ? listed.map((sl) => sl.n) : null,
    model: given.model,
    reader: given.reader,
    repo: code && verdict === "override" ? facts.repo() : null,
  });
  const lines =
    record.kind === "code" && record.verdict === "blockers"
      ? blockerLines(record.findings as Finding[], parts ? null : listed, record.topic)
      : [];
  return { record, lines };
}
