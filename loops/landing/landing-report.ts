// The one report of a `risa check-and-land` attempt (landing-call-0): a line per check, everything
// to fix in one list, what doesn't block, and the times of every attempt since the topic's last
// landing. Pure: check-and-land.ts prints it and writes the run log's `land-check` events it reads.
import type { CheckAnswer, CheckFinding } from "./check-answer.ts";
import type { LateFiled } from "./codex-late.ts";
import { type OpenFinding, becomesItem } from "./file-findings.ts";

/** A check as it ended: its answer, or `out`, still running at the time limit. */
export type CheckRun = Omit<CheckAnswer, "result"> & {
  check: string;
  result: CheckAnswer["result"] | "out";
  /** ISO time */
  start: string;
  seconds: number;
};

const GOAL_SAID = {
  met: "met",
  "not-met": "NOT MET",
  after: "seen after the landing",
  unanswered: "NOT ANSWERED by this review",
} as const;

/** The card's goals as the code review answered them, for the report and the landing report; none without a card. */
export function goalLines(checks: Pick<CheckRun, "goals">[]): string[] {
  const goals = checks.flatMap((c) => c.goals ?? []);
  if (!goals.length) return [];
  return [
    "The card's goals, as the code review answered them:",
    ...goals.map(
      (g) =>
        `  ${g.n}. ${g.goal}: ${GOAL_SAID[g.state]}${g.state === "unanswered" ? "" : `: ${cut(g.evidence)}`}`,
    ),
  ];
}

/** A check's time in an attempt, as the run log's `land-check` event has it. */
export type CheckTime = Pick<CheckRun, "check" | "result" | "unreviewed" | "round" | "start" | "seconds"> & {
  /** AHEAD: a code review run ahead of the landing's calls, which is none of them */
  attempt: number;
};

/** The attempt number of a code review run ahead (`--review-only`). */
export const AHEAD = 0;

/** Two checks' findings this many lines apart or fewer, in one file, are one. */
const NEAR_LINES = 5;
/** A finding's text in the report: its first lines, each cut; the log has it whole. */
const TEXT_LINES = 4;
const TEXT_WIDTH = 600;

const SAID = { passed: "passed", failed: "FAILED", "not-run": "DIDN'T RUN", out: "STILL OUT" } as const;

/** How C ended, in a word: one that passed with nothing reviewed says that instead. */
const said = (c: Pick<CheckRun, "result" | "unreviewed">): string => c.unreviewed ?? SAID[c.result];

const cut = (text: string): string => {
  const lines = text.trim().split("\n");
  const kept = lines
    .slice(0, TEXT_LINES)
    .map((l) => (l.length > TEXT_WIDTH ? `${l.slice(0, TEXT_WIDTH)}…` : l));
  return [...kept, ...(lines.length > TEXT_LINES ? ["…"] : [])].join("\n     ");
};

/** WHERE's file and line, or null when it names no line. */
function place(where: string): { file: string; line: number } | null {
  const m = /^(.+?):(\d+)(?:[-:,].*)?$/.exec(where.trim());
  return m ? { file: m[1]!, line: Number(m[2]) } : null;
}

type Merged = { where: string; from: { check: string; finding: CheckFinding }[] };

/** The CHECKS' findings, one a place: a later check's finding near an earlier one's joins it, its own words kept. */
export function mergeFindings(checks: Pick<CheckRun, "check" | "findings">[]): Merged[] {
  const out: Merged[] = [];
  for (const { check, findings } of checks)
    for (const finding of findings) {
      const at = place(finding.where);
      const near = out.find((m) => {
        const on = place(m.where);
        return (
          at !== null &&
          on?.file === at.file &&
          Math.abs(on.line - at.line) <= NEAR_LINES &&
          m.from.every((f) => f.check !== check)
        );
      });
      if (near) near.from.push({ check, finding });
      else out.push({ where: finding.where, from: [{ check, finding }] });
    }
  return out;
}

const textOf = (f: CheckFinding): string => `${cut(f.what)}${f.thread ? ` [thread ${f.thread}]` : ""}`;

function findingLines({ where, from }: Merged, i: number): string[] {
  const head = `  ${i + 1}. ${where} (${from.map((f) => f.check).join(", ")})`;
  if (from.length === 1) return [`${head}: ${textOf(from[0]!.finding)}`];
  return [head, ...from.map((f) => `     ${f.check}: ${textOf(f.finding)}`)];
}

