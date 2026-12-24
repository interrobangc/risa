// A review carried where carry.ts refuses: over docs alone (docsRefusal), or over the reviewed diff's own
// tests (testsRefusal); and Codex's verdict with all three asked in turn (carried).
import { execFileSync } from "node:child_process";
import { carryCheck, short } from "./carry.ts";
import { mapOn, withTestTimes } from "./ci-paths.ts";
import { pullRequestOf, unreadPages } from "./codex-query.ts";
import { type Verdict, openFindings, verdict } from "./codex-verdict.ts";

/**
 * Why a clean verdict on reviewedSha does not carry to headSha over docs
 * commits, or null when it does: the head builds on the reviewed commit and
 * every file changed between them (both sides of a rename) matches docs, the
 * caller's file rule (a RegExp source; land.sh passes landing-lib.sh's docs_re).
 */
export function docsRefusal(repo: string, docs: string, reviewedSha: string, headSha: string): string | null {
  const git = (...args: string[]): string =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1 << 28,
    });
  try {
    const rule = new RegExp(docs);
    try {
      git("merge-base", "--is-ancestor", reviewedSha, headSha);
    } catch {
      // fallback: the refusal returned here reports it
      return `the head doesn't build on ${short(reviewedSha)}`;
    }
    const other = git("diff", "--name-only", "--no-renames", "-z", reviewedSha, headSha)
      .split("\0")
      .filter((file: string) => file && !rule.test(file));
    if (other.length)
      return `${other[0]}${other.length > 1 ? ` and ${other.length - 1} more` : ""} changed since, not only docs`;
    return null;
  } catch {
    // fallback: the refusal returned here reports it
    return "git couldn't compare the commits";
  }
}

/** A test file (`*.test.mjs`, a scratch one included): one the reviewed diff already had may change after a clean review (RISA-4051). */
export const TEST_FILE = /\.test\.mjs$/;

/**
 * Why a clean verdict on reviewedSha does not carry to headSha over test fixes,
 * or null when it does (RISA-4051): the head builds on the reviewed commit with no
 * merge between them (one could drop the trunk's changes unseen), and
 * every file changed between them (both sides of a rename) is a test file
 * (TEST_FILE) the PR's reviewed diff against TRUNK already touched, or matches
 * docs (a RegExp source, when given). A non-test file, or a test file new to the
 * diff, refuses: a reviewer hasn't seen it. tests lists the test files it carried over;
 * tried is whether any test file changed since (a refusal without one adds nothing to the reason).
 */
export function testsRefusal(
  repo: string,
  trunk: string,
  reviewedSha: string,
  headSha: string,
  docs?: string | null,
): { why: string | null; tests: string[]; tried: boolean } {
  const git = (...args: string[]): string =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1 << 28,
    });
  const names = (from: string, to: string): string[] =>
    git("diff", "--name-only", "--no-renames", "-z", from, to).split("\0").filter(Boolean);
  try {
    const rule = docs ? new RegExp(docs) : null;
    try {
      git("merge-base", "--is-ancestor", reviewedSha, headSha);
    } catch {
      // fallback: the refusal returned here reports it
      return { why: `the head doesn't build on ${short(reviewedSha)}`, tests: [], tried: false };
    }
    // Only the branch's own plain commits: a merge since could drop the trunk's changes,
    // which reviewedSha..headSha wouldn't show (carryCheck judges merges).
    if (git("rev-list", "--merges", `${reviewedSha}..${headSha}`).trim())
      return { why: "a merge came since the review", tests: [], tried: false };
    const reviewed = new Set(names(git("merge-base", trunk, reviewedSha).trim(), reviewedSha));
    const changed = names(reviewedSha, headSha).filter((file) => !rule?.test(file));
    const tests = changed.filter((file) => TEST_FILE.test(file) && reviewed.has(file));
    const other = changed.filter((file) => !tests.includes(file));
    const tried = changed.some((file) => TEST_FILE.test(file));
    if (other.length)
      return {
        why: `${other[0]}${other.length > 1 ? ` and ${other.length - 1} more` : ""} changed since, not only the reviewed diff's tests`,
        tests: [],
        tried,
      };
    if (!tests.length) return { why: "no test file of the reviewed diff changed since", tests: [], tried };
    return { why: null, tests, tried };
  } catch {
    // fallback: the refusal returned here reports it
    return { why: "git couldn't compare the commits", tests: [], tried: false };
  }
}

