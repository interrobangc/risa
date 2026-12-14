// The migration clash check (RISA-1771): a branch's new migration must take a number
// above every one the trunk has, so two topics never land the same number. Land runs
// it in its last gate before the merge; it refuses, never renumbers.
//
//   - migrationClash({ trunk, added }): file names in (the trunk's migrations folder,
//     the ones a branch adds there), { clashes: [{ name, why }], next } out. Pure. A
//     migration is a `.sql` name starting with digits and `-` or `_` (`001-x.sql`,
//     drizzle's `0000_x.sql`); any other name is ignored. A clash is an added number
//     already on the trunk or not above its highest. `next`: the trunk's highest plus
//     one, zero-padded to that number's width (none: 1, padded to 3).
//
// CLI: node landing/land-migrations.ts <repo> <base-ref> <branch> [<dir>]
//   <dir> (from the repo's root): unset, the repo's `paths.migrations`, else
//   db/migrations. Lists the base's files directly in it and the ones the branch adds
//   there (never a subfolder's: drizzle's meta/), prints one line per clash and `next
//   free number: <n>`, exits 1 on a clash, else 0 (the folder on neither side too).
import { spawnSync } from "node:child_process";
import { configIn, loadConfigOrExit } from "../config/config.mjs";
import { isMain } from "../shared/is-main.mjs";

/** The folder a project's migrations live in when its config names none. */
export const DEFAULT_MIGRATIONS = "db/migrations";

const MIGRATION = /^(\d+)[-_].*\.sql$/;

/** A migration name's digits, or null for any other name. */
const digitsOf = (name: string) => name.match(MIGRATION)?.[1] ?? null;

/** Whether NAME (a file name, no folder) is a migration by migrationClash's rule. */
export const isMigration = (name: string): boolean => MIGRATION.test(name);

export function migrationClash({ trunk, added }: { trunk: string[]; added: string[] }): {
  clashes: { name: string; why: string }[];
  next: string;
} {
  const taken = new Set<number>();
  let highest = -1;
  let width = 3;
  for (const name of trunk) {
    const digits = digitsOf(name);
    if (digits === null) continue;
    const n = Number(digits);
    taken.add(n);
    if (n > highest) [highest, width] = [n, digits.length];
  }
  const next = String(highest + 1 > 0 ? highest + 1 : 1).padStart(width, "0");
  const clashes: { name: string; why: string }[] = [];
  for (const name of added) {
    const digits = digitsOf(name);
    if (digits === null) continue;
    const n = Number(digits);
    if (taken.has(n)) clashes.push({ name, why: `number ${digits} is already on the trunk` });
    else if (n < highest) clashes.push({ name, why: `number ${digits} is below the trunk's highest` });
  }
  return { clashes, next };
}

/** git in REPO: its stdout, or throws with its stderr. */
function git(repo: string, args: string[]) {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${(r.stderr || "").trim()}`);
  return r.stdout;
}

const lines = (text: string) => text.split("\n").filter(Boolean);

/** The check on a repo: the lines to print and the exit code. */
export function checkBranch({
  repo,
  base,
  branch,
  dir,
}: {
  repo: string;
  base: string;
  branch: string;
  dir: string;
}): { lines: string[]; code: number } {
  const folder = dir.replace(/\/+$/, "");
  const own = (paths: string[]) =>
    paths.map((p) => p.slice(folder.length + 1)).filter((name) => !name.includes("/"));
  const trunk = own(lines(git(repo, ["ls-tree", "--name-only", base, "--", `${folder}/`])));
  const added = own(
    lines(git(repo, ["diff", "--diff-filter=A", "--name-only", `${base}...${branch}`, "--", `${folder}/`])),
  );
  const { clashes, next } = migrationClash({ trunk, added });
  if (!clashes.length) return { lines: [], code: 0 };
  return {
    lines: [
      ...clashes.map((c) => `migration clash: ${folder}/${c.name}: ${c.why}`),
      `next free number: ${next}`,
    ],
    code: 1,
  };
}

function main(argv: string[]) {
  const [repo, base, branch, given] = argv;
  if (!repo || !base || !branch) {
    process.stderr.write("usage: node landing/land-migrations.ts <repo> <base-ref> <branch> [<dir>]\n");
    return 2;
  }
  let dir = given;
  if (!dir) {
    const file = configIn(repo);
    dir =
      (file && loadConfigOrExit("land-migrations", { path: file })!.config.paths?.migrations) ||
      DEFAULT_MIGRATIONS;
  }
  const out = checkBranch({ repo, base, branch, dir });
  for (const line of out.lines) process.stdout.write(`${line}\n`);
  return out.code;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
