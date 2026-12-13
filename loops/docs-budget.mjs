// docs-budget.mjs: byte budgets for the generic role docs (loops/docs/). Each role's
// doc is the generic half of a split role; a project's additions take the rest of
// the role's budget (15 KB for most). Run as a script it prints a line for each doc over
// its budget: a warning (RISA-2885), except for a doc the tests enforce (ENFORCED,
// loops/prompts/doc.test.mjs), whose line names that test and exits 1 (RISA-3694); else
// exit 0. Imported (`risa/loops/docs-budget.mjs`) it only exports BUDGETS, ENFORCED and
// overBudget, so a project can check its role halves add up.
//   node loops/docs-budget.mjs
// As Risa's own docBudget hook (RISA-1692) it checks a branch's docs, not this
// checkout's: a warning line, naming the bytes and the budget, for each doc the branch
// grows past its budget (or a doc with none) and for a doc already over it that the
// branch didn't grow, exit 0 either way (RISA-2885); exit 2, with a line, when git
// can't read the refs. The budgets are the
// branch's own when its loops/docs-budget.ts (else .mjs) exports them (a branch may raise one).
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
  "hotfix.md": 3 * KB,
  "hub.md": 11 * KB + 220,
  "inbox.md": 2 * KB + 960,
  "loop.md": 3188,
  "machinery.md": 3169,
  "orchestration.md": 174,
  "orchestrator.md": 5371,
  "planner.md": 9 * KB + 646,
  "principles.md": 5 * KB + 605,
  "project-config.md": 3 * KB + 512,
  "recovery.md": 5 * KB + 690,
  "services.md": 2 * KB + 512,
  "ship.md": 2 * KB + 200,
  "slice-rules.md": 2 * KB + 256,
};

/** The docs whose budget loops/prompts/doc.test.mjs enforces: an overrun fails the check. */
export const ENFORCED = ["loop.md", "orchestrator.md"];

/**
 * Each role doc in a folder (`*.md`, sorted): its bytes, its budget (undefined when it
 * has none) and whether it is over. Reads only.
 * @param {string} dir the folder of role docs
 * @param {Record<string, number>} [budgets]
 * @returns {{ name: string, bytes: number, budget: number | undefined, over: boolean }[]}
 */
export function docSizes(dir, budgets = BUDGETS) {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((name) => {
      const bytes = statSync(join(dir, name)).size;
      const budget = budgets[name];
      return { name, bytes, budget, over: budget !== undefined && bytes > budget };
    });
}

/**
 * The over-budget lines for the role docs in a folder: each doc over its budget, and
 * each doc with no budget at all. Reads only; prints nothing.
 * @param {string} dir the folder of role docs
 * @param {string} [shown] the folder's name in the lines
 * @returns {string[]}
 */
export function overBudget(dir, shown = dir) {
  const over = [];
  for (const { name, bytes, budget, over: isOver } of docSizes(dir)) {
    if (budget === undefined) over.push(`${shown}/${name}: no budget (add one to loops/docs-budget.mjs)`);
    else if (isOver) over.push(`${shown}/${name}: ${bytes} B, over its ${budget} B`);
  }
  return over;
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

/** git ARGS in REPO, its trimmed stdout; throws on a failure. */
const git = (/** @type {string} */ repo, /** @type {string[]} */ args) =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A blob's size at REF (0 when the path is absent there). */
const sizeAt = (/** @type {string} */ repo, /** @type {string} */ ref, /** @type {string} */ path) => {
  try {
    git(repo, ["cat-file", "-e", `${ref}:${path}`]);
  } catch {
    return 0;
  }
  return Number(git(repo, ["cat-file", "-s", `${ref}:${path}`]));
};

/**
 * The budgets at HEAD: its loops/docs-budget.ts's BUDGETS when it has one (there the .mjs
 * is a door importing its neighbours, RISA-3795), else its loops/docs-budget.mjs's, else
 * this script's. The file is imported from a lone copy, so it must import only node: modules.
 */
const budgetsAt = async (/** @type {string} */ repo, /** @type {string} */ head) => {
  const ext = ["ts", "mjs"].find((e) => sizeAt(repo, head, `loops/docs-budget.${e}`));
  if (!ext) return BUDGETS;
  const dir = mkdtempSync(join(tmpdir(), "risa-docs-budget-"));
  try {
    const file = join(dir, `docs-budget.${ext}`);
    writeFileSync(file, git(repo, ["show", `${head}:loops/docs-budget.${ext}`]));
    const mod = await import(file);
    return mod.BUDGETS && typeof mod.BUDGETS === "object" ? mod.BUDGETS : BUDGETS;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/**
 * The hook form's warning lines: HEAD's docs against the budgets, each over its
 * budget named as grown when HEAD grew it past the merge-base with TRUNK. Never a
 * failure: budgets warn (RISA-2885).
 * @param {string} repo @param {string} trunk @param {string} head
 * @returns {Promise<string[]>}
 */
async function landCheck(repo, trunk, head) {
  git(repo, ["rev-parse", "--verify", "--quiet", `${head}^{commit}`]);
  const base = git(repo, ["merge-base", trunk, head]);
  const budgets = /** @type {Record<string, number>} */ (await budgetsAt(repo, head));
  const atHead = git(repo, ["ls-tree", "--name-only", `${head}:loops/docs`])
    .split("\n")
    .filter((f) => f.endsWith(".md"));
  const lines = [];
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
const landArgs = (/** @type {string[]} */ argv) => {
  const [, trunk, ...rest] = argv;
  const opts = /** @type {Record<string, string>} */ ({});
  for (let i = 0; i < rest.length; i += 2) opts[rest[i] ?? ""] = rest[i + 1] ?? "";
  const head = opts["--head"];
  const repo = opts["--repo"];
  if (!trunk || !head || !repo) return null;
  return { trunk, head, repo };
};

if (isMain() && process.argv[2] === "land") {
  const args = landArgs(process.argv.slice(2));
  if (!args) {
    console.error("usage: docs-budget.mjs land <trunk> --head <ref> --repo <dir>");
    process.exit(2);
  }
  try {
    const lines = await landCheck(args.repo, args.trunk, args.head);
    for (const line of lines) console.log(line);
    if (!lines.length) console.log(`docs budget: ${args.head} grows no generic role doc past its budget`);
    process.exit(0);
  } catch (e) {
    const err = /** @type {{ stderr?: string, message?: string }} */ (e);
    console.error(
      `docs budget: can't read ${args.head} against ${args.trunk} in ${args.repo}: ${(err.stderr || err.message || "").trim()}`,
    );
    process.exit(2);
  }
} else if (isMain()) {
  const over = overBudget(DOCS, "loops/docs");
  const enforced = (/** @type {string} */ line) =>
    ENFORCED.some((name) => line.startsWith(`loops/docs/${name}:`));
  for (const line of over)
    console.log(`${line} (${enforced(line) ? "fails loops/prompts/doc.test.mjs" : "a warning"})`);
  if (!over.length) console.log("docs budget: every generic role doc is within its budget");
  if (over.some(enforced)) process.exitCode = 1;
}
