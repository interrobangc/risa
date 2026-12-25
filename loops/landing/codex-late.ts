// A PR's late Codex passes (RISA-4980, RISA-5125, a3695, a skeptic's choice the user may veto): each push brings a fresh pass that can
// raise one more small finding, on code unchanged since the first, and each costs a whole round. So from
// a PR's third pass on, `risa check-and-land` files Codex's findings below P1 as backlog items, answers
// and resolves their threads, and names them in its report; P0, P1 and a finding with no priority
// still hold the landing. One that can't be filed or resolved, or that looks like an existing item, holds as before.
// Nothing is filed while another check of the call hasn't passed (RISA-5167): the PR may not land as it is.
import type { CheckAnswer, CheckFinding } from "./check-answer.ts";

/** The pass of a PR from which a finding below P1 is filed, not fixed. */
export const LATE_PASS = 3;
/** The priorities below P1. */
const LOW = ["P2", "P3"];

/** A command with ARGS: its exit code and what it printed. Run in the attempt's groups, so its time limit ends it. */
export type RunCli = (args: string[]) => Promise<{ status: number | null; stdout: string; stderr: string }>;

export type LateFacts = {
  /** the branch landing, and what `risa review` calls it */
  branch: string;
  name: string;
  /** `risa backlog …` and `risa review …` */
  backlog: RunCli;
  review: RunCli;
  /** why nothing is filed on this call (another check didn't pass); null or absent: file */
  notNow?: string | null;
  /** what stops the filing by now, no command starting after it: the call's time limit, the trunk's move into a conflict */
  stopped?: () => string | null;
};

/** Whether ANSWER, Codex's, holds a late finding below P1: one fileLate would file. */
export const hasLate = (answer: CheckAnswer): boolean =>
  answer.result === "failed" &&
  (answer.codexPasses ?? 0) >= LATE_PASS &&
  answer.findings.some((f) => f.thread && LOW.includes(f.priority ?? ""));

const firstLine = (text: string): string => text.trim().split("\n")[0]?.trim() ?? "";

/**
 * FINDING's backlog item through F, or why it has none. A look-alike (exit 3) is none: the match is by
 * shared words, over landed items too, so it may be another fault, and the builder reads it.
 */
async function itemOf(
  f: CheckFinding,
  { branch, backlog }: LateFacts,
  pass: number,
): Promise<{ item: string } | { why: string }> {
  const words = f.what.replace(/^P\d\s+/, "");
  const note = `Codex's ${f.priority} finding at ${f.where} on pass ${pass} of ${branch}'s PR, filed there and not fixed (from a PR's third pass, findings below P1 are filed).`;
  const r = await backlog(["add", "bug", `${f.where}: ${words}`, "--note", note]);
  // `added <id>`, or `queued f<n>: …` while the hub is down.
  if (r.status === 0) return { item: firstLine(r.stdout).replace(/^added\s+/, "") || "a backlog item" };
  if (r.status === 3) {
    const alike = r.stderr
      .split("\n")
      .filter((l) => /^\s+\S/.test(l))
      .map((l) => l.trim());
    return {
      why: `it looks like ${alike.join("; ") || "an existing item"}: note that item if it is this finding, else file it with --anyway, then answer and resolve the thread`,
    };
  }
  return { why: firstLine(r.stderr || r.stdout) || `exit ${r.status}` };
}

/**
 * ANSWER, Codex's, with its late findings below P1 filed through F: each filed and resolved moves to
 * `others` with its item, and the answer passes once none is left. Any other answer is returned as is.
 */
export async function fileLate(answer: CheckAnswer, f: LateFacts): Promise<CheckAnswer> {
  const pass = answer.codexPasses ?? 0;
  if (answer.result !== "failed" || pass < LATE_PASS) return answer;
  const holds: CheckFinding[] = [];
  const filed: CheckFinding[] = [];
  for (const finding of answer.findings) {
    if (!finding.thread || !LOW.includes(finding.priority ?? "")) {
      holds.push(finding);
      continue;
    }
    const unfiled = (why: string) =>
      holds.push({ ...finding, what: `${finding.what} (below P1 on pass ${pass}, but NOT FILED: ${why})` });
    if (f.notNow) {
      unfiled(`${f.notNow}; the call on which every other check passes files it`);
      continue;
    }
    // A command started after the limit is one nothing ends (RISA-5170).
    const before = f.stopped?.();
    if (before) {
      unfiled(`${before} came first`);
      continue;
    }
    const got = await itemOf(finding, f, pass);
    const since = f.stopped?.();
    if ("why" in got) {
      // Ended by the limit, the add may still have written its item.
      unfiled(
        since
          ? `${since} came during its filing (${got.why}): look for its item (${f.branch} in its note) before filing it again`
          : got.why,
      );
      continue;
    }
    if (since) {
      holds.push({
        ...finding,
        what: `${finding.what} (filed as ${got.item}, but its thread isn't resolved: ${since} came first)`,
      });
      continue;
    }
    const reply = `Filed as ${got.item}, not fixed in this PR: from a PR's third Codex pass on, findings below P1 go to the backlog.`;
    const r = await f.review([f.name, "--reply", finding.thread, reply, "--resolve", finding.thread]);
    if (r.status !== 0) {
      const why = firstLine(r.stderr || r.stdout) || `exit ${r.status}`;
      holds.push({
        ...finding,
        what: `${finding.what} (filed as ${got.item}, but its thread isn't resolved: ${why})`,
      });
      continue;
    }
    filed.push({
      ...finding,
      item: got.item,
      what: `filed as ${got.item}, its thread resolved: ${finding.what}`,
    });
  }
  // None filed: the answer as it was, but for why one that should have been wasn't.
  if (!filed.length) return { ...answer, findings: holds };
  const said = `pass ${pass} of this PR: ${filed.length} finding(s) below P1 filed, not fixed`;
  const others = [...answer.others, ...filed];
  if (holds.length)
    return { ...answer, note: `${holds.length} finding(s); ${said}`, findings: holds, others };
  return { ...answer, result: "passed", note: said, findings: [], others };
}

/** A finding fileLate filed: what the run log keeps of it (a `land-late` event). */
export type LateFiled = { item: string; where: string; what: string };

/** The findings fileLate filed among CHECKS. */
export const lateOf = (checks: Pick<CheckAnswer, "others">[]): LateFiled[] =>
  checks.flatMap((c) =>
    c.others.flatMap((f) =>
      f.item
        ? [{ item: f.item, where: f.where, what: f.what.replace(/^filed as .*?, its thread resolved: /, "") }]
        : [],
    ),
  );

/**
 * What a landing report names of FILED, the findings fileLate filed on the branch's calls since its last
 * landing (an earlier call's too, whose threads are resolved by now, RISA-5169): a line each; none without one.
 */
export function lateLines(filed: LateFiled[]): string[] {
  if (!filed.length) return [];
  return [
    "For the landing report, Codex's findings below P1, filed and not fixed (a PR's third pass or later):",
    ...filed.map((f) => `  - ${f.item}: ${f.where}: ${f.what}`),
  ];
}
