// What the trunk changed since a branch last merged it, as git tells it: the drift a landing judges,
// CI's lists the branch only took, and whether a branch's own diff is Markdown only.
//
//   node landing/trunk-drift.ts docs-only <repo> <base> <tip> <docs files' regex>
//       exit 0 when BASE...TIP changes something and all of it is docs, 1 when not, 2 when git can't
//       say: landing-lib.sh's docs_only, for pr.sh and review.sh
//   node landing/trunk-drift.ts drift <repo> <branch> <trunk> [<skipped file>…]
//       a line per file of the drift, for pr.sh and ready.sh; exit 2 when git can't say
//
// sync (commands/arms-checkout.ts) loads it on its call.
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

/** The files BASE...TIP changes, both sides of a rename. */
export const changedIn = (git: GitIn, base: string, tip: string): string[] =>
  // -z: git quotes a name with other than plain letters in it, and its `.md` then ends in a quote.
  must(git, "diff", "--name-only", "--no-renames", "-z", `${base}...${tip}`).split("\0").filter(Boolean);

/** Something changed in BASE...TIP and only docs. */
export function docsOnly(git: GitIn, base: string, tip: string, docs: string): boolean {
  const files = changedIn(git, base, tip);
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

/** Each of CI's LISTS the trunk changed since BRANCH last merged it: whose side a merge would take, if any. */
function listsMoved(ask: GitIn, branch: string, trunk: string, lists: string[]) {
  const base = ask("merge-base", branch, trunk);
  if (base === null) return [];
  return lists.flatMap((list): { list: string; by: "trunk alone" | "taken" }[] => {
    if (same(ask, base, trunk, "--", list)) return [];
    if (same(ask, base, branch, "--", list)) return [{ list, by: "trunk alone" }];
    if (!listTaken(ask, branch, list, trunk, base) || same(ask, branch, trunk, "--", list)) return [];
    return [{ list, by: "taken" }];
  });
}

/**
 * CI's LISTS the trunk changed again since BRANCH last merged it, where the branch holds an older copy
 * it took. They are no drift, but the landing's merge stops on them, so only a sync lands it
 * (RISA-1631). A list the trunk alone changed isn't named: the merge brings it in.
 */
export const takenListsMoved = (ask: GitIn, branch: string, trunk: string, lists: string[]): string[] =>
  listsMoved(ask, branch, trunk, lists).flatMap(({ list, by }) => (by === "taken" ? [list] : []));

/**
 * What a sync brings in of CI's LISTS: those, and the ones the trunk alone changed. A list both sides
 * changed is shared, so a landing refuses it (dev-brought.ts) and sync merges.
 */
export const listsToSync = (ask: GitIn, branch: string, trunk: string, lists: string[]): string[] =>
  listsMoved(ask, branch, trunk, lists).map(({ list }) => list);

/** How many of the trunk's own commits in BASE..TRUNK changed something other than SKIPPED. */
export const commitsBrought = (git: GitIn, base: string, trunk: string, skipped: string[]): number =>
  lines(must(git, "rev-list", "--first-parent", `${base}..${trunk}`)).filter((sha) =>
    lines(must(git, "diff", "--name-only", "--no-renames", `${sha}^1`, sha)).some(
      (file) => !skipped.includes(file),
    ),
  ).length;

/** A command's answer, its exit: git has said why on stderr where it can't say. */
function answer(argv: string[]): number {
  const [cmd, repo, ...rest] = argv;
  const [a, b, docs] = rest;
  if (repo && a && b && cmd === "drift") {
    for (const file of trunkDrift(gitIn(repo), a, b, rest.slice(2))) console.log(file);
    return 0;
  }
  if (repo && a && b && docs && cmd === "docs-only") return docsOnly(gitIn(repo), a, b, docs) ? 0 : 1;
  console.error(
    "usage: trunk-drift.ts docs-only <repo> <base> <tip> <docs regex> | drift <repo> <branch> <trunk> [<skipped file>…]",
  );
  return 2;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = answer(process.argv.slice(2));
  } catch {
    // fallback: git has said why on stderr; docs_only's callers read anything but 0 as "not docs only"
    process.exitCode = 2;
  }
}