const two = (n: number): string => String(n).padStart(2, "0");
const clock = (at: Date): string => [at.getHours(), at.getMinutes(), at.getSeconds()].map(two).join(":");
const took = (s: number): string => (s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${two(s % 60)} s`);

/** A check's start, end and length, with its round. */
const timed = (c: Pick<CheckTime, "round" | "start" | "seconds">): string => {
  const start = new Date(c.start);
  const end = new Date(start.getTime() + c.seconds * 1000);
  return `${c.round ? `round ${c.round}, ` : ""}${clock(start)} to ${clock(end)}, ${took(c.seconds)}`;
};

/** The times of every attempt in TIMES, for the landing report. */
export function timesLines(times: CheckTime[]): string[] {
  const attempts = [...new Set(times.map((t) => t.attempt))].toSorted((a, b) => a - b);
  return attempts.flatMap((n) => [
    n === AHEAD ? "- code reviews ahead of the landing's calls:" : `- attempt ${n}:`,
    ...times.filter((t) => t.attempt === n).map((t) => `  - ${t.check}: ${said(t)}, ${timed(t)}`),
  ]);
}

/** BRANCH's own events in the run log's EVENTS since its last landing. */
function sinceLanding(events: Record<string, any>[], branch: string): Record<string, any>[] {
  const own = events.filter((e) => e?.branch === branch);
  return own.slice(own.findLastIndex((e) => e.kind === "land-end" && e.landed === true) + 1);
}

/** How many landings of BRANCH the run log's EVENTS hold, one that merged and then ended non-zero too. */
export const landingsOf = (events: Record<string, any>[], branch: string): number =>
  events.filter((e) => e?.branch === branch && e.kind === "land-end" && e.landed === true).length;

/** The ids of the findings `--fixed` named on BRANCH since its last landing (`land-fixed` events). */
export const fixedOf = (events: Record<string, any>[], branch: string): string[] =>
  sinceLanding(events, branch).flatMap((e) => (e.kind === "land-fixed" ? (e.ids as string[]) : []));

/** The late Codex findings filed on BRANCH's calls since its last landing (`land-late` events). */
export const lateFiled = (events: Record<string, any>[], branch: string): LateFiled[] =>
  sinceLanding(events, branch).flatMap((e) =>
    e.kind === "land-late" ? [{ item: String(e.item), where: String(e.where), what: String(e.what) }] : [],
  );

/**
 * BRANCH's attempts in the run log's EVENTS since its last landing: their checks' times, and the
 * number of the next one. The code reviews run ahead of them (`land-review` events) are among the times and
 * count as no attempt: the tries a landing took are what projects compare (RISA-6200).
 */
export function attemptsOf(
  events: Record<string, any>[],
  branch: string,
): { times: CheckTime[]; next: number } {
  const times = sinceLanding(events, branch).flatMap((e) =>
    e.kind === "land-check" ? [e] : e.kind === "land-review" ? [{ ...e, attempt: AHEAD }] : [],
  ) as unknown as CheckTime[];
  return { times, next: Math.max(0, ...times.map((t) => t.attempt)) + 1 };
}

/** The report's text. TIMES holds this attempt's checks too. */
export function reportText({
  topic,
  tip,
  attempt,
  checks,
  times,
  toFile = [],
  dir,
}: {
  topic: string;
  tip: string;
  attempt: number;
  checks: CheckRun[];
  times: CheckTime[];
  /** the code reviews' small findings nobody has named as fixed (file-findings.ts) */
  toFile?: OpenFinding[];
  /** the folder holding each check's whole log */
  dir: string;
}): string {
  const bad = checks.filter((c) => c.result !== "passed");
  const unreviewed = checks.filter((c) => c.unreviewed).map((c) => `${c.check}: ${said(c)}`);
  const lines = [
    `${topic} at ${tip.slice(0, 7)}, ${attempt === AHEAD ? "the code review alone" : `attempt ${attempt}`}: ${
      bad.length
        ? `${bad.map((c) => `${c.check} ${SAID[c.result]}`).join("; ")}: nothing landed`
        : `every check passed${unreviewed.length ? `, but ${unreviewed.join(", ")}` : ""}`
    }`,
    ...checks.map((c) => `  ${c.check}: ${said(c)} (${timed(c)}): ${c.note}`),
  ];
  lines.push(...goalLines(checks));
  const merged = mergeFindings(checks);
  if (merged.length)
    lines.push(
      "To fix, all of it, then commit and run the same command again:",
      ...merged.flatMap(findingLines),
    );
  const small = (f: OpenFinding) => `  - ${f.id} ${f.level} ${f.where}: ${cut(f.what)}`;
  const items = toFile.filter(becomesItem);
  if (items.length)
    lines.push(
      "Doesn't block. Each becomes a backlog item once this lands, but for those you fixed: name them on the next call, --fixed <id>[,<id>…]:",
      ...items.map(small),
    );
  const listed = toFile.filter((f) => !becomesItem(f));
  if (listed.length)
    lines.push(
      "Doesn't block, and becomes no backlog item: the review's list of small things:",
      ...listed.map(small),
    );
  const aside = checks.flatMap((c) => c.others.filter((f) => !f.level).map((f) => ({ check: c.check, f })));
  if (aside.length)
    lines.push("Doesn't block:", ...aside.map(({ check, f }) => `  - ${f.where} (${check}): ${textOf(f)}`));
  lines.push("Times since the last landing:", ...timesLines(times), `Full logs: ${dir}`);
  return lines.join("\n");
}
