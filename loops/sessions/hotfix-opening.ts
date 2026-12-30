// The words a hotfix was opened with, as given, for its code review (RISA-4768). They lie in the git folder of
// the hotfix's own worktree: they go with it through a move or a repair, and are gone with it, so a new
// worktree under an old name starts with none.
//
// CLI (session.sh, by a hotfix's start that holds the name's claim): adds RISA_HOTFIX_OPENING to those of the
// worktree it runs in, before the launch, and prints `kept` when they weren't there; `back` takes them off
// again when the launch failed, which leaves nothing running.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { underLock } from "../shared/update-record.ts";

const AGAIN = "\n\nOpened again with:\n\n";

/** Where the words of the worktree at DIR lie, or null: none is there. Throws when git can't tell. */
function fileOf(dir: string): string | null {
  if (!existsSync(dir)) return null;
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--absolute-git-dir"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git can't read the worktree ${dir}: ${r.stderr || r.error?.message}`);
  const own = r.stdout.trim();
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

function write(file: string, words: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, words);
  renameSync(tmp, file);
}

/** The words the hotfix in the worktree at DIR was opened with, "" with none. */
export function openingIn(dir: string): string {
  const file = fileOf(dir);
  return file ? wordsIn(file) : "";
}

/** Adds WORDS to those the hotfix in the worktree at DIR was opened with, unless they are among them; whether it did. */
export function keepOpening(dir: string, words: string): boolean {
  if (!words) return false;
  const file = fileOf(dir);
  if (!file) throw new Error(`${dir} is no worktree of its own`);
  return underLock(file, () => {
    const had = wordsIn(file);
    if (had.split(AGAIN).includes(words)) return false;
    write(file, had ? `${had}${AGAIN}${words}` : words);
    return true;
  });
}

/** Takes WORDS, the last that keepOpening added at DIR, off again: the start they were for never ran. */
export function takeBackOpening(dir: string, words: string): void {
  const file = fileOf(dir);
  if (!file) return;
  underLock(file, () => {
    const had = wordsIn(file);
    if (had === words) rmSync(file);
    else if (had.endsWith(`${AGAIN}${words}`)) write(file, had.slice(0, -(AGAIN.length + words.length)));
  });
}

if (isMain(import.meta.url)) {
  const words = process.env.RISA_HOTFIX_OPENING ?? "";
  try {
    if (process.argv[2] === "back") takeBackOpening(process.cwd(), words);
    else if (keepOpening(process.cwd(), words)) console.log("kept");
  } catch (e) {
    console.error(`hotfix-opening: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  }
}
