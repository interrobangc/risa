// Whether a review of an older head still holds on the current one: Codex's clean verdict (carried,
// carry-refusals.ts) and the code review's go (land-skeptic.ts).
//
// A clean verdict on an older head carries forward to the head (carried,
// carry-refusals.ts; it needs the repository, so only with --repo and --trunk) when all
// three hold, even while Codex is reviewing the new head, or is out of credits
// or without an environment (RISA-3894):
//   1. every commit since the reviewed head is a plain merge of dev: no
//      conflict resolved (but CHANGELOG.md's Unreleased lines rebuilt as
//      sync-changelog.ts does), nothing added, no new work by the branch; with
//      --docs, or a commit of the branch's own changing only docs files;
//   2. the PR's own diff against dev is the same as the reviewed one (patch id;
//      with --docs, over the files that aren't docs); after plain merges, its
//      diff taken with no context (-U0) is enough: a merge only shifting the
//      context lines beside a reviewed hunk keeps the go (RISA-2947);
//   3. the dev changes that came in touch none of the files the PR touches
//      (with --docs, none of its files that aren't docs).
// loops/checks/context-pairs.json is the exception to 1-3 where the head's copy
// differs from the reviewed one only in its pairs' counts (no pair added or
// removed), or is the reviewed one's change and the trunk's added up, a pair added or
// removed included (pairs-merge.ts, RISA-4819): `pnpm contexts` judges those, so it
// carries, named (RISA-3672).
// A merge that only gave the branch's own migration the next number, its SQL the same
// bytes, is the other (renumbered.ts, RISA-4659): the migration's files leave 2 and 3, and the
// line names both numbers; a code file of the PR that names the old number still refuses.
// Incoming code in another file that changes what the PR's code means is left
// to the check gate. With --docs=<regex> (land.sh passes landing-lib.sh's docs_re:
// Markdown), it also carries when the head builds on the reviewed commit and
// every file changed since matches it: a Status commit after the approval
// (docsRefusal). With --docs, a commit changing only ci/test-times.json (a
// durations refresh) carries like docs too (RISA-2427), and so does one changing
// docs/context-map.json, a merge's conflict there resolved included (RISA-2711),
// when the trunk has one (mapOn: only Risa's own, RISA-2763).
// It carries too when the head builds on the reviewed commit and every file
// changed since is a test file (*.test.mjs) the reviewed diff already touched,
// or docs: a test fix after the approval, named in the line (testsRefusal,
// RISA-4051); any other file, or a test file new to the diff, still needs a review.
// Otherwise it is stale
// (or waiting) as before.
import { execFileSync } from "node:child_process";
import {
  CONTEXT_MAP,
  CONTEXT_PAIRS,
  ciListPaths,
  driftSkipped,
  mapOn,
  migrationsFolder,
} from "./ci-paths.ts";
import { pairsAddUp } from "./pairs-merge.ts";
import { type Rename, numberOf, renumbered } from "./renumbered.ts";
import { rebuildChangelog } from "./sync-changelog.ts";

/** carryCheck's answer. */
export type CarryReport = {
  why: string | null;
  merges: number;
  docs: number;
  lists: string[];
  map: boolean;
  pairs: boolean;
  context: boolean;
  renames: Rename[];
};

/** A carried line's words for the migrations a trunk merge renumbered (RISA-4659). */
export const renamesTook = (renames: Rename[]): string =>
  `a renumbered migration (${renames.map((r) => `${r.from} to ${r.to}`).join(", ")})`;

/** A CONTEXT_PAIRS text without its counts, or null when it isn't one. */
function pairsShape(text: string): string | null {
  try {
    const { allowed, ...rest } = JSON.parse(text);
    if (!allowed || !Object.values(allowed as object).every(Number.isInteger)) return null;
    return JSON.stringify([rest, Object.keys(allowed)]);
  } catch {
    // fallback: not the list's JSON (conflict markers, or no file), so more than counts differ
    return null;
  }
}

