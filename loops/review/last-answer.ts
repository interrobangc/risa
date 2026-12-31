// A code reviewer's answer given more than once (RISA-4789): a reviewer that answers while a run of
// its own is still going answers again when that ends, and `claude -p` prints both, one after the
// other. The last is its answer. Or it opens with words of its own (RISA-5520). What is cut off may
// hold nothing the rest doesn't say: a refused answer costs a rerun, a false go lands a bug (RISA-5561).
import { isGoalLine, unmetGoals } from "./card-goals.ts";
import { isAreaLine } from "./code-area.ts";
import { findingLine, parseFindings } from "./findings.ts";
import { answerRefused } from "./verdict-values.ts";

/** The verdict LINE is, the marks a model puts round a word left out, or null: one indented or opening a fence is quoted. */
export function verdictOf(line: string): "go" | "blockers" | null {
  if (/^\s|`{3}/.test(line)) return null;
  const word = line.replace(/[\s*`]/g, "");
  return word === "go" || word === "blockers" ? word : null;
}

/**
 * A go's why, by what it may be, not by what it mayn't: words from the line's start, at most a bold, code, quote or
 * bracket mark before them. So a fence, a tag, a list item, a heading or a quoted line is none, whatever it holds;
 * nor is a line with a fence in it or a colon at its end, which leads in what is quoted below.
 */
const GO_WHY = /^(?!.*(?:`{3}|~{3}))(?!.*:[\s*_`]*$)(?!\d+[.)]\s)(?:\*\*|__|[`"'“‘([])?[\p{L}\d]/u;

/** Whether LINE, the one after a VERDICT, can be its why: words, no goal line, no finding; a go's in the form of one. */
export const isWhy = (verdict: string, line: string): boolean =>
  (verdict === "go" ? GO_WHY : /[\p{L}\d]/u).test(line) &&
  !isGoalLine(line) &&
  !isAreaLine(line) &&
  !parseFindings(`${verdict}\n\n${line}`).length;

/** The findings of LINES, with a verdict on top or without. Throws on one that doesn't read. */
function findingsOf(lines: string[]) {
  const opening = lines.find((l) => l.trim()) ?? "";
  // parseFindings passes over the first line, a verdict's place, and reads the next as the why's: with none there, both are put.
  return parseFindings((verdictOf(opening) ? lines : ["go", "its why", ...lines]).join("\n"));
}

/** One thing said against the work: its line, the same with no line number, its slice in it, and its level and file, or its goal. */
type Said = { line: string; words: string; key: string };

/**
 * What LINES say against the work: each finding, and each goal not met. Throws on a finding that doesn't read.
 */
function against(lines: string[]): Said[] {
  return [
    ...findingsOf(lines).map((f) => {
      const where = f.where.replace(/:\d+(?:-\d+)?$/, "");
      return { line: findingLine(f), words: findingLine({ ...f, where }), key: `${f.level} ${where}` };
    }),
    ...lines.flatMap((l) => unmetGoals([l]).map((key) => ({ line: l.trim(), words: l.trim(), key }))),
  ];
}

/**
 * What PART says against the work that KEPT doesn't, its lines, or undefined; two in one file are two. An answer
 * given again corrects its line numbers and may put a finding in other words, so the same line is matched first,
 * then the same words, then the same level and file: where that leaves one too many, any may be the one, and each is named.
 */
function unsaid(part: string[], kept: Said[]): string | undefined {
  const matched = (rest: { left: Said[]; free: Said[] }, by: "line" | "words") => {
    const free = [...rest.free];
    const left = rest.left.filter((said) => {
      const at = free.findIndex((k) => k[by] === said[by]);
      if (at >= 0) free.splice(at, 1);
      return at < 0;
    });
    return { left, free };
  };
  const { left, free } = matched(matched({ left: against(part), free: kept }, "line"), "words");
  const count = (all: Said[], key: string) => all.filter((said) => said.key === key).length;
  const lost = left.filter(({ key }) => count(left, key) > count(free, key));
  if (!lost.length) return undefined;
  const unsure = lost.some(({ key }) => count(free, key) > 0);
  return `${lost.map(({ line }) => line).join("; ")}${unsure ? " (it may have some of these in other words, not all)" : ""}`;
}

/**
 * Those of LINES, a go's, that aren't its form: a go, the one why under it, a finding, a goal or an area line. It may
 * take the go back in any words, so none is read past.
 */
function besideForm(lines: string[]): string[] {
  let whyNext = false;
  return lines.filter((line) => {
    if (!line.trim()) return false;
    const [isGo, why] = [verdictOf(line) === "go", whyNext && isWhy("go", line)];
    whyNext = isGo;
    return !isGo && !why && !isGoalLine(line) && !isAreaLine(line) && !parseFindings(`go\n\n${line}`).length;
  });
}

/**
 * The last whole answer in TEXT; TEXT itself where it opens with its only one, or holds none. An
 * answer opens at a verdict line with a why under it. A go under words of the reviewer's own, which may
 * take it back, leaves TEXT as it is, for its reader to refuse; any other line beside a go's form throws. Two that give different verdicts throw a
 * SkepticError, and so does a finding or a goal not met that only a part cut off holds, or any finding
 * above the first whole answer: none is guessed to be meant.
 */
export function lastAnswer(text: string): string {
  const lines = text.split("\n");
  // First, so that every finding that doesn't read is named, whichever answer it is in (a verdict line opens as one does).
  findingsOf(lines.filter((l) => !verdictOf(l)));
  const filled = lines.flatMap((l, i) => (l.trim() ? [i] : []));
  const first = verdictOf(lines[filled[0] ?? 0] ?? "");
  const opens = filled.filter((at, i) => {
    const verdict = verdictOf(lines[at]!);
    const next = filled[i + 1];
    return verdict !== null && next !== undefined && !verdictOf(lines[next]!) && isWhy(verdict, lines[next]!);
  });
  if (first === "go" && opens.every((at) => verdictOf(lines[at]!) === "go")) {
    const beside = besideForm(lines);
    if (beside.length)
      throw answerRefused(
        `a go holds nothing beside its form, and this does: ${beside.map((l) => l.trim()).join("; ")}`,
      );
  }
  const last = opens.at(-1);
  if (last === undefined || last === filled[0]) return text;
  if (!first && filled.some((at) => verdictOf(lines[at]!) === "go")) return text;
  const verdicts = [...new Set([...(first ? [first] : []), ...opens.map((at) => verdictOf(lines[at]!))])];
  if (verdicts.length > 1)
    throw answerRefused(`it answers ${opens.length} times with different verdicts (${verdicts.join(", ")})`);
  const kept = lines.slice(last);
  const said = against(kept);
  const starts = [...new Set([0, ...opens])];
  for (const [i, at] of starts.slice(0, -1).entries()) {
    const part = lines.slice(at, starts[i + 1]);
    // Only a whole answer is given again, its line numbers corrected: a finding above one is matched to none (RISA-5567).
    const stray = opens.includes(at) ? [] : findingsOf(part);
    if (stray.length)
      throw answerRefused(`a finding stands above its answer: ${stray.map(findingLine).join("; ")}`);
    const lost = unsaid(part, said);
    if (lost) throw answerRefused(`its last answer leaves out what stands above it: ${lost}`);
  }
  return kept.join("\n");
}
