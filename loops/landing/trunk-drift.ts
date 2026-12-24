// What the trunk changed since a branch last merged it, as git tells it: the drift a landing judges,
// CI's lists the branch only took, and whether a branch's own diff is Markdown only.
//
//   node landing/trunk-drift.ts docs-only <repo> <base> <tip> <docs files' regex>
//       exit 0 when BASE...TIP changes something and all of it is docs, 1 when not, 2 when git can't
//       say: lib.sh's docs_only, for pr.sh and review.sh
//
// lib.sh keeps trunk_drift, trunk_lists and trunk_list_taken in shell for sync, pr and ready.
import { isMain } from "../shared/is-main.mjs";
import { type GitIn, gitIn } from "./phase-run.ts";

/** GIT's answer; a read that fails is no answer, never "none". */
export function must(git: GitIn, ...args: string[]): string {
  const out = git(...args);
  if (out === null) throw new Error(`git ${args.join(" ")} failed`);
  return out;
}
const lines = (text: string) => text.split("\n").filter(Boolean);
/** Whether git finds no difference; ASK's no is an answer. */
const same = (ask: GitIn, ...args: string[]) => ask("diff", "--quiet", ...args) !== null;

/** Something changed in BASE...TIP and only docs; both sides of a rename are listed. */
export function docsOnly(git: GitIn, base: string, tip: string, docs: string): boolean {
  const files = lines(must(git, "diff", "--name-only", "--no-renames", `${base}...${tip}`));
  const doc = new RegExp(docs);
  return files.length > 0 && files.every((file) => doc.test(file));
}

/** The files TRUNK changed since BRANCH last merged it, but SKIPPED: the backlog's and CI's lists. */
export const trunkDrift = (git: GitIn, branch: string, trunk: string, skipped: string[]): string[] =>
  lines(must(git, "diff", "--name-only", `${branch}...${trunk}`)).filter((file) => !skipped.includes(file));

/**
 * Whether BRANCH's copy of LIST is one TRUNK held since BASE, their merge base: an earlier sync took
 * it. A merge then takes the trunk's side, which git would stop on once the trunk edits it again
 * (RISA-1299). ASK is git asked quietly.
 */
export function listTaken(ask: GitIn, branch: string, list: string, trunk: string, base: string): boolean {
  const blob = (ref: string) => ask("rev-parse", "-q", "--verify", `${ref}:${list}`);
  const mine = blob(branch);
  if (mine === null) return false;
  return lines(ask("rev-list", `${base}..${trunk}`, "--", list) ?? "").some((sha) => blob(sha) === mine);
}

/**
 * CI's LISTS the trunk changed again since BRANCH last merged it, where the branch holds an older copy
 * it took. They are no drift, but the landing's merge stops on them, so only a sync lands it
 * (RISA-1631). A list the trunk alone changed isn't named: the merge brings it in.
 */
export function takenListsMoved(ask: GitIn, branch: string, trunk: string, lists: string[]): string[] {
  const base = ask("merge-base", branch, trunk);
  if (base === null) return [];
  return lists.filter(
    (list) =>
      !same(ask, base, trunk, "--", list) &&
      !same(ask, base, branch, "--", list) &&
      listTaken(ask, branch, list, trunk, base) &&
      !same(ask, branch, trunk, "--", list),
  );
}

/** How many of the trunk's own commits in BASE..TRUNK changed something other than SKIPPED. */
export const commitsBrought = (git: GitIn, base: string, trunk: string, skipped: string[]): number =>
  lines(must(git, "rev-list", "--first-parent", `${base}..${trunk}`)).filter((sha) =>
    lines(must(git, "diff", "--name-only", "--no-renames", `${sha}^1`, sha)).some(
      (file) => !skipped.includes(file),
    ),
  ).length;

if (isMain(import.meta.url)) {
  const [cmd, repo, base, tip, docs] = process.argv.slice(2);
  if (cmd !== "docs-only" || !repo || !base || !tip || !docs) {
    console.error("usage: trunk-drift.ts docs-only <repo> <base> <tip> <docs regex>");
    process.exit(2);
  }
  try {
    process.exit(docsOnly(gitIn(repo), base, tip, docs) ? 0 : 1);
  } catch {
    // fallback: git has said why on stderr; its callers read anything but 0 as "not docs only"
    process.exit(2);
  }
}
