// Codex's small findings (RISA-4980, RISA-5125, RISA-5786, the user's word, p627): each push brings a fresh pass
// that can raise one more, and each costs a whole round. So from a PR's first pass on, `risa check-and-land`
// files Codex's findings below P1 as backlog items, answers and resolves their threads, and names them in its
// report; P0, P1 and a finding with no priority still hold the landing, and so does one that can't be filed or
// resolved. One that looks like an existing item is filed all the same, its note naming that item.
// Nothing is filed while another check of the call hasn't passed (RISA-5167): the PR may not land as it is.
import type { CheckAnswer, CheckFinding } from "./check-answer.ts";

/** The topic of a project's bugs, by the name the backlog starts it under. */
const BUG_TOPIC = "fixes-bug";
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
  /** hears what the report wouldn't say: why the items name no topic */
  say?: (line: string) => void;
  /** why nothing is filed on this call (another check didn't pass); null or absent: file */
  notNow?: string | null;
  /** what stops the filing by now, no command starting after it: the call's time limit, the trunk's move into a conflict */
  stopped?: () => string | null;
};

/** The findings of VERDICT, the JSON of `risa review --json`. */
export const findingsOf = (verdict: any): CheckFinding[] =>
  (verdict.findings ?? []).map((f: any) => ({
    where: f.line ? `${f.path}:${f.line}` : String(f.path),
    what: [f.priority, f.body].filter(Boolean).join(" "),
    thread: f.threadId,
    priority: f.priority ?? null,
  }));

/** Whether ANSWER, Codex's, holds a finding below P1 that fileLate would file. */
export const hasLate = (answer: CheckAnswer): boolean =>
  answer.result === "failed" && answer.findings.some((f) => f.thread && LOW.includes(f.priority ?? ""));

const firstLine = (text: string): string => text.trim().split("\n")[0]?.trim() ?? "";

/**
 * `--prd` of the running bug topic, the one a project's redirect names in its place, read through BACKLOG;
 * none where it is held, retired or can't be read (said): the item then waits for triage.
 */
export async function bugTopic({
  backlog,
  say,
}: {
  backlog: (args: string[]) => ReturnType<RunCli> | Awaited<ReturnType<RunCli>>;
  say?: (line: string) => void;
}): Promise<string[]> {
  const r = await backlog(["prd", "list", "--json"]);
  try {
    if (r.status !== 0) throw new Error(firstLine(r.stderr) || `exit ${r.status}`);
    const rows = JSON.parse(r.stdout) as { topic: string; flags?: string[]; redirect?: string }[];
    const named = (topic: string) => rows.find((row) => row.topic === topic);
    const row = named(named(BUG_TOPIC)?.redirect ?? BUG_TOPIC);
    const runs = row?.flags?.includes("standing") && !["hold", "done"].some((f) => row.flags?.includes(f));
    return row && runs ? ["--prd", row.topic, "--status", "triaged"] : [];
  } catch (e) {
    say?.(
      `check-and-land: the backlog's topics can't be read (${(e as Error).message}): the review's findings are filed for triage`,
    );
    return [];
  }
}

/** FINDING's backlog item through F, in the topic UNDER names, or why it has none. ON says of which pass it is. */
async function itemOf(
  f: CheckFinding,
  { branch, backlog, stopped }: LateFacts,
  under: string[],
  on: string,
): Promise<{ item: string } | { why: string }> {
  const words = f.what.replace(/^P\d\s+/, "");
  const marker = `Codex thread ${f.thread}.`;
  const note = `Codex's ${f.priority} finding at ${f.where} on ${on}${branch}'s PR, filed there and not fixed (findings below P1 are filed). ${marker}`;
  const title = `${f.where}: ${words}`;
  const add = (more: string, ...rest: string[]) =>
    backlog(["add", "bug", title, ...under, ...rest, "--note", `${note}${more}`]);
  let r = await add("");
  // The match is by shared words, over landed items too: it may be another fault, so this one is kept beside it.
  if (r.status === 3 && !stopped?.()) {
    const alike = r.stderr
      .split("\n")
      .filter((l) => /^\s+\S/.test(l))
      .map((l) => l.trim());
    // Filed on an earlier call whose reply on the thread failed: the item whose note names this thread.
    for (const line of alike) {
      const id = line.split(/\s/)[0]!;
      const shown = await backlog(["show", id]);
      if (shown.status === 0 && shown.stdout.includes(marker)) return { item: id };
      const by = stopped?.();
      if (by) return { why: `${by} came first` };
      // Unread, it may be this thread's own: a second one is never filed on that (RISA-5800).
      if (shown.status !== 0)
        return {
          why: `${id} looks like it and can't be read: ${firstLine(shown.stderr) || `exit ${shown.status}`}`,
        };
    }
    r = await add(
      ` It looks like ${alike.join("; ") || "an existing item"}: drop it if it is the same.`,
      "--anyway",
    );
  }
  // `added <id>`, or `queued f<n>: …` while the hub is down.
  if (r.status === 0) return { item: firstLine(r.stdout).replace(/^added\s+/, "") || "a backlog item" };
  return { why: firstLine(r.stderr || r.stdout) || `exit ${r.status}` };
}

/**
 * ANSWER, Codex's, with its findings below P1 filed through F: each filed and resolved moves to
 * `others` with its item, and the answer passes once none is left. Any other answer is returned as is.
 */
export async function fileLate(answer: CheckAnswer, f: LateFacts): Promise<CheckAnswer> {
  if (!hasLate(answer)) return answer;
  const on = answer.codexPasses ? `pass ${answer.codexPasses} of ` : "";
  let under: string[] | null = null;
  const holds: CheckFinding[] = [];
  const filed: CheckFinding[] = [];
  for (const finding of answer.findings) {
    if (!finding.thread || !LOW.includes(finding.priority ?? "")) {
      holds.push(finding);
      continue;
    }
    const unfiled = (why: string) =>
      holds.push({ ...finding, what: `${finding.what} (below P1, but NOT FILED: ${why})` });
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
    under ??= await bugTopic(f);
    const by = f.stopped?.();
    if (by) {
      unfiled(`${by} came first`);
      continue;
    }
    const got = await itemOf(finding, f, under, on);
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
    const reply = `Filed as ${got.item}, not fixed in this PR: findings below P1 go to the backlog.`;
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
  const said = `${on ? `${on}this PR: ` : ""}${filed.length} finding(s) below P1 filed, not fixed`;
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
    "For the landing report, Codex's findings below P1, filed and not fixed:",
    ...filed.map((f) => `  - ${f.item}: ${f.where}: ${f.what}`),
  ];
}
