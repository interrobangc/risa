// What attention's tidy retires reports on, read from a project's backlog and its git (cut from
// commands/ask-facts.ts, RISA-5075).
import { execFileSync } from "node:child_process";
import { loadConfig } from "../config/config.ts";
import { doneTopicsOf } from "../attention/door.ts";

/**
 * What `asks --tidy` retires reports on, from MAIN: doneTopics (attention's doneTopicsOf: the
 * registry rows flagged done and the archive's rows), settledTopics (those and the rows the
 * backlog's topicState calls idle: standing, no prd worktree, no triaged item) and landed (a
 * commit is an ancestor of the local trunk or its origin copy). Whose a report is, its caller adds. The backlog is read
 * in-process through its home with no fetch, as the bye check reads it; a missing or
 * unreadable backlog gives no topics, and a commit git can't place is not landed.
 * CONFIG (else the loaded one) names the trunk, the prd prefix and the backlog's home.
 * MAIN: the project's main checkout.
 */
export async function tidyFacts(
  main: string,
  { config = loadConfig().config }: { config?: Record<string, any> } = {},
): Promise<{
  doneTopics: Set<string>;
  settledTopics: Set<string>;
  landed: (sha: string) => boolean;
}> {
  const trunk = config.branches.trunk;
  const git = (args: string[]): string =>
    execFileSync("git", ["-C", main, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const seen = new Map<string, boolean>();
  const landed = (sha: string): boolean => {
    if (!seen.has(sha))
      seen.set(
        sha,
        [trunk, `origin/${trunk}`].some((ref) => {
          try {
            git(["merge-base", "--is-ancestor", sha, ref]);
            return true;
          } catch {
            // fallback: a commit git can't place is not landed
            return false;
          }
        }),
      );
    return seen.get(sha) === true;
  };
  try {
    const { readBacklog, topicState } = await import("../../backlog/door.ts");
    const read = readBacklog(config, main, { fetch: false, archived: true });
    const rows = read.topics();
    const doneTopics = doneTopicsOf(rows, read.archivedTopics());
    const prd = config.branches.prefixes.prd;
    let worktrees = new Set<string>();
    try {
      worktrees = new Set(
        [...git(["worktree", "list", "--porcelain"]).matchAll(/^branch refs\/heads\/(.+)$/gm)]
          .map((m: RegExpMatchArray) => m[1])
          .filter((b: string) => b.startsWith(prd))
          .map((b: string) => b.slice(prd.length)),
      );
    } catch {
      // fallback: no git: no worktrees
    }
    const waiting = new Map<string, number>();
    try {
      for (const i of read.items())
        if (i.prd && i.status === "triaged") waiting.set(i.prd, (waiting.get(i.prd) ?? 0) + 1);
    } catch {
      // fallback: no items section: none waiting
    }
    const idle = rows.filter((r) => topicState(r, { plans: new Set(), worktrees, waiting }) === "idle");
    const settledTopics = new Set([...doneTopics, ...idle.map((r) => r.topic)]);
    return { doneTopics, settledTopics, landed };
  } catch {
    // fallback: no backlog (or no backlog/ beside loops/)
    return { doneTopics: new Set<string>(), settledTopics: new Set<string>(), landed };
  }
}