/**
 * The verdict, with a clean one carried: when Codex last finished on an older
 * head with none of its threads open, and carryRefusal (plain dev merges and,
 * with docs, docs commits) or,
 * with docs, docsRefusal (only docs since) or testsRefusal (only the reviewed
 * diff's test files, and docs, since: carriedTests names them) finds nothing, the state is "clean"
 * and carriedFrom names the reviewed commit (carriedOver: "merges", "docs", "tests" or
 * "mixed": plain dev merges and docs commits both, the PR's code diff unchanged),
 * even while Codex reviews the new head or says it is out of credits or has no
 * environment (RISA-3894). A refused stale verdict gets
 * notCarried (why). When the latest review doesn't carry, the earlier clean
 * reviews of the same PR (earlierClean, newest first) are tried the same way, so a
 * revert bringing the head's code back to one carries from it (RISA-2003); none
 * carrying, notCarried is the latest review's refusal. Without repo and trunk
 * this is verdict().
 */
export function carried(
  json: unknown,
  { repo, trunk, docs: docsOnly }: { repo?: string; trunk?: string; docs?: string } = {},
): Verdict {
  const v = verdict(json);
  if (!repo || !trunk || !["stale", "waiting", "out-of-credits", "no-environment"].includes(v.state))
    return v;
  // A commit changing only ci/test-times.json (a durations refresh) or the trunk's context map carries like docs.
  const docs = docsOnly && withTestTimes(docsOnly, mapOn(repo, trunk));
  if (!v.reviewedSha || v.reviewedSha === v.headSha) return v;
  if (openFindings(pullRequestOf(json)).length) return v;
  const unread = unreadPages(pullRequestOf(json));
  if (unread) return { ...v, notCarried: `the review is too long to read whole (${unread})` };
  const head = v.headSha as string;
  const attempt = (from: string) => {
    const seen = carryCheck(repo, trunk, from, head, docs);
    let why: string | null = seen.why;
    let over = !seen.docs ? "merges" : seen.merges ? "mixed" : "docs";
    let tests: string[] = [];
    if (why && docs) {
      const docsWhy = docsRefusal(repo, docs, from, head);
      if (docsWhy) why = `${why}; ${docsWhy}`;
      else [why, over] = [null, "docs"];
    }
    // A fix to the reviewed diff's own tests only (a baseline, say) keeps the go (RISA-4051).
    if (why) {
      const t = testsRefusal(repo, trunk, from, head, docs);
      if (t.why) why = t.tried ? `${why}; ${t.why}` : why;
      else [why, over, tests] = [null, "tests", t.tests];
    }
    return { from, seen, why, over, tests };
  };
  const latest = attempt(v.reviewedSha);
  let got = latest;
  // An earlier clean review whose code the head is again (a revert, RISA-2003); one the
  // head doesn't build on is refused by carryCheck and skipped.
  for (const from of latest.why ? (v.earlierClean ?? []) : []) {
    const next = attempt(from);
    if (!next.why) {
      got = next;
      break;
    }
  }
  const { seen, why, over } = got;
  if (why) return { ...v, notCarried: why };
  const clean: Verdict = { ...v, state: "clean", findings: [], carriedFrom: got.from, carriedOver: over };
  // The test files the carry took, named in the line (RISA-4051).
  if (over === "tests") clean.carriedTests = got.tests;
  // The CI lists the carry took from the trunk, named in the line (RISA-2686).
  if (!why && seen.lists.length && !seen.why) clean.carriedLists = seen.lists;
  // The context map the carry took, named too (RISA-2711).
  if (!why && seen.map && !seen.why) clean.carriedMap = true;
  // The context pairs' counts the carry took, named too (RISA-3672).
  if (!why && seen.pairs && !seen.why) clean.carriedPairs = true;
  // The migration a merge renumbered, named too (RISA-4659).
  if (!why && seen.renames.length && !seen.why) clean.carriedRenames = seen.renames;
  delete clean.outOfCreditsAt;
  return clean;
}
