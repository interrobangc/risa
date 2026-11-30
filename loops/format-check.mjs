// Risa's own format step (`pnpm format`, `pnpm format:check`): Prettier over the files git
// sees, tracked or untracked, less those git ignores, instead of over `.`.
//
// Why (RISA-1246): a worktree's store plan copies (`plans/<topic>-plan.md`, `-prd.md`,
// `-history.md`; backlog/plan-copy.mjs) are untracked and listed in the repo's
// `info/exclude`, which Prettier never reads: it takes `.gitignore` and `.prettierignore`
// only, and an `--ignore-path` resolves its patterns against the ignore file's own folder,
// so the common git dir's `info/exclude` can't be handed to it. `prettier --check .` then
// failed on a copy the orchestrator left unformatted, and `prettier --write .` rewrote it
// into an unsaved edit. Formatting each copy as the store writes it was the other choice;
// it misses a copy edited by hand after the pull, which this skips as well.
//
// `.prettierignore` still applies (Prettier honours it for named files), and
// `--ignore-unknown` drops the files Prettier has no parser for, as `.` did. Outside a git
// checkout it falls back to `.`.
//
//   node loops/format-check.mjs --check|--write
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The files git sees in DIR (tracked, or untracked and not ignored by `.gitignore`,
 * `info/exclude` or the global excludes), relative to DIR; null outside a git checkout.
 * @param {string} dir
 * @returns {string[] | null}
 */
export function formatTargets(dir) {
  let out;
  try {
    out = execFileSync("git", ["-C", dir, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
  // A tracked file deleted in the worktree is still listed: Prettier can't read it.
  return [...new Set(out.split("\0").filter(Boolean))].filter((f) => existsSync(join(dir, f)));
}

/**
 * Runs Prettier in MODE over DIR's format targets; its exit code.
 * @param {"--check" | "--write"} mode
 * @param {string} [dir]
 */
export function runFormat(mode, dir = process.cwd()) {
  const prettier = createRequire(import.meta.url).resolve("prettier/bin/prettier.cjs");
  const files = formatTargets(dir);
  if (files && !files.length) return 0;
  const res = spawnSync(process.execPath, [prettier, mode, "--ignore-unknown", ...(files ?? ["."])], {
    cwd: dir,
    stdio: "inherit",
  });
  return res.status ?? 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode !== "--check" && mode !== "--write") {
    console.error("usage: node loops/format-check.mjs --check|--write");
    process.exit(2);
  }
  process.exit(runFormat(mode));
}
