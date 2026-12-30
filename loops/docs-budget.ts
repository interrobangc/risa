// docs-budget.ts: byte budgets for the generic role docs (loops/docs/). Each role's
// doc is the generic half of a split role; a project's additions take the rest of
// the role's budget (15 KB for most). Run as a script it prints a line for each doc over
// its budget: a warning (RISA-2885), except for a doc the tests enforce (ENFORCED,
// loops/roles/docs.test.mjs), whose line names that test and exits 1 (RISA-3694); else
// exit 0. Imported (`risa/loops/docs-budget.mjs`, its door) it only exports BUDGETS, ENFORCED
// and overBudget, so a project can check its role halves add up.
//   node loops/docs-budget.mjs
// As Risa's own docBudget hook (RISA-1692) it checks a branch's docs, not this
// checkout's: a warning line, naming the bytes and the budget, for each doc the branch
// grows past its budget (or a doc with none) and for a doc already over it that the
// branch didn't grow, exit 0 either way (RISA-2885); exit 2, with a line, when git
// can't read the refs. The budgets are the
// branch's own when its loops/docs-budget.ts exports them (a branch may raise one): that file
// is imported from a lone copy, so this module imports nothing but node: modules.
//   node loops/docs-budget.mjs land <trunk> --head <ref> --repo <dir>
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KB = 1024;
const DOCS = join(dirname(fileURLToPath(import.meta.url)), "docs");

export const BUDGETS = {
  "backlog.md": 3 * KB + 512,
  "builder.md": 2 * KB + 256,
  "coordinator.md": 1 * KB + 512,
  "hotfix.md": 3 * KB,
  "hub.md": 11 * KB + 220,
  "inbox.md": 2 * KB + 960,
  "loop.md": 3228,
  "machinery.md": 5182,
  "orchestration.md": 362,
  "orchestrator.md": 5419, // lean-start: the start line names the digest's Anchors part (RISA-2214)
  "planner.md": 11 * KB,
  "principles.md": 6 * KB + 128,
  "project-config.md": 3 * KB + 512,
  "recovery.md": 5 * KB + 690,
  "services.md": 2 * KB + 512,
  "ship.md": 2 * KB + 200,
  "slice-rules.md": 2 * KB + 256,
};

/** The docs whose budget loops/roles/docs.test.mjs enforces: an overrun fails the check. */
export const ENFORCED = ["loop.md", "orchestrator.md"];

/** A role doc's bytes against its budget. */
export type DocSize = { name: string; bytes: number; budget: number | undefined; over: boolean };

/**
 * Each role doc in a folder (`*.md`, sorted): its bytes, its budget (undefined when it
 * has none) and whether it is over. Reads only.
 */
export function docSizes(dir: string, budgets: Record<string, number> = BUDGETS): DocSize[] {
  return readdirSync(dir)
    .filter((f: string) => f.endsWith(".md"))
    .sort()
    .map((name: string) => {
      const bytes = statSync(join(dir, name)).size;
      const budget = budgets[name];
      return { name, bytes, budget, over: budget !== undefined && bytes > budget };
    });
}

/**
 * The over-budget lines for the role docs in a folder: each doc over its budget, and
 * each doc with no budget at all. SHOWN is the folder's name in the lines. Reads only;
 * prints nothing.
 */
export function overBudget(dir: string, shown: string = dir): string[] {
  const over: string[] = [];
  for (const { name, bytes, budget, over: isOver } of docSizes(dir)) {
    if (budget === undefined) over.push(`${shown}/${name}: no budget (add one to loops/docs-budget.mjs)`);
    else if (isOver) over.push(`${shown}/${name}: ${bytes} B, over its ${budget} B`);
  }
  return over;
}

const isMain = (): boolean => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path, or one that is gone: not run as the script
    return false;
  }
};

/** git ARGS in REPO, its trimmed stdout; throws on a failure. */
const git = (repo: string, args: string[]): string =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/** A blob's size at REF (0 when the path is absent there). */
const sizeAt = (repo: string, ref: string, path: string): number => {
  try {
    git(repo, ["cat-file", "-e", `${ref}:${path}`]);
  } catch (e) {
    const why = String((e as { stderr?: unknown }).stderr ?? "").trim() || (e as Error).message;
    // Git's missing-path wording, inlined: a lone copy of this file is loaded from a temp folder.
    if (!/^fatal: path '.*' (does not exist in|exists on disk, but not in) '.*'$/m.test(why))
      console.error(`docs-budget: sizing ${path} at ${ref} failed: ${why.split("\n").at(-1)}`);
    return 0;
  }
  return Number(git(repo, ["cat-file", "-s", `${ref}:${path}`]));
};

