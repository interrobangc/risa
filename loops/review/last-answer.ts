// A code reviewer's answer given more than once (RISA-4789): a reviewer that answers while a run of
// its own is still going answers again when that ends, and `claude -p` prints both, one after the
// other. The last is its answer.
import { isGoalLine } from "./card-goals.ts";
import { parseFindings } from "./findings.ts";
import { SkepticError } from "./verdict-values.ts";

/** The verdict LINE is, the marks a model puts round a word left out, or null. */
export function verdictOf(line: string): "go" | "blockers" | null {
  const word = line.replace(/[\s*`]/g, "");
  return word === "go" || word === "blockers" ? word : null;
}

/** Whether LINE, the one after a VERDICT, can be its why: no goal line, no finding. */
export const isWhy = (verdict: string, line: string): boolean =>
  !!line.trim() && !isGoalLine(line) && !parseFindings(`${verdict}\n\n${line}`).length;

/**
 * The last whole answer in TEXT, which opens with one; TEXT itself where it holds one or none. An
 * answer opens at a verdict line with a why under it. Two that give different verdicts throw a
 * SkepticError: neither is guessed to be meant.
 */
export function lastAnswer(text: string): string {
  const lines = text.split("\n");
  const filled = lines.flatMap((l, i) => (l.trim() ? [i] : []));
  const first = verdictOf(lines[filled[0] ?? 0] ?? "");
  if (!first) return text;
  const opens = filled.filter((at, i) => {
    const verdict = verdictOf(lines[at]!);
    const next = filled[i + 1];
    return verdict !== null && next !== undefined && !verdictOf(lines[next]!) && isWhy(verdict, lines[next]!);
  });
  const last = opens.at(-1);
  if (last === undefined || last === filled[0]) return text;
  const verdicts = [...new Set([first, ...opens.map((at) => verdictOf(lines[at]!))])];
  if (verdicts.length > 1)
    throw new SkepticError(
      `it answers ${opens.length} times with different verdicts (${verdicts.join(", ")})`,
      "verdict-line",
    );
  return lines.slice(last).join("\n");
}
