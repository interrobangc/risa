// The words a hotfix was opened with, as given, for its code review (RISA-4768). They lie in the git folder of
// the hotfix's own worktree: they go with it through a move or a repair, and are gone with it, so a new
// worktree under an old name starts with none.
//
// CLI (session.sh, by a hotfix's start that holds the name's claim, before it launches anything): adds
// RISA_HOTFIX_OPENING to those of the worktree it runs in.
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { underLock } from "../shared/update-record.ts";

const AGAIN = "\n\nOpened again with:\n\n";

/** Where the words of the worktree at DIR lie, or null: none is there. */
function fileOf(dir: string): string | null {
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--absolute-git-dir"], { encoding: "utf8" });
  const own = r.status === 0 ? r.stdout.trim() : "";
  // A folder that is no worktree of its own answers with the git folder of the checkout around it.
  return basename(dirname(own)) === "worktrees" ? join(own, "risa-opening") : null;
}

function wordsIn(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw e;
  }
}

/** The words the hotfix in the worktree at DIR was opened with, "" with none. */
export function openingIn(dir: string): string {
  const file = fileOf(dir);
  return file ? wordsIn(file) : "";
}

/** Adds WORDS to those the hotfix in the worktree at DIR was opened with, unless they are among them. */
export function keepOpening(dir: string, words: string): void {
  if (!words) return;
  const file = fileOf(dir);
  if (!file) throw new Error(`${dir} is no worktree of its own`);
  underLock(file, () => {
    const had = wordsIn(file);
    if (had.split(AGAIN).includes(words)) return;
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, had ? `${had}${AGAIN}${words}` : words);
    renameSync(tmp, file);
  });
}

const run = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path to resolve: not run as the script
    return false;
  }
};
if (run()) {
  try {
    keepOpening(process.cwd(), process.env.RISA_HOTFIX_OPENING ?? "");
  } catch (e) {
    console.error(`hotfix-opening: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  }
}