/** A commit, short. */
export const short = (sha: string | null | undefined): string => (sha ? sha.slice(0, 7) : "none");

/**
 * Why a clean verdict on reviewedSha does not carry to headSha, or null when
 * it does (the three rules in the header). repo is a checkout that has both
 * commits; trunk is dev's ref there. Anything git can't answer is a refusal.
 * With docs (a RegExp source), commits of the branch's own that change only
 * files matching it pass rule 1 too, and rules 2 and 3 read only the files
 * that don't match it (carryCheck says which kinds of commit it saw).
 * With overlap, rule 3 is waived: trunk may have changed the PR's own files, so
 * long as rules 1 and 2 hold (plain merges, the PR's diff the same patch). The
 * code skeptic's go carries so across land's sync at the queue head (RISA-2606);
 * Codex's verdict keeps rule 3.
 * Where those refuse, a head whose tree is the reviewed one's but for docs and the files
 * sync's drift test skips (SKIPPED: driftSkipped; a CI list only in a copy taken from the
 * trunk) still carries, whatever its commits: the topic's own landing merge and backlog commits brought
 * in, or a hand merge changing nothing (RISA-3065).
 */
export function carryRefusal(
  repo: string,
  trunk: string,
  reviewedSha: string,
  headSha: string,
  docs: string,
  { overlap = false, lists, skipped }: { overlap?: boolean; lists?: string[]; skipped?: string[] } = {},
): string | null {
  return carryReport(repo, trunk, reviewedSha, headSha, docs, { overlap, lists, skipped }).why;
}

/**
 * carryRefusal's whole answer, { why, merges, docs, lists, map } (carryCheck), for a
 * caller naming what the carry took (land-skeptic.ts's codeGo).
 */
export function carryReport(
  repo: string,
  trunk: string,
  reviewedSha: string,
  headSha: string,
  docs: string,
  { overlap = false, lists, skipped }: { overlap?: boolean; lists?: string[]; skipped?: string[] } = {},
): CarryReport {
  return carryCheck(repo, trunk, reviewedSha, headSha, docs, overlap, lists, skipped);
}

/**
 * A merge's tree as sync-changelog.ts leaves it: merge-tree's, with
 * CHANGELOG.md rebuilt (rebuildChangelog) when that is the only file that
 * differs. True when the merge commit's tree is merge-tree's, or is that; a CI
 * list (takenFrom) may differ from merge-tree's where the merge took theirs' copy, and so may the context
 * map (FREE: CONTEXT_MAP when docs cover it) in any copy: `pnpm check` judges its merge.
 * A file CODE says isn't code (the docs rule) may differ too, CHANGELOG.md apart (its
 * rebuild below): a conflict resolved only in docs is plain (RISA-3308); one resolved
 * in a code file still isn't. So may CONTEXT_PAIRS, where it differs from each side's
 * only in counts (countsOnly) or is both sides' changes added up (addedUp). So may the files SETTLED names, asked only when a file differs:
 * a renumbered migration's (renumbered.ts).
 */