/** The budgets at HEAD: its loops/docs-budget.ts's BUDGETS (an older HEAD's .mjs), else this script's. */
const budgetsAt = async (repo: string, head: string): Promise<Record<string, number>> => {
  const ext = ["ts", "mjs"].find((e) => sizeAt(repo, head, `loops/docs-budget.${e}`));
  if (!ext) return BUDGETS;
  const dir = mkdtempSync(join(tmpdir(), "risa-docs-budget-"));
  try {
    const file = join(dir, `docs-budget.${ext}`);
    writeFileSync(file, git(repo, ["show", `${head}:loops/docs-budget.${ext}`]));
    const mod = (await import(file)) as { BUDGETS?: Record<string, number> };
    return mod.BUDGETS && typeof mod.BUDGETS === "object" ? mod.BUDGETS : BUDGETS;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * The hook form's warning lines: HEAD's docs against the budgets, each over its
 * budget named as grown when HEAD grew it past the merge-base with TRUNK. Never a
 * failure: budgets warn (RISA-2885).
 */
async function landCheck(repo: string, trunk: string, head: string): Promise<string[]> {
  git(repo, ["rev-parse", "--verify", "--quiet", `${head}^{commit}`]);
  const base = git(repo, ["merge-base", trunk, head]);
  const budgets = await budgetsAt(repo, head);
  const atHead = git(repo, ["ls-tree", "--name-only", `${head}:loops/docs`])
    .split("\n")
    .filter((f) => f.endsWith(".md"));
  const lines: string[] = [];
  for (const name of atHead.sort()) {
    const path = `loops/docs/${name}`;
    const bytes = sizeAt(repo, head, path);
    const budget = budgets[name];
    if (budget === undefined) {
      lines.push(`${path}: ${bytes} B, no budget (a warning: add one to loops/docs-budget.mjs)`);
    } else if (bytes > budget) {
      const grown = bytes > sizeAt(repo, base, path);
      lines.push(
        `${path}: ${bytes} B, over its ${budget} B (a warning: the branch ${grown ? "grows" : "doesn't grow"} it)`,
      );
    }
  }
  return lines;
}

/** The hook form's arguments: land <trunk> --head <ref> --repo <dir>. */
const landArgs = (argv: string[]): { trunk: string; head: string; repo: string } | null => {
  const [, trunk, ...rest] = argv;
  const opts: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) opts[rest[i] ?? ""] = rest[i + 1] ?? "";
  const head = opts["--head"];
  const repo = opts["--repo"];
  if (!trunk || !head || !repo) return null;
  return { trunk, head, repo };
};

/** The script's two forms, from its arguments: the plain check, or the hook's `land`. */
export async function main(argv: string[]): Promise<void> {
  if (argv[0] === "land") {
    const args = landArgs(argv);
    if (!args) {
      console.error("usage: docs-budget.mjs land <trunk> --head <ref> --repo <dir>");
      return process.exit(2);
    }
    try {
      const lines = await landCheck(args.repo, args.trunk, args.head);
      for (const line of lines) console.log(line);
      if (!lines.length) console.log(`docs budget: ${args.head} grows no generic role doc past its budget`);
      return process.exit(0);
    } catch (e) {
      const err = e as { stderr?: string; message?: string };
      console.error(
        `docs budget: can't read ${args.head} against ${args.trunk} in ${args.repo}: ${(err.stderr || err.message || "").trim()}`,
      );
      return process.exit(2);
    }
  }
  const over = overBudget(DOCS, "loops/docs");
  const enforced = (line: string) => ENFORCED.some((name) => line.startsWith(`loops/docs/${name}:`));
  for (const line of over)
    console.log(`${line} (${enforced(line) ? "fails loops/roles/docs.test.mjs" : "a warning"})`);
  if (!over.length) console.log("docs budget: every generic role doc is within its budget");
  if (over.some(enforced)) process.exitCode = 1;
}

if (isMain()) await main(process.argv.slice(2));
