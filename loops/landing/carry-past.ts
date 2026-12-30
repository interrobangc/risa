// Which old reviews surely don't carry to a tip, told for all of them at once (RISA-5958). A standing
// topic keeps every review it ever had, and carry.ts asks git some twenty things of each: 199 of them took
// two minutes. Only a refusal is told here, one carryReport and testsRefusal would both give; any other
// review is theirs to judge.
import { execFileSync } from "node:child_process";
import { TEST_FILE } from "./carry-refusals.ts";
import { CONTEXT_MAP, CONTEXT_PAIRS, ciListPaths, driftSkipped, migrationsFolder } from "./ci-paths.ts";

/**
 * `diff-tree --stdin -z`'s OUT for the tree PAIRS, a line each as it was given them: the files that differ in
 * each. An answer starts with its own pair's line, looked for in turn: a file's name can't hold the id of the
 * tree that holds the file, so none is taken for one.
 */
function changedIn(pairs: string[], out: string): string[][] {
  let at = 0;
  return pairs.map((pair, i) => {
    if (!out.startsWith(pair, at)) throw new Error("git diff-tree's answer isn't in the order asked");
    at += pair.length;
    const next = pairs[i + 1];
    const files: string[] = [];
    while (at < out.length && !(next && out.startsWith(next, at))) {
      const end = out.indexOf("\0", at);
      if (end < 0) throw new Error("git diff-tree's answer ends midway");
      files.push(out.slice(at, end));
      at = end + 1;
    }
    return files;
  });
}

/**
 * Those of the reviewed commits TIPS whose review can't carry to HEAD, neither by carryReport nor by
 * testsRefusal, with DOCS and LISTS as they take them. Each is one of two:
 *   - a commit HEAD doesn't build on, or that isn't in REPO;
 *   - one TRUNK holds. The PR had no diff of its own there, so carry.ts's rule 2 refuses, but for a PR whose
 *     only code is the context pairs or a migration, which its exceptions may take. And a file
 *     differs since that is no docs, list, skipped file or test: so the code isn't the reviewed code,
 *     and more than tests changed.
 * Empty where git can't say: each is then judged by itself.
 */
export function surelyStale(
  repo: string,
  trunk: string,
  tips: string[],
  head: string,
  docs: string,
  lists: string[] = ciListPaths(),
): Set<string> {
  const run = (args: string[], input = ""): string =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      input,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 1 << 28,
    });
  try {
    const lines = (...args: string[]) => run(args).split("\n").filter(Boolean);
    const below = new Set(lines("rev-list", head));
    const own = new Set(lines("rev-list", head, "--not", trunk));
    const stale = new Set(tips.filter((tip) => !below.has(tip)));
    const landed = [...new Set(tips)].filter((tip) => below.has(tip) && !own.has(tip));
    if (!landed.length) return stale;

    const rule = new RegExp(docs);
    const aside = new Set([CONTEXT_MAP, ...lists]);
    const code = (file: string) => !rule.test(file) && !aside.has(file);
    const migrations = migrationsFolder();
    const excepted = (file: string) =>
      file === CONTEXT_PAIRS || (migrations !== "" && file.startsWith(`${migrations}/`));
    const mine = run(["diff", "--name-only", "--no-renames", "-z", `${trunk}...${head}`])
      .split("\0")
      .filter((file) => file && code(file));
    if (mine.length && mine.every(excepted)) return stale;

    const trees = run(
      ["cat-file", "--batch-check=%(objectname)"],
      [head, ...landed].map((sha) => `${sha}^{tree}\n`).join(""),
    )
      .split("\n")
      .filter(Boolean);
    const [now, ...were] = trees;
    if (were.length !== landed.length) throw new Error("git cat-file didn't name every tree");
    const pairs = were.map((tree) => `${tree} ${now}\n`);
    const changed = changedIn(
      pairs,
      run(["diff-tree", "--stdin", "-r", "--name-only", "--no-renames", "-z"], pairs.join("")),
    );
    const skipped = new Set(driftSkipped());
    const unseen = (file: string) => code(file) && !skipped.has(file) && !TEST_FILE.test(file);
    landed.forEach((tip, i) => {
      if (changed[i]!.some(unseen)) stale.add(tip);
    });
    return stale;
  } catch (e) {
    console.error(
      `land-skeptic: the old reviews are judged one by one, as git can't compare them at once: ${(e as Error).message.split("\n")[0]}`,
    );
    return new Set();
  }
}