function plainMerge(
  git: (...args: string[]) => string,
  run: (args: string[], input?: string) => string,
  sha: string,
  ours: string,
  theirs: string,
  lists: Set<string>,
  free: Set<string>,
  code: (file: string) => boolean,
  countsOnly: (from: string, to: string) => boolean,
  addedUp: (ours: string, theirs: string, sha: string) => boolean,
  settled: (files: string[]) => Set<string>,
): boolean {
  let tree: string;
  try {
    tree = git("merge-tree", "--write-tree", ours, theirs).split("\n")[0] ?? "";
  } catch (e) {
    // A conflict (exit 1): the tree with conflict markers is still the first line.
    tree = String((e as { stdout?: unknown }).stdout ?? "").split("\n")[0] ?? "";
    if (!/^[0-9a-f]{40,}$/.test(tree)) return false;
  }
  const mine = git("rev-parse", `${sha}^{tree}`);
  if (tree === mine) return true;
  const blob = (rev: string, file: string): string => {
    try {
      return git("rev-parse", "-q", "--verify", `${rev}:${file}`);
    } catch {
      // fallback: no such object at this rev
      return "";
    }
  };
  let differ = run(["diff", "--name-only", "--no-renames", "-z", tree, mine])
    .split("\0")
    .filter(
      (file: string) =>
        file &&
        (code(file) || file === CHANGELOG) &&
        !free.has(file) &&
        !(
          file === CONTEXT_PAIRS &&
          ((countsOnly(ours, sha) && countsOnly(theirs, sha)) || addedUp(ours, theirs, sha))
        ) &&
        !(lists.has(file) && blob(sha, file) === blob(theirs, file)),
    );
  if (!differ.length) return true;
  const others = settled(differ);
  differ = differ.filter((file) => !others.has(file));
  if (!differ.length) return true;
  if (differ.length !== 1 || differ[0] !== CHANGELOG) return false;
  const show = (rev: string): string => {
    try {
      return run(["show", `${rev}:${CHANGELOG}`]);
    } catch {
      // fallback: no such object at this rev
      return "";
    }
  };
  const branch = show(ours);
  const trunkText = show(theirs);
  if (!branch || !trunkText) return false;
  const rebuilt = rebuildChangelog({ branch, trunk: trunkText, base: show(git("merge-base", ours, theirs)) });
  return rebuilt !== null && rebuilt === show(sha);
}

const CHANGELOG = "CHANGELOG.md";

/** A failed git call's own words: its stderr's first line, else the error's message's. */
function gitError(err: unknown): string {
  const e = err as { stderr?: unknown; message?: string } | null;
  const text = String(e?.stderr ?? "").trim() || String(e?.message ?? err).trim();
  return text.split("\n")[0] ?? "";
}

/**
 * carryRefusal's answer, { why, merges, docs, lists, map, context }: why is the refusal or null;
 * merges and docs count the plain trunk merges and docs-only commits since; lists
 * names the CI lists (LISTS: ciListPaths) taken from the trunk since; pairs is whether
 * CONTEXT_PAIRS, a file of the PR's, carried on counts alone; map is whether a
 * commit since (a merge's own side or the branch's) changed CONTEXT_MAP. A commit's
 * list counts as taken when its copy is one the trunk had since the commit's
 * merge base with it (trunk-drift.ts's listTaken); a list the branch edited itself
 * is code. context is whether rule 2 held only on the zero-context diff: a clean
 * sync merge shifted the hunks' context lines, the branch's +/- lines the reviewed ones.
 * Rule 2 leaves out a file the trunk took in exactly its reviewed content (the trunk
 * made the branch's change too); with none left, the head's code is the reviewed code.
 * renames are the branch's migrations a merge renumbered (renumbered.ts, in the folder
 * MIGRATIONS; "" for none), from the reviewed name to the head's.
 */
