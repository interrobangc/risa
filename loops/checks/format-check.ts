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
// `--write` repeats until a `--check` over the same files passes, at most 3 write passes
// (RISA-1355): Prettier 3's `--write` isn't idempotent on some input (a JSDoc type cast
// around a parenthesised expression, `/** @type {number} */ (s.retryAt - now) / 1000`,
// flips between two forms each pass), so one pass could leave a file `--check` refuses.
// Still unsettled after 3, it names the unstable state and fails.
//
// Given files, it formats just those, in the cwd, instead of git's list (RISA-2449): landing's
// context gate checks the context map's format so a tier-none map landing can't merge an
// unformatted map.
//
//   node loops/checks/format-check.ts --check|--write [<file>...]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";

/**
 * The files git sees in DIR (tracked, or untracked and not ignored by `.gitignore`,
 * `info/exclude` or the global excludes), relative to DIR; null outside a git checkout.
 */
export function formatTargets(dir: string): string[] | null {
  let out: string;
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

/** Write passes `--write` makes before it calls the format unstable (RISA-1355). */
export const MAX_WRITE_PASSES = 3;

export const UNSTABLE_MESSAGE = `prettier --write did not settle after ${MAX_WRITE_PASSES} passes: a non-idempotent format; rewrite the expression, e.g. drop the cast around a parenthesised expression`;

/** The formatter `runFormat` calls (tests stub it). */
export type Formatter = (
  mode: "--check" | "--write",
  targets: string[],
  dir: string,
  quiet?: boolean,
) => number;

/**
 * Runs Prettier in MODE over TARGETS in DIR; its exit code. QUIET silences its output.
 */
export function prettierFormat(
  mode: "--check" | "--write",
  targets: string[],
  dir: string,
  quiet = false,
): number {
  const prettier = createRequire(import.meta.url).resolve("prettier/bin/prettier.cjs");
  const args = [prettier, mode, "--ignore-unknown", ...(quiet ? ["--log-level=silent"] : []), ...targets];
  const res = spawnSync(process.execPath, args, { cwd: dir, stdio: quiet ? "ignore" : "inherit" });
  return res.status ?? 1;
}

/**
 * Runs Prettier in MODE over DIR's format targets, or over FILES when given (RISA-2449); its
 * exit code. `--write` repeats while a quiet `--check` still fails, at most MAX_WRITE_PASSES
 * passes (RISA-1355). `format` is the formatter (tests stub it).
 */
export function runFormat(
  mode: "--check" | "--write",
  dir: string = process.cwd(),
  format: Formatter = prettierFormat,
  files: string[] = [],
): number {
  const listed = files.length ? files : formatTargets(dir);
  if (listed && !listed.length) return 0;
  const targets = listed ?? ["."];
  if (mode === "--check") return format("--check", targets, dir);
  for (let pass = 1; pass <= MAX_WRITE_PASSES; pass++) {
    const status = format("--write", targets, dir);
    if (status !== 0) return status;
    if (format("--check", targets, dir, true) === 0) return 0;
  }
  console.error(UNSTABLE_MESSAGE);
  return 1;
}

if (isMain(import.meta.url)) {
  const mode = process.argv[2];
  if (mode !== "--check" && mode !== "--write") {
    console.error("usage: node loops/checks/format-check.ts --check|--write [<file>...]");
    process.exit(2);
  }
  process.exit(runFormat(mode, process.cwd(), prettierFormat, process.argv.slice(3)));
}
