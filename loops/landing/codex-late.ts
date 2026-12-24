// A PR's late Codex passes (RISA-4980, RISA-5125, a3695, a skeptic's choice the user may veto): each push brings a fresh pass that can
// raise one more small finding, on code unchanged since the first, and each costs a whole round. So from
// a PR's third pass on, `risa check-and-land` files Codex's findings below P1 as backlog items, answers
// and resolves their threads, and names them in its report; P0, P1 and a finding with no priority
// still hold the landing. One that can't be filed or resolved holds as before.
import type { CheckAnswer, CheckFinding } from "./check-answer.ts";

/** The pass of a PR from which a finding below P1 is filed, not fixed. */
export const LATE_PASS = 3;
/** The priorities below P1. */
const LOW = ["P2", "P3"];

/** A command with ARGS: its exit code and what it printed. */
export type RunCli = (args: string[]) => { status: number | null; stdout: string; stderr: string };

export type LateFacts = {
  /** the branch landing, and what `risa review` calls it */
  branch: string;
  name: string;
  /** `risa backlog …` and `risa review …` */
  backlog: RunCli;
  review: RunCli;
};

const firstLine = (text: string): string => text.trim().split("\n")[0]?.trim() ?? "";

/** FINDING's backlog item through F, or why it has none: the id `backlog add` printed, or the look-alike it named. */
function itemOf(
  f: CheckFinding,
  { branch, backlog }: LateFacts,
  pass: number,
): { item: string } | { why: string } {
  const words = f.what.replace(/^P\d\s+/, "");
  const note = `Codex's ${f.priority} finding at ${f.where} on pass ${pass} of ${branch}'s PR, filed and not fixed when it landed (from a PR's third pass, findings below P1 are filed).`;
  // A title opening with a dash would read as an option.
  const r = backlog(["add", "bug", `${f.where}: ${words}`, "--note", note]);
  // `added <id>`, or `queued f<n>: …` while the hub is down.
  if (r.status === 0) return { item: firstLine(r.stdout).replace(/^added\s+/, "") || "a backlog item" };
  // A look-alike: this finding filed on an earlier call whose thread stayed open, or the same fault known already.
  if (r.status === 3) {
    const alike = r.stderr.split("\n").find((l) => /^\s+\S/.test(l));
    if (alike) return { item: `${alike.trim()} (already filed)` };
  }
  return { why: firstLine(r.stderr || r.stdout) || `exit ${r.status}` };
}

/**
 * ANSWER, Codex's, with its late findings below P1 filed through F: each filed and resolved moves to
 * `others` with its item, and the answer passes once none is left. Any other answer is returned as is.
 */
export function fileLate(answer: CheckAnswer, f: LateFacts): CheckAnswer {
  const pass = answer.codexPasses ?? 0;
  if (answer.result !== "failed" || pass < LATE_PASS) return answer;
  const holds: CheckFinding[] = [];
  const filed: CheckFinding[] = [];
  for (const finding of answer.findings) {
    if (!finding.thread || !LOW.includes(finding.priority ?? "")) {
      holds.push(finding);
      continue;
    }
    const got = itemOf(finding, f, pass);
    if ("why" in got) {
      holds.push({
        ...finding,
        what: `${finding.what} (below P1 on pass ${pass}, but NOT FILED: ${got.why})`,
      });
      continue;
    }
    const reply = `Filed as ${got.item}, not fixed in this PR: from a PR's third Codex pass on, findings below P1 go to the backlog.`;
    const r = f.review([f.name, "--reply", finding.thread, reply, "--resolve", finding.thread]);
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

/** What a landing report names of CHECKS: the findings fileLate filed, a line each; none without one. */
export function lateLines(checks: Pick<CheckAnswer, "others">[]): string[] {
  const filed = checks.flatMap((c) => c.others.filter((f) => f.item));
  if (!filed.length) return [];
  return [
    "For the landing report, Codex's findings below P1, filed and not fixed (a PR's third pass or later):",
    ...filed.map(
      (f) => `  - ${f.item}: ${f.where}: ${f.what.replace(/^filed as .*?, its thread resolved: /, "")}`,
    ),
  ];
}