export function carryCheck(
  repo: string,
  trunk: string,
  reviewedSha: string,
  headSha: string,
  docs: string | null | undefined,
  overlap = false,
  lists: string[] = ciListPaths(),
  skipped: string[] = driftSkipped(),
  migrations: string = migrationsFolder(),
): CarryReport {
  const run = (args: string[], input?: string): string =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      input,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 1 << 28,
    });
  const git = (...args: string[]): string => run(args).trim();
  const ok = (...args: string[]): boolean => {
    try {
      run(args);
      return true;
    } catch {
      // fallback: a probe; false is its normal answer
      return false;
    }
  };
  const counts = {
    merges: 0,
    docs: 0,
    lists: [] as string[],
    map: false,
    pairs: false,
    context: false,
    renames: [] as Rename[],
  };
  // Set once both commits are known and the head builds on the reviewed one.
  let sameCode = (): boolean => false;
  // Whether the head's code is the reviewed code; git's error, when it couldn't compare,
  // goes into the refusal that then stands (RISA-3115).
  let carryError = "";
  const carries = () => {
    try {
      return sameCode();
    } catch (err) {
      carryError = gitError(err);
      return false;
    }
  };
  const refuse = (why: string | null): CarryReport => ({
    why:
      why && carries()
        ? null
        : why && carryError
          ? `${why} (git couldn't check for the reviewed code: ${carryError})`
          : why,
    ...counts,
    lists: [...new Set(counts.lists)],
  });
  const listSet = new Set(lists);
  const blob = (rev: string, file: string): string =>
    ok("cat-file", "-e", `${rev}:${file}`) ? git("rev-parse", `${rev}:${file}`) : "";
  /** FILE at SHA is a CI list in a copy the trunk had since their merge base. */
  const taken = (sha: string, file: string): boolean => {
    if (!listSet.has(file)) return false;
    const mine = blob(sha, file);
    const base = git("merge-base", sha, trunk);
    if (mine === blob(base, file)) return true;
    return git("rev-list", `${base}..${trunk}`, "--", file)
      .split("\n")
      .filter(Boolean)
      .some((c: string) => blob(c, file) === mine);
  };
  /** CONTEXT_PAIRS differs between the two commits, and only in its counts. */
  const countsOnly = (from: string, to: string): boolean => {
    if (blob(from, CONTEXT_PAIRS) === blob(to, CONTEXT_PAIRS)) return false;
    const [was, now] = [from, to].map((rev) =>
      blob(rev, CONTEXT_PAIRS) ? pairsShape(git("show", `${rev}:${CONTEXT_PAIRS}`)) : null,
    );
    return was !== null && was === now;
  };
  /** CONTEXT_PAIRS at SHA is OURS's with what THEIRS changed since their merge base added up (pairs-merge.ts). */
  const addedUp = (ours: string, theirs: string, sha: string): boolean => {
    const text = (rev: string) => (blob(rev, CONTEXT_PAIRS) ? run(["show", `${rev}:${CONTEXT_PAIRS}`]) : "");
    const base = git("merge-base", ours, theirs);
    return pairsAddUp({ branch: text(ours), trunk: text(theirs), base: text(base) }, text(sha));
  };
  const some = (files: string[]): string =>
    `${files[0]}${files.length > 1 ? ` and ${files.length - 1} more` : ""}`;
  try {
    const rule = docs ? new RegExp(docs) : null;
    const mapped = mapOn(repo, trunk);
    const code = (file: string): boolean => !rule?.test(file) || (file === CONTEXT_MAP && !mapped);
    const free = new Set<string>(mapped && rule?.test(CONTEXT_MAP) ? [CONTEXT_MAP] : []);
    const noteMap = (files: string[]) => {
      if (free.size && files.includes(CONTEXT_MAP)) counts.map = true;
    };
    // A file of the PR's own diff at TIP that is code: not docs, nor a CI list taken from the trunk.
    const ownCode = (tip: string) => (file: string) => code(file) && !taken(tip, file);
    for (const rev of [reviewedSha, headSha, trunk])
      if (!ok("cat-file", "-e", `${rev}^{commit}`))
        return refuse(`${rev === trunk ? rev : short(rev)} isn't in this checkout`);
    if (!ok("merge-base", "--is-ancestor", reviewedSha, headSha))
      return refuse(`the head doesn't build on ${short(reviewedSha)}`);
    const names = (from: string, to: string): string[] =>
      run(["diff", "--name-only", "--no-renames", "-z", from, to]).split("\0").filter(Boolean);

    // Last of all, a head whose code is the reviewed code carries: only docs and files sync's
    // drift test skips (the backlog's; a CI list in the trunk's copy) differ, as after the
    // topic's own landing merge and backlog commits, or a hand merge with an empty diff
    // (RISA-3065).
    sameCode = () => {
      if (reviewedSha === headSha) return false;
      const skip = new Set(skipped);
      const changed = names(reviewedSha, headSha);
      const reviewed = (file: string) =>
        !code(file) || (skip.has(file) && (!listSet.has(file) || taken(headSha, file)));
      if (!changed.every(reviewed)) return false;
      // The trunk side merged in since the review must hold no code either, as sync's drift
      // test asks of it: a merge resolving a conflict back to the reviewed side drops the
      // trunk's code, though the head's tree is the reviewed one's.
      const trunkWas = git("merge-base", reviewedSha, trunk);
      const trunkNow = git("merge-base", headSha, trunk);
      if (!names(trunkWas, trunkNow).every((file) => !code(file) || skip.has(file))) return false;
      Object.assign(counts, {
        merges: 0,
        docs: 0,
        lists: changed.filter((file) => listSet.has(file)),
        map: false,
        pairs: false,
        context: false,
        renames: [],
      });
      noteMap(changed);
      return true;
    };

    // The migration files a merge's renumbering settled, and the numbers it left.
    const settledFiles = new Set<string>();
    const leftNumbers = new Set<string>();
    const settle = (sha: string, ours: string, theirs: string) => (files: string[]) => {
      if (!migrations || !files.some((f) => f.startsWith(`${migrations}/`))) return new Set<string>();
      const moved = renumbered({ run, folder: migrations, ours, theirs, merge: sha });
      if (!moved) return new Set<string>();
      for (const file of moved.files) settledFiles.add(file);
      for (const { from, to } of moved.renames)
        if (numberOf(from) !== numberOf(to)) leftNumbers.add(numberOf(from));
      // The walk goes newest merge first: an older merge's new name is a later one's old name.
      const later = new Map(counts.renames.map((r) => [r.from, r.to]));
      counts.renames = moved.renames.map(({ from, to }) => ({ from, to: later.get(to) ?? to }));
      return new Set(moved.files);
    };

    // 1. Only plain merges of dev since the review (and, with docs, docs commits).
    const since = git("rev-list", "--parents", `${reviewedSha}..${headSha}`, "--not", trunk)
      .split("\n")
      .filter(Boolean)
      .map((line: string) => line.split(" ") as string[]);
    if (!since.length) return refuse("no commits of the branch's own since the review");
    for (const [sha = "", ...parents] of since) {
      if ((rule || listSet.size) && parents.length === 1) {
        const changed = names(parents[0] as string, sha as string);
        const other = changed.filter(code).filter((file) => !taken(sha, file));
        if (other.length)
          return refuse(
            `${short(sha)} isn't a merge of ${trunk}${rule ? `, and changes ${some(other)}, not only docs` : ""}`,
          );
        counts.lists.push(...changed.filter((file) => listSet.has(file)));
        noteMap(changed);
        counts.docs++;
        continue;
      }
      const [first = "", second = ""] = parents;
      if (parents.length !== 2 || !ok("merge-base", "--is-ancestor", second, trunk))
        return refuse(`${short(sha)} isn't a merge of ${trunk}`);
      const settled = settle(sha, first, second);
      if (!plainMerge(git, run, sha, first, second, listSet, free, code, countsOnly, addedUp, settled))
        return refuse(
          `${short(sha)} isn't a plain merge of ${trunk} (a conflict resolved, or changes added)`,
        );
      const took = names(first, sha);
      counts.lists.push(...took.filter((file) => listSet.has(file)));
      noteMap(took);
      counts.merges++;
    }

    // 2. The PR's own diff (with docs, its code files') is the reviewed one.
    const baseWas = git("merge-base", trunk, reviewedSha);
    const baseNow = git("merge-base", trunk, headSha);
    const ownWas = names(baseWas, reviewedSha).filter(ownCode(reviewedSha));
    const ownNow = names(baseNow, headSha).filter(ownCode(headSha));
    const own = new Set([...ownWas, ...ownNow]);
    if (!own.size) return refuse(`the PR has no ${rule ? "code " : ""}diff against ${trunk}`);
    // A file the trunk took in exactly its reviewed content is no longer the PR's own
    // (RISA-2353): it leaves the PR's diff, its head content the reviewed one.
    const nowSet = new Set(ownNow);
    const madeByTrunk = new Set(
      ownWas.filter((f) => !nowSet.has(f) && blob(headSha, f) === blob(reviewedSha, f)),
    );
    // A PR's context pairs whose counts alone moved since the review, or that are the reviewed
    // ones with the trunk's changes added up, leave rules 2 and 3 (RISA-3672, RISA-4819).
    const bumped =
      own.has(CONTEXT_PAIRS) &&
      (countsOnly(reviewedSha, headSha) ||
        (blob(reviewedSha, CONTEXT_PAIRS) !== blob(headSha, CONTEXT_PAIRS) &&
          addedUp(reviewedSha, baseNow, headSha)));
    const aside = new Set([...madeByTrunk, ...(bumped ? [CONTEXT_PAIRS] : []), ...settledFiles]);
    const left = [...own].filter((f) => !aside.has(f));
    // A renumbered migration's old number, named in the PR's other code or its SQL, is stale there.
    if (leftNumbers.size) {
      const old = new RegExp(`(?<!\\d)(?:${[...leftNumbers].join("|")})(?!\\d)`);
      const sql = counts.renames.map((r) => `${migrations}/${r.to}`);
      const stale = [...left, ...sql].filter(
        (f) => blob(headSha, f) && (old.test(run(["show", `${headSha}:${f}`])) || old.test(f)),
      );
      if (stale.length) return refuse(`${some(stale)} names a renumbered migration's old number`);
      counts.renames = counts.renames.filter((r) => r.from !== r.to);
    }
    const paths = rule
      ? ["--", ...left.map((f) => `:(literal)${f}`)]
      : aside.size
        ? ["--", ...[...aside].map((f) => `:(exclude,literal)${f}`)]
        : [];
    // --verbatim: a +/- line changed only in whitespace is a changed line (RISA-2626).
    const patchId = (base: string, tip: string, ...opts: string[]): string =>
      run(
        ["patch-id", "--verbatim"],
        run(["diff", "--no-ext-diff", "--no-color", ...opts, base, tip, ...paths]),
      ).split(" ")[0] ?? "";
    const idWas = left.length ? patchId(baseWas, reviewedSha) : "";
    if (left.length && !idWas) return refuse(`the PR has no ${rule ? "code " : ""}diff against ${trunk}`);
    if (left.length && idWas !== patchId(baseNow, headSha)) {
      // A clean sync merge may only shift the hunks' context (a line the trunk added
      // beside a reviewed one): rule 1 held, so the branch's own +/- lines decide,
      // compared with no context (RISA-2947, a2086). Any changed +/- line still refuses.
      const bare = (base: string, tip: string) => patchId(base, tip, "-U0");
      if (!counts.merges || bare(baseWas, reviewedSha) !== bare(baseNow, headSha))
        return refuse(`the PR's diff against ${trunk} changed`);
      counts.context = true;
    }

    counts.pairs = bumped;

    // 3. What came in from dev touches none of the PR's (code) files (waived by overlap).
    if (overlap) return refuse(null);
    const shared = names(baseWas, baseNow).filter(
      (file) => own.has(file) && !(bumped && file === CONTEXT_PAIRS) && !settledFiles.has(file),
    );
    if (shared.length) return refuse(`${trunk} changed ${some(shared)}, which the PR touches`);
    return refuse(null);
  } catch {
    return refuse("git couldn't compare the commits");
  }
}
