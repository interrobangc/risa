// The small findings a landing leaves unfixed (landing-call-1): the follow-ups and tests to prune
// of its code reviews, which never block. `risa check-and-land` lists them in its report, each with
// an id, and once landed files every one as a backlog item but those `--fixed` named. Of a short review
// (`landing.shortReviews`, RISA-6229) it files the likely faults alone: the rest stay on the report's list.
//
// They are read before `risa land`, which marks the topic landed, so that its records are no
// longer this landing's; and filed after it, since an open item would keep the topic's row from
// being marked done.
import { branchKinds, loadConfig } from "../config/config.ts";
import { planText, rowFlags } from "../planning/door.ts";
import type { Finding, SkepticRecord } from "../review/door.ts";
import { isFixTopic } from "../shared/fix-topic.ts";
import { isAncestor } from "../shared/is-main.mjs";
import { planLeft } from "./landed-slices.ts";

/** An unfixed finding: its id, `<record>.<its number there>`, and the review it is of. */
export type OpenFinding = Finding & {
  id: string;
  review: Pick<SkepticRecord, "id" | "verdict" | "round" | "rounds">;
};

/** Whether F becomes a backlog item once landed: of a short review (its record's `rounds`), only a fault it calls likely. */
export const becomesItem = (f: OpenFinding): boolean =>
  f.review.rounds == null || (f.level === "follow-up" && /^\W*likely\b/i.test(f.what));

/**
 * The open findings of RECORDS, the code reviews since the last landing, at TIP: those of the reviews
 * whose tip TIP descends from, less the ids in FIXED. One said again in the same words is the later one.
 */
export function openFindings(
  records: SkepticRecord[],
  { tip, repo, fixed = [] }: { tip: string; repo: string; fixed?: string[] },
): OpenFinding[] {
  const open = new Map<string, OpenFinding>();
  for (const review of records) {
    if (!isAncestor(repo, review.tip, tip)) continue;
    for (const [i, f] of (review.findings ?? []).entries()) {
      if (f.level === "blocker") continue;
      const same = JSON.stringify([f.where, f.level, f.what]);
      open.delete(same);
      open.set(same, { ...f, id: `${review.id}.${i + 1}`, review });
    }
  }
  return [...open.values()].filter((f) => !fixed.includes(f.id));
}

/**
 * Whether an item filed under TOPIC now, its commit TIP just landed, is still built there: its row is a
 * builder's, not done, and it is a fix topic, which opens again for a waiting item, or its plan has a part left.
 * That is the dispatcher's own reading (planLeft). Any other has landed whole and is never started again (RISA-6291). False, said, when that can't be read.
 */
export function takesItems(
  topic: string,
  { main, tip, env }: { main: string; tip: string; env: NodeJS.ProcessEnv },
): boolean {
  try {
    const { config } = loadConfig({ env });
    const flags = rowFlags(topic, main, env, config);
    if (!flags.includes("builder") || flags.includes("done")) return false;
    if (isFixTopic(topic) || flags.includes("standing")) return true;
    const plan = planText(config, main, topic, "plan", { ref: tip, env, strict: true });
    const kinds = branchKinds(config);
    return Boolean(planLeft(main, kinds.branch("prd", topic), kinds.trunk, plan ?? "")?.length);
  } catch (e) {
    console.error(
      `check-and-land: whether ${topic} has more to build can't be read (${e instanceof Error ? e.message : e}), so its findings go to the bug topic`,
    );
    return false;
  }
}

/** The backlog command with ARGS: its exit code and what it printed. */
export type RunBacklog = (args: string[]) => { status: number | null; stdout: string; stderr: string };

/**
 * Files each of FINDINGS that becomes an item (becomesItem), of BRANCH's landing, through RUN: under TOPIC when given, else in the inbox.
 * A line for each: the item, that it stays on the list, or why there is none. One that fails stops no other.
 */
export function fileFindings(
  findings: OpenFinding[],
  { branch, topic, run }: { branch: string; topic: string | null; run: RunBacklog },
): string[] {
  return findings.map((f) => {
    if (!becomesItem(f)) return `  - ${f.id} ${f.where}: on the list alone, no item: ${f.what}`;
    const { id, verdict, round } = f.review;
    const note = `A ${f.level} of code review ${id} (${verdict}${round ? `, round ${round}` : ""}) at ${f.where}, left unfixed when ${branch} landed.`;
    // A title opening with a dash would read as an option.
    const title = f.what.startsWith("-") ? `${f.where}: ${f.what}` : f.what;
    const type = f.level === "test-pruning" ? "chore" : "bug";
    const under = topic ? ["--prd", topic, "--status", "triaged"] : [];
    const r = run(["add", type, title, ...under, "--note", note]);
    const head = `  - ${f.id} ${f.where}`;
    const said = (text: string) => text.trim().split("\n");
    // `added <id>`, or `queued f<n>: …` while the hub is down.
    if (r.status === 0) return `${head}: ${said(r.stdout)[0]}: ${f.what}`;
    if (r.status === 3) {
      const alike = r.stderr.split("\n").filter((l) => /^\s+\S/.test(l));
      return [
        `${head}: LOOKS LIKE an existing item, so not filed: ${f.what}`,
        ...alike.map((l) => `    ${l}`),
      ].join("\n");
    }
    const why = said(r.stderr || r.stdout)[0] || `exit ${r.status}`;
    return `${head}: NOT FILED (${why}): ${f.level} ${f.what}`;
  });
}
