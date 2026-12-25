// Whether a branch only moved a test file (RISA-3206): check-hook.sh keeps such a file's quarantined tests
// skipped, as a move fixes nothing.
//   node moved-only.ts <repo> <base> <file>     exit 0: FILE (a path at HEAD) was only moved since the
//                                               branch left BASE; 1: it changed too, was not moved, or
//                                               git can't say (the test then runs)
import { execFileSync } from "node:child_process";
import { posix } from "node:path";
import { isMain } from "../shared/is-main.mjs";

/** A quoted relative path, `..` and `.` alone too. */
const RELATIVE = /(["'`])(\.{1,2}(?:\/[^"'`\n]*)?)\1/g;
/** The file's own place read some other way: what it reaches from there can't be told from its text. */
const OWN_PLACE = /import\.meta\.(?:dirname|filename|url)|\b__(?:dirname|filename)\b/;
/** The one such read that names what it reaches, which RELATIVE resolves. */
const URL_OF_RELATIVE = /\bnew URL\(\s*(["'`])\.{1,2}(?:\/[^"'`\n]*)?\1\s*,\s*import\.meta\.url\s*,?\s*\)/g;

/** TEXT of FILE with each quoted relative path as the repo path it reaches, one MOVES names as its new one. */
const resolved = (text: string, file: string, moves: Map<string, string>) =>
  text.replace(RELATIVE, (_all, quote: string, path: string) => {
    const at = posix.normalize(posix.join(posix.dirname(file), path));
    return `${quote}${moves.get(at) ?? at}${quote}`;
  });

/** Whether WAS at OLD and NOW at FILE are one test, reaching the same files. MOVES: every rename, old path to new. */
export const sameTest = (
  was: { file: string; text: string },
  now: { file: string; text: string },
  moves: Map<string, string>,
) =>
  !OWN_PLACE.test(now.text.replace(URL_OF_RELATIVE, "")) &&
  resolved(was.text, was.file, moves) === resolved(now.text, now.file, new Map());

/** Whether REPO's HEAD only moved FILE since it left BASE. A failed git call throws. */
export function movedOnly(repo: string, base: string, file: string): boolean {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
  const fork = git("merge-base", base, "HEAD").trim();
  const names = git("diff", "-M", "--diff-filter=R", "--name-status", "-z", fork, "HEAD").split("\0");
  const moves = new Map<string, string>();
  for (let i = 0; i + 2 < names.length; i += 3) moves.set(names[i + 1]!, names[i + 2]!);
  const old = [...moves].find(([, to]) => to === file)?.[0];
  if (!old) return false;
  const [was, now] = [git("show", `${fork}:${old}`), git("show", `HEAD:${file}`)];
  return sameTest({ file: old, text: was }, { file, text: now }, moves);
}

if (isMain(import.meta.url)) {
  const [repo = "", base = "", file = ""] = process.argv.slice(2);
  process.exitCode = movedOnly(repo, base, file) ? 0 : 1;
}
