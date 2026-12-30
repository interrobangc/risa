// The main guard for an entry point (RISA-1048): `if (isMain(import.meta.url))`.
// Comparing import.meta.url with "file://" plus process.argv[1] misses a script
// run through a symlink (pnpm's node_modules/.bin and a project's node_modules
// link to the real .pnpm path, which import.meta.url names), so this compares the
// realpaths of both instead.
//
// headOf, gitMissingPath and isAncestor are here too: helpers small enough for every context's `.mjs` to load
// (a new module would be `.ts`, which a project's node_modules copy and the mailbox modules can't
// import).
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * True when the script node was started with is the module at `url`, through
 * any symlink; false when there is no script argument or it doesn't exist.
 * @param {string} url the module's import.meta.url
 * @param {string | undefined} [script] the script argument (process.argv[1])
 */
export function isMain(url, script = process.argv[1]) {
  if (!script) return false;
  try {
    return realpathSync(script) === realpathSync(fileURLToPath(url));
  } catch {
    // fallback: no script path, or one that is gone: not run as the script
    return false;
  }
}

/**
 * The first N characters of S, one fewer when the cut would fall inside a character of two code
 * units (an emoji): half of one is text Postgres refuses (RISA-3546).
 * @param {string} s @param {number} n
 */
export const headOf = (s, n) => (s.length <= n ? s : s.slice(0, n).replace(/[\ud800-\udbff]$/, ""));

/**
 * True when any line of git's STDERR says the rev doesn't hold the path: a normal absence for
 * `landed`, `sync-changelog` and `cross-gate`, never an unknown rev or any other failure.
 * @param {string} stderr
 */
export const gitMissingPath = (stderr) =>
  /^fatal: path '.*' (does not exist in|exists on disk, but not in) '.*'$/m.test(stderr);

/**
 * Whether commit A is an ancestor of B, or B itself, in REPO. Unknown commits: no.
 * @param {string} repo
 * @param {string | null} a
 * @param {string | null} b
 */
export const isAncestor = (repo, a, b) =>
  a !== null &&
  b !== null &&
  spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", a, b], { stdio: "ignore" }).status === 0;
