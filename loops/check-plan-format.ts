// The store's plan copies, formatted before a check's own steps (check-hook.sh), so a
// project's unchanged `prettier --check .` passes them (RISA-1343).
//
// Why: a worktree's store plan copies (`plans/<topic>-plan.md`, `-prd.md`,
// `-history.md`; loops/planning/plan-copy.ts) are untracked and listed in the common git dir's
// `info/exclude`, which Prettier never reads (checks/format-check.ts says why it can't be handed
// one). Risa's own format step lists git's files instead (checks/format-check.ts, RISA-1246),
// but a project whose check runs `prettier --check .` (Caretook) failed a hand-off on a
// copy it doesn't own, once its _Status_ table held a SHA wider than its column.
//
// The other ways were worse: a `.prettierignore` entry is an edit to the project's tracked
// file (Prettier reads it, and `.gitignore`, from the folder it runs in only); moving the
// copies aside for the check loses them to a killed check, and hides them from a reader
// meanwhile; formatting as the store writes or pulls a copy misses one edited by hand
// after. So the check formats each copy Prettier would check (not one the project's own
// ignore files skip) with the project's Prettier and its config, through plan-copy's
// `reformat`: a saved copy's base records the formatted blob beside the store's, so the
// format is no unsaved edit (RISA-1348), and the store keeps its own text.
//
// No Prettier (neither the project's nor Risa's): nothing to do, as nothing would fail.
//
//   node loops/check-plan-format.ts <worktree> <paths.plans>
//   → a line per copy it formatted; exit 0 (1 only on a fault it couldn't get past)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import "./config/config-or-exit.ts";
import { PLAN_KINDS, reformat } from "./planning/door.ts";
import { isMain } from "./shared/is-main.mjs";
import { loadPrettier } from "./shared/prettier.ts";
import type { Prettier } from "./shared/prettier.ts";

const git = (dir: string, args: string[]) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

/**
 * The files under PLANS (relative to DIR) that the common git dir's info/exclude keeps
 * from git: the store's plan copies.
 */
export function excludedCopies(dir: string, plans: string): string[] {
  const common = resolve(dir, git(dir, ["rev-parse", "--git-common-dir"]).trim());
  const out = git(dir, [
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    `--exclude-from=${join(common, "info", "exclude")}`,
    "--",
    plans,
  ]);
  return out.split("\0").filter((f: string) => f.endsWith(".md"));
}

/** How often a copy that changes as it is formatted is formatted again. */
const TRIES = 5;

/**
 * Formats DIR's excluded plan copies under PLANS that Prettier would check and fail.
 * @param dir the worktree's top
 * @param plans the config's paths.plans
 * @param opts a Prettier (tests); default the project's, else Risa's
 * @returns the copies formatted, relative to DIR
 */
export async function formatPlanCopies(
  dir: string,
  plans: string,
  { prettier }: { prettier?: Prettier } = {},
): Promise<string[]> {
  let files;
  try {
    files = excludedCopies(dir, plans);
  } catch {
    // fallback: not a git checkout: it has no excluded copies to format
    return [];
  }
  if (!files.length) return [];
  const p = prettier ?? (await loadPrettier(dir));
  if (!p) return [];
  const ignorePath = [join(dir, ".gitignore"), join(dir, ".prettierignore")];
  const done = [];
  for (const rel of files) {
    const file = join(dir, rel);
    const info = await p.getFileInfo(file, { ignorePath });
    if (info.ignored || !info.inferredParser) continue;
    const options = (await p.resolveConfig(file)) ?? {};
    const name = rel.slice(rel.lastIndexOf("/") + 1, -".md".length);
    const kind = PLAN_KINDS.find((k) => name.endsWith(`-${k}`));
    const topic = kind ? name.slice(0, -kind.length - 1) : "";
    const inPlans = rel.slice(0, rel.lastIndexOf("/")) === plans.replace(/\/+$/, "");
    if (!kind || !topic || !inPlans) continue;
    // Again where the copy changed meanwhile: what a pull brought is formatted as it is, never written over.
    for (let wrote = false, left = TRIES; !wrote; left--) {
      if (!left) throw new Error(`${rel} kept changing as it was formatted`);
      const before = readFileSync(file, "utf8");
      const text = await p.format(before, { ...options, filepath: file });
      if (text === before) break;
      wrote = reformat({ paths: { plans } }, dir, topic, kind, { before, text });
      if (wrote) done.push(rel);
    }
  }
  return done;
}

if (isMain(import.meta.url)) {
  const [dir, plans] = process.argv.slice(2);
  if (!dir || !plans) {
    console.error("usage: node loops/check-plan-format.ts <worktree> <paths.plans>");
    process.exit(2);
  }
  try {
    for (const rel of await formatPlanCopies(dir, plans))
      console.log(
        `Formatted the store's plan copy ${rel} for the check (git excludes it; Prettier doesn't).`,
      );
  } catch (e) {
    console.error(`The store's plan copies couldn't be formatted: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
