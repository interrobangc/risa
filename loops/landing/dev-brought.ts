// What dev brought since a branch last synced, and whether it touches the branch.
// `land` reads the verdict to decide whether a drifted branch may land unsynced.
//   node landing/dev-brought.ts --repo DIR --dev REF --tip REF   → the verdict as JSON
// It exits 0 with a verdict, refusals included, and 2 on a bad command line.
// Anything git can't answer is a refusal (`answered: false`), never a pass. Diffs
// use --no-renames, so a file dev renamed shows on dev's side under both paths.
// Markdown both sides changed isn't shared, nor is the context map (check-plan's
// isDocsFile, RISA-2460): no test gate reads them, and a conflict in one
// stops the landing's merge anyway; `sharedMarkdown` names it, so the landing's
// report can say the merge took it (RISA-1482). A prompt's words are code here, shared
// as its script is (package-diff.ts's isMarkdownDoc, RISA-3555). Nor is a CI list the branch only took from dev
// (its copy is one dev had since the base, as a skip-merge sync's take leaves it,
// lib.sh's trunk_list_taken): CI's lists are dev's to own (RISA-1448). A list the
// branch edited itself still counts. What counts as risky is the check plan's
// (../check-plan.ts: the project's rules). When every risky file's rule says
// `"unsynced": "lint"` and no file is shared, there is no refusal and `lint` is true:
// the landing lints the merge instead of syncing. A guard test (check-plan's GUARD_TESTS)
// reads files by listing them, so file-disjointness can't see it: the branch changing a
// guard while dev brought a file it reads, or the reverse, is a refusal too, never a lint
// (`guards`, RISA-1997, check-plan's guardCrossings); a sync sends the merged tip through
// CI, and ci gate carries no pre-sync verdict past it (RISA-3408).
import { execFileSync } from "node:child_process";
import { checkPlan, GUARD_TESTS, guardCrossings, isDocsFile } from "../check-plan.ts";
import type { CheckPlan } from "../check-plan.ts";
import { backlogFiles } from "../../backlog/door.ts";
import { loadConfig } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";

const andMore = (items: unknown[]) => (items.length > 1 ? ` and ${items.length - 1} more` : "");

export type Unanswered = { answered: false; refusal: string };
export type Answered = {
  answered: true;
  base: string;
  dev: string;
  tip: string;
  branchFiles: string[];
  devFiles: string[];
  commits: string[];
  drift: boolean;
  shared: string[];
  sharedMarkdown: string[];
  risky: { file: string; kind: string }[];
  guards: { test: string; file: string }[];
  refusal: string | null;
  lint: boolean;
};

/**
 * repo: a checkout that has both refs; devRef: dev's ref there; tipRef: the branch's tip;
 * opts: the check plan whose rules say what is risky (default: this repo's), and the guard tests
 *   (default: GUARD_TESTS), and the backlog's files (default: this repo's config's): the backlog
 *   commits these onto dev, so two branches sharing them means nothing
 */
export function devBrought(
  repo: string,
  devRef: string,
  tipRef: string,
  {
    plan = checkPlan(),
    guards = GUARD_TESTS,
    backlog = backlogFiles(loadConfig().config),
  }: { plan?: CheckPlan; guards?: { test: string; reads: RegExp }[]; backlog?: string[] } = {},
): Answered | Unanswered {
  const git = (...args: string[]): string =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1 << 28,
    });
  const names = (from: string, to: string) =>
    git("diff", "--name-only", "--no-renames", "-z", from, to).split("\0").filter(Boolean);
  const commit = (ref: string) => {
    try {
      return git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`).trim();
    } catch {
      // fallback: git exit 1: no such commit
      return null;
    }
  };

  const dev = commit(devRef);
  if (!dev) return { answered: false, refusal: `${devRef} isn't in this checkout` };
  const tip = commit(tipRef);
  if (!tip) return { answered: false, refusal: `${tipRef} isn't in this checkout` };

  try {
    let bases;
    try {
      bases = git("merge-base", "--all", dev, tip).split("\n").filter(Boolean);
    } catch {
      return { answered: false, refusal: `${tipRef} shares no history with ${devRef}` };
    }
    // Criss-crossed merges: no single "last sync" to measure from.
    if (bases.length !== 1)
      return { answered: false, refusal: `${tipRef} has ${bases.length} merge bases with ${devRef}` };
    const [base] = bases as [string];

    const branchFiles = names(base, tip);
    const devFiles = names(base, dev);
    const commits = git("rev-list", "--first-parent", `${base}..${dev}`).split("\n").filter(Boolean);
    const own = new Set(branchFiles);
    const blob = (ref: string, f: string) => {
      try {
        return git("rev-parse", "--verify", "--quiet", `${ref}:${f}`).trim();
      } catch {
        // fallback: git exit 1: the ref has no such file
        return null;
      }
    };
    const taken = (f: string) => {
      const mine = blob(tip, f);
      if (!mine) return false;
      const devs = git("rev-list", `${base}..${dev}`, "--", f).split("\n").filter(Boolean);
      return devs.some((c) => blob(c, f) === mine);
    };
    const shared = devFiles.filter(
      (f) => own.has(f) && !backlog.includes(f) && !isDocsFile(f) && !(plan.isCiList(f) && taken(f)),
    );
    const sharedMarkdown = devFiles.filter((f) => own.has(f) && !backlog.includes(f) && isDocsFile(f));
    const risky: { file: string; kind: string }[] = [];
    // the risky files a lint doesn't vouch for
    const blocking: { file: string; kind: string }[] = [];
    for (const file of devFiles) {
      const rule = plan.riskyRule(file);
      if (!rule) continue;
      risky.push({ file, kind: rule.kind });
      if (rule.unsynced !== "lint") blocking.push({ file, kind: rule.kind });
    }
    // Guard crossings: one side changed a guard test, the other a file it reads.
    const crossed = guardCrossings(branchFiles, devFiles, guards);
    const lint = !shared.length && risky.length > 0 && !blocking.length && !crossed.length;
    const drift = devFiles.some((f) => !backlog.includes(f) && !plan.isCiList(f));

    let refusal = null;
    if (shared.length) refusal = `${devRef} changed ${shared[0]}${andMore(shared)}, which the branch touches`;
    else if (blocking.length) {
      const [first] = blocking as [{ file: string; kind: string }];
      refusal = `${devRef} brought ${first.kind} (${first.file})${andMore(blocking)}`;
    } else if (crossed.length) {
      const [first] = crossed as [{ test: string; file: string }];
      refusal = own.has(first.test)
        ? `${devRef} brought ${first.file}${andMore(crossed)}, which guard test ${first.test} reads, and the branch changed that guard`
        : `${devRef} brought guard test ${first.test}, which reads ${first.file}${andMore(crossed)}, which the branch touches`;
    }
    return {
      answered: true,
      base,
      dev,
      tip,
      branchFiles,
      devFiles,
      commits,
      drift,
      shared,
      sharedMarkdown,
      risky,
      guards: crossed,
      refusal,
      lint,
    };
  } catch {
    return { answered: false, refusal: `git couldn't compare ${tipRef} with ${devRef}` };
  }
}

if (isMain(import.meta.url)) {
  const flag = (name: string) =>
    process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined;
  const [repo, dev, tip] = [flag("--repo"), flag("--dev"), flag("--tip")];
  if (!repo || !dev || !tip) {
    console.error("usage: dev-brought.ts --repo DIR --dev REF --tip REF");
    process.exit(2);
  }
  console.log(JSON.stringify(devBrought(repo, dev, tip)));
}
