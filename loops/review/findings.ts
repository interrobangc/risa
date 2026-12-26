// A code review's findings, read from its answer, checked against its verdict, counted and printed.
//
// A go or blockers code record keeps every finding the answer listed (parseFindings: level,
// place, what, and the slice a finding names: `slice <n>:`, required on a blocker when the brief
// listed slices), so each follow-up is countable, never just the first (RISA-2748, RISA-2117).
import { toolCmd } from "../config/config.ts";
import { stepsUpTo } from "../roles/door.ts";
import { type Finding, SkepticError, answerRefused } from "./verdict-values.ts";

/** A code finding's levels, as the brief names them. */
export const FINDING_LEVELS = ["blocker", "follow-up", "test-pruning"];

/** A finding line's shape, as the brief asks for it. */
export const FINDING_LINE = `${FINDING_LEVELS.join("|")} <file:line> [slice <n>:] <what>`;

/**
 * A finding's place, a regex source: a path, so it holds a `/` or a file extension, with an
 * optional `:line` or range and optional backticks (`only:` is no place).
 */
const PLACE = "`?(?:[^\\s`:]*/[^\\s`:]*|[^\\s`:/]*\\.[a-z]\\w*)`?(?::\\d+(?:-\\d+)?)?`?:?";

/**
 * Every finding line of a code skeptic's answer (FINDING_LINE, its place a path, PLACE; a list
 * marker, a number or bold allowed), in order, after its verdict line. Every later line opening
 * with a level word (FINDING_LEVELS by stem, any ending allowed, a hyphen read as a space or hyphen) is a
 * finding line and reads whole or stops, the second non-blank one too: it is the why only when
 * it doesn't open with one, so an answer with no why loses none (RISA-2755). An optional
 * `slice <n>:` after the place is the finding's slice; an old answer with none still parses
 * (RISA-2117). Pure.
 */
export function parseFindings(answer: string): Finding[] {
  const line = new RegExp(
    `^\\s*(?:(?:[-*]|\\d+[.)])\\s+)?\\**(${FINDING_LEVELS.join("|")})[*:]*\\s+(${PLACE})\\s+(?:slice\\s+(\\d+):\\s*)?(.*\\S)\\s*$`,
    "i",
  );
  // A level word spelled near enough (blockers, follow up, test-prune, test pruned: its stem, the
  // word less an -ing, -er or -e, then any ending) is a finding line too,
  // so a misspelt one fails below instead of dropping out.
  const words = FINDING_LEVELS.map(
    (level) => `${level.replace(/(?:ing|er|e)$/, "").replaceAll("-", "[- ]?")}\\w*`,
  ).join("|");
  const named = new RegExp(`^\\W*(?:\\d+[.)])?\\W*(?:${words})\\b`, "i");
  const rest = answer
    .split("\n")
    .filter((l: string) => l.trim())
    .slice(1);
  const lines = rest.filter((l) => named.test(l));
  const findings: Finding[] = lines.flatMap((l: string): Finding[] => {
    const m = line.exec(l);
    if (!m) return [];
    const where = m[2].replaceAll("`", "").replace(/:$/, "");
    const level = m[1].toLowerCase();
    return [m[3] ? { level, where, slice: Number(m[3]), what: m[4] } : { level, where, what: m[4] }];
  });
  if (findings.length < lines.length) {
    const bad = lines.filter((l) => !line.test(l));
    const asWhy = bad[0] === rest[0] ? " (a why line never opens with a level word)" : "";
    throw answerRefused(
      `${lines.length - findings.length} finding line(s) don't read as \`${FINDING_LINE}\`${asWhy}: ${bad.map((l) => l.trim()).join("; ")}`,
    );
  }
  return findings;
}

/**
 * Findings ride only on a code go or blockers, and agree with it: blockers lists one, a go none.
 * When the brief listed slices (SLICES, their numbers), each blocker names one of them
 * (RISA-2117); any other finding keeps whatever slice it names (RISA-2878).
 */
export function checkFindings(
  kind: string,
  verdict: string,
  findings: Finding[],
  slices: number[] | null,
): void {
  if (kind !== "code" || verdict === "override")
    throw new SkepticError("only a code go or blockers records its findings", "stray-findings");
  if (!Array.isArray(findings) || findings.some((f) => !FINDING_LEVELS.includes(f?.level)))
    throw answerRefused(`each finding is ${FINDING_LEVELS.join(", ")}`);
  const blockers = findings.filter((f) => f.level === "blocker");
  if (verdict === "blockers" && !blockers.length)
    throw answerRefused("a blockers verdict lists at least one blocker line in its findings");
  if (verdict === "go" && blockers.length)
    throw answerRefused(
      `a go lists no blocker: record blockers, as its findings list ${blockers.length}: ${blockers.map(findingLine).join("; ")}`,
    );
  if (!slices?.length) return;
  const bare = blockers.filter((f) => f.slice == null);
  if (bare.length)
    throw answerRefused(
      `the brief listed slices, so each blocker names its slice (\`blocker <file:line> slice <n>: <what>\`), and these don't: ${bare.map(findingLine).join("; ")}`,
    );
  const stray = blockers.filter((f) => !slices.includes(f.slice as number));
  if (stray.length)
    throw answerRefused(
      `a blocker names slice ${stray[0]!.slice}, and the brief listed slices ${slices.join(", ")}: ${stray.map(findingLine).join("; ")}`,
    );
}

/** A finding F as the answer's form has it (FINDING_LINE). */
export const findingLine = (f: Finding): string =>
  `${f.level} ${f.where} ${f.slice == null ? "" : `slice ${f.slice}: `}${f.what}`;

/** A code record's findings counted, e.g. "2 blockers, 1 follow-up", or "" with none recorded. */
export function findingCounts(findings: Finding[] | null | undefined): string {
  if (!findings) return "";
  if (!findings.length) return "no findings";
  return FINDING_LEVELS.flatMap((level) => {
    const n = findings.filter((f) => f.level === level).length;
    return n ? [`${n} ${level}${n === 1 ? "" : "s"}`] : [];
  }).join(", ");
}

/**
 * What a code blockers record prints after its id: each blocker's slice and model, then the
 * rerun line for each slice a blocker names whose model steps up (RISA-2117), which the orchestrator
 * runs as printed; a slice already rerun, or of no known model, gets none.
 * SHOWN: codeSlices's, or null for a plan in parts, whose blockers name no slice and rerun none. Pure.
 */
export function blockerLines(
  findings: Finding[],
  shown: { n: number; model: string; rerun?: boolean }[] | null,
  topic: string,
): string[] {
  if (!shown) return findings.filter((f) => f.level === "blocker").map((f) => `blocker ${f.where}`);
  const modelOf = new Map(shown.map((sl) => [sl.n, sl.model]));
  const label = new Map(shown.map((sl) => [sl.n, sl.rerun ? `${sl.model}, already rerun` : sl.model]));
  const blockers = findings.filter((f) => f.level === "blocker");
  const lines = blockers.map((f) =>
    f.slice == null
      ? `blocker ${f.where}: no slice named`
      : `blocker ${f.where}: slice ${f.slice}, ${label.get(f.slice) ?? "model unknown"}`,
  );
  const again = [...new Set(blockers.map((f) => f.slice))].filter((n): n is number => {
    const model = n == null ? undefined : modelOf.get(n);
    // stepsUpTo names a model for one it doesn't know, so an unknown slice never asks it.
    return model !== undefined && stepsUpTo("slice", model) !== null;
  });
  for (const n of again) lines.push(`${toolCmd.prd} slice ${topic} ${n} --redo code-blocker`);
  return lines;
}
