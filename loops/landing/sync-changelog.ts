// The CHANGELOG in `risa sync`'s merge of the trunk into a branch (RISA-1339). Git's
// line merge put a branch's Unreleased lines under the trunk's newly released section
// and swapped that section's lines for the branch's; `docs:headings` then failed. When
// the trunk changed CHANGELOG.md since the merge base, prd.sh's sync_merge runs
// `node sync-changelog.ts apply <dir>` mid-merge, which writes and stages:
//
// - the trunk's text before `## Unreleased`, and its released sections, with what the branch changed in a
//   released one since the merge base (RISA-5457); where the trunk changed the same lines, the trunk's
//   stand and the lines the branch loses are said;
// - `## Unreleased`: the trunk's Unreleased, then the branch's own Unreleased lines
//   (those not in the merge base's file) that the trunk has nowhere, each under its
//   `###` subsection (one the trunk's Unreleased lacks comes after its last).
//
// A file on either side without a `## Unreleased` heading is left to git's merge.
//
// `resolvesInMerge(repo, trunk, branch)`: whether that rebuild would settle a merge of
// TRUNK into BRANCH losslessly: the trunk changed the file, both sides have
// `## Unreleased`, and the branch changed nothing outside it since the merge base. A
// landing (trial-merge.ts) then syncs over a CHANGELOG conflict instead of refusing (RISA-1765).
//
// `apply` settles loops/docs-budget.ts too (RISA-2250): two topics raising different
// docs' budgets on adjacent lines of its BUDGETS conflict. When that file is
// conflicted and its only conflict is inside BUDGETS, apply writes each doc's higher
// budget from the two sides, every key from either side kept, and stages it; any other
// conflict in it stays. `budgetsResolveInMerge`: whether that rebuild settles a merge.
//
// `apply` settles ci/test-times.json too (RISA-3708): two topics refreshing the
// durations table conflict. When that file is conflicted, apply writes each file's
// seconds from the branch where the branch changed them since the merge base, else the
// trunk's (a key either side added kept, one a side dropped dropped), each ceiling the
// lower of the two sides, and stages it. `timesResolveInMerge`: whether both
// sides' tables parse.
//
// `apply` settles loops/checks/context-pairs.json too (RISA-4819, pairs-merge.ts): two topics
// moving imports conflict there, or merge cleanly to one side's number where both moved a
// pair. When both sides changed that file, apply writes each pair's number with both sides'
// changes added up, and stages it. `pairsResolveInMerge`: whether they add up.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gitMissingPath, isMain } from "../shared/is-main.mjs";
import { PAIRS_FILE, rebuildPairs } from "./pairs-merge.ts";

const UNRELEASED = "## Unreleased";

/**
 * Split TEXT at its `## Unreleased` heading: the text before it, the Unreleased body,
 * and the rest from the next `## ` heading on (empty when there is none).
 */
export function splitChangelog(text: string): { head: string; body: string[]; rest: string } | null {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => l.trimEnd() === UNRELEASED);
  if (at < 0) return null;
  let end = lines.findIndex((l, i) => i > at && l.startsWith("## "));
  if (end < 0) end = lines.length;
  return {
    head: lines
      .slice(0, at)
      .map((l) => `${l}\n`)
      .join(""),
    body: lines.slice(at + 1, end),
    rest: lines.slice(end).join("\n"),
  };
}

/**
 * Unreleased BODY lines as subsections: [{ title, lines }], title "" for lines before
 * any `###`. Blank lines are dropped.
 */
function subsections(body: string[]) {
  const out: { title: string; lines: string[] }[] = [{ title: "", lines: [] }];
  for (const l of body) {
    if (l.startsWith("### ")) out.push({ title: l.trimEnd(), lines: [] });
    else if (l.trim()) out.at(-1)?.lines.push(l.trimEnd());
  }
  return out;
}

/** The trimmed non-blank lines of TEXT. */
const lineSet = (text: string) =>
  new Set(
    text
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l) => l.trim()),
  );

/** The lines of each released section of TEXT, by its heading. */
const releases = (text: string) =>
  new Map(
    text
      .split(/^(?=## )/m)
      .filter((s) => s.trim())
      .map((s) => [s.split("\n", 1)[0]?.trimEnd() ?? "", lineSet(s)]),
  );

/**
 * The released sections a sync's merge should leave: TRUNK's, with what BRANCH changed in them since BASE (none:
 * no merge base to tell its changes by). Where both changed the same lines TRUNK's stand, and the lines
 * BRANCH loses are said.
 */
function releasedOf(branch: string, base: string | undefined, trunk: string): string {
  if (base === undefined || branch === base) return trunk;
  const merged = mergeText(branch, base, trunk);
  if (merged !== null) return merged;
  // By release: the same line under another one keeps nothing of this one's.
  const [was, theirs] = [releases(base), releases(trunk)];
  const lost = [...releases(branch)].flatMap(([title, lines]) => {
    const own = [...lines].filter((l) => !was.get(title)?.has(l) && !theirs.get(title)?.has(l));
    return own.length ? [title, ...own.filter((l) => l !== title)] : [];
  });
  console.error(
    `sync-changelog: the branch's change to a released section conflicts with the trunk's, whose text stands${lost.length ? `; add again what still holds:\n${lost.join("\n")}` : ""}`,
  );
  return trunk;
}

/**
 * The CHANGELOG a sync's merge should leave: the text before Unreleased as TRUNK has it, TRUNK's
 * released sections with BRANCH's own changes there (releasedOf), Unreleased as TRUNK's plus BRANCH's own lines
 * (not in BASE, the merge base's file) that TRUNK lacks. Null when either side has no
 * `## Unreleased` heading.
 */
export function rebuildChangelog({
  branch,
  trunk,
  base = "",
}: {
  branch: string;
  trunk: string;
  base?: string;
}): string | null {
  const t = splitChangelog(trunk);
  const b = splitChangelog(branch);
  if (!t || !b) return null;
  const known = lineSet(trunk);
  const inBase = lineSet(base);
  const sections = subsections(t.body);
  for (const { title, lines } of subsections(b.body)) {
    const own = lines.filter((l) => !inBase.has(l) && !known.has(l));
    if (!own.length) continue;
    let into = sections.find((s) => s.title === title);
    if (!into) sections.push((into = { title, lines: [] }));
    into.lines.push(...own);
    for (const l of own) known.add(l);
  }
  const parts = [];
  for (const { title, lines } of sections) {
    if (title) parts.push(title);
    if (lines.length) parts.push(lines.join("\n"));
  }
  const unreleased = [UNRELEASED, ...parts].join("\n\n");
  const rest = releasedOf(b.rest, splitChangelog(base)?.rest, t.rest);
  if (!rest) return `${t.head}${unreleased}\n`;
  return `${t.head}${unreleased}\n\n${rest}`;
}

/** Git's copy of FILE at REV in DIR, or "" when it has none. */
function show(dir: string, rev: string, file: string) {
  try {
    return execFileSync("git", ["-C", dir, "show", `${rev}:${file}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (e) {
    // A file the rev doesn't have is normal; any other failure is said.
    const { stderr, message } = e as Error & { stderr?: string };
    const why =
      String(stderr ?? "")
        .trim()
        .split("\n")[0] || message;
    if (!gitMissingPath(String(stderr ?? "")))
      console.error(`sync-changelog: git show ${rev}:${file} failed: ${why}`);
    return "";
  }
}

/**
 * Mid-merge in DIR (MERGE_HEAD set): when the merged-in side changed FILE since the
 * merge base, write the rebuilt CHANGELOG and stage it. Returns whether it did.
 */
export function applyInMerge(dir: string, file: string = "CHANGELOG.md") {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  let baseRev = "";
  try {
    baseRev = git("merge-base", "HEAD", "MERGE_HEAD");
  } catch (e) {
    // git's exit 1 is no common history: every branch line is its own.
    if ((e as { status?: number }).status !== 1)
      console.error(`sync-changelog: git merge-base HEAD MERGE_HEAD failed: ${(e as Error).message}`);
  }
  const trunk = show(dir, "MERGE_HEAD", file);
  const branch = show(dir, "HEAD", file);
  const base = baseRev ? show(dir, baseRev, file) : "";
  if (!trunk || !branch || trunk === base) return false;
  const text = rebuildChangelog({ branch, trunk, base });
  if (text === null) return false;
  writeFileSync(join(dir, file), text);
  git("add", "--", file);
  return true;
}

/**
 * Whether applyInMerge would settle FILE in a merge of TRUNK into BRANCH (revs in REPO)
 * without losing a branch change: the trunk changed it since the merge base, both sides
 * have `## Unreleased`, the branch's text outside Unreleased is the base's, and the branch
 * only added Unreleased lines (the rebuild keeps the trunk's lines, so it can't drop or edit one).
 */
export function resolvesInMerge(repo: string, trunk: string, branch: string, file: string = "CHANGELOG.md") {
  let baseRev;
  try {
    baseRev = execFileSync("git", ["-C", repo, "merge-base", branch, trunk], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch (e) {
    if ((e as { status?: number }).status !== 1)
      console.error(`sync-changelog: git merge-base ${branch} ${trunk} failed: ${(e as Error).message}`);
    return false;
  }
  const trunkText = show(repo, trunk, file);
  const base = show(repo, baseRev, file);
  if (!trunkText || trunkText === base || !splitChangelog(trunkText)) return false;
  const b = splitChangelog(show(repo, branch, file));
  const o = splitChangelog(base);
  if (!b || !o || b.head !== o.head || b.rest !== o.rest) return false;
  const kept = new Set(b.body.map((l) => l.trimEnd()));
  return o.body.every((l) => !l.trim() || kept.has(l.trimEnd()));
}

export const BUDGETS_FILE = "loops/docs-budget.ts";
const BUDGETS_OPEN = /^export const BUDGETS = \{\s*$/;
const BUDGET_LINE = /^\s*"?([\w.-]+)"?\s*:\s*(.+?),?\s*$/;
const HOLE = "// risa: BUDGETS here";

/**
 * TEXT's BUDGETS block cut out: the text with one placeholder line in its place, and
 * the entries as [key, expr, bytes]. Null when there is no block or a line in it isn't
 * a plain budget (a number, KB, + and *).
 */
function cutBudgets(text: string): { outside: string; entries: [string, string, number][] } | null {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => BUDGETS_OPEN.test(l));
  if (at < 0) return null;
  const end = lines.findIndex((l, i) => i > at && l.trimEnd() === "};");
  if (end < 0) return null;
  const entries: [string, string, number][] = [];
  for (const l of lines.slice(at + 1, end)) {
    if (!l.trim()) continue;
    const m = BUDGET_LINE.exec(l);
    const bytes = m ? budgetBytes(m[2] ?? "") : null;
    if (!m || bytes === null) return null;
    entries.push([m[1] ?? "", m[2] ?? "", bytes]);
  }
  return { outside: [...lines.slice(0, at + 1), HOLE, ...lines.slice(end)].join("\n"), entries };
}

/** The bytes a budget expression names (`3 * KB + 512`), or null for anything else. */
function budgetBytes(expr: string) {
  let sum = 0;
  for (const term of expr.split("+")) {
    let product = 1;
    for (const f of term.split("*")) {
      const t = f.trim();
      if (t === "KB") product *= 1024;
      else if (/^\d+$/.test(t)) product *= Number(t);
      else return null;
    }
    sum += product;
  }
  return sum;
}

/**
 * Git's three-way merge of OURS and THEIRS from BASE (git merge-file), or null when
 * it conflicts or can't run.
 */
function mergeText(ours: string, base: string, theirs: string) {
  const dir = mkdtempSync(join(tmpdir(), "risa-budgets-"));
  try {
    const paths = [
      ["ours", ours],
      ["base", base],
      ["theirs", theirs],
    ].map(([name, text]) => {
      const path = join(dir, name ?? "");
      writeFileSync(path, text ?? "");
      return path;
    });
    return execFileSync("git", ["merge-file", "-p", ...paths], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (e) {
    // merge-file exits with its conflict count (under 128): a conflict is an answer.
    const { status } = e as { status?: number | null };
    if (!status || status > 127)
      console.error(`sync-changelog: git merge-file failed: ${(e as Error).message}`);
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * docs-budget.ts as a merge of BRANCH and TRUNK (from BASE) should leave it: git's
 * merge outside BUDGETS, which must be clean, and in BUDGETS each doc's higher budget
 * from the two sides, every key from either side kept, sorted. Null when the file
 * outside BUDGETS conflicts or a side's BUDGETS can't be read.
 */
export function rebuildBudgets({
  branch,
  trunk,
  base,
}: {
  branch: string;
  trunk: string;
  base: string;
}): string | null {
  const b = cutBudgets(branch);
  const t = cutBudgets(trunk);
  const o = cutBudgets(base);
  if (!b || !t || !o) return null;
  const outside = mergeText(b.outside, o.outside, t.outside);
  if (outside === null || outside.split("\n").filter((l: string) => l === HOLE).length !== 1) return null;
  const best: Map<string, [string, number]> = new Map();
  for (const [key, expr, bytes] of [...b.entries, ...t.entries]) {
    const had = best.get(key);
    if (!had || bytes > had[1]) best.set(key, [expr, bytes]);
  }
  const block = [...best.keys()]
    .sort()
    .map((key) => `  "${key}": ${best.get(key)?.[0]},`)
    .join("\n");
  return outside.replace(HOLE, block);
}

/**
 * Mid-merge in DIR: when docs-budget.ts is conflicted and rebuildBudgets settles it,
 * write it and stage it. Returns whether it did.
 */
export function applyBudgetsInMerge(dir: string, file: string = BUDGETS_FILE) {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  try {
    if (!git("diff", "--name-only", "--diff-filter=U", "--", file)) return false;
    const base = show(dir, git("merge-base", "HEAD", "MERGE_HEAD"), file);
    const text = rebuildBudgets({
      branch: show(dir, "HEAD", file),
      trunk: show(dir, "MERGE_HEAD", file),
      base,
    });
    if (text === null) return false;
    writeFileSync(join(dir, file), text);
    git("add", "--", file);
    return true;
  } catch (e) {
    console.error(`sync-changelog: settling ${file} failed: ${(e as Error).message}`);
    return false;
  }
}

/** FILE at BRANCH, TRUNK and their merge base in REPO, or null when there is no merge base. */
function sidesAt(repo: string, trunk: string, branch: string, file: string) {
  let baseRev;
  try {
    baseRev = execFileSync("git", ["-C", repo, "merge-base", branch, trunk], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch (e) {
    if ((e as { status?: number }).status !== 1)
      console.error(`sync-changelog: git merge-base ${branch} ${trunk} failed: ${(e as Error).message}`);
    return null;
  }
  return {
    branch: show(repo, branch, file),
    trunk: show(repo, trunk, file),
    base: show(repo, baseRev, file),
  };
}

/**
 * Whether applyBudgetsInMerge would settle FILE in a merge of TRUNK into BRANCH (revs
 * in REPO).
 */
export function budgetsResolveInMerge(
  repo: string,
  trunk: string,
  branch: string,
  file: string = BUDGETS_FILE,
) {
  const sides = sidesAt(repo, trunk, branch, file);
  return !!sides && rebuildBudgets(sides) !== null;
}

export const TIMES_FILE = "ci/test-times.json";

/**
 * A durations table's text parsed, or null when it isn't one (a finite ceiling and a
 * files object). "" is an empty table only when EMPTY is set (a base without the file).
 */
function parseTable(
  text: string,
  empty: boolean = false,
): { ceiling: number; files: Record<string, number>; tiers?: Record<string, { ceiling?: number }> } | null {
  if (!text && empty) return { ceiling: Infinity, files: {} };
  try {
    const t = JSON.parse(text);
    if (!Number.isFinite(t?.ceiling) || typeof t?.files !== "object" || t.files === null) return null;
    if (t.tiers !== undefined && (typeof t.tiers !== "object" || t.tiers === null)) return null;
    return t;
  } catch {
    // fallback: a side that doesn't parse leaves the conflict, which the merge reports
    return null;
  }
}

/** The lower of two optional ceilings. */
const lower = (a: number | undefined, b: number | undefined) =>
  a === undefined ? b : b === undefined ? a : Math.min(a, b);

/**
 * ci/test-times.json as a merge of BRANCH and TRUNK (from BASE) should leave it: per
 * file, the branch's seconds when the branch changed them from the base, else the
 * trunk's; a key either side added kept; a base key a side dropped dropped; the per-file
 * ceiling and each tier's the lower of the two sides; written as `test-times.mjs refresh`
 * writes it. Null when the branch's or trunk's table can't be read.
 */
export function rebuildTimes({
  branch,
  trunk,
  base = "",
}: {
  branch: string;
  trunk: string;
  base?: string;
}): string | null {
  const b = parseTable(branch);
  const t = parseTable(trunk);
  const o = parseTable(base, true);
  if (!b || !t || !o) return null;
  const files: Record<string, number> = {};
  for (const key of [...new Set([...Object.keys(b.files), ...Object.keys(t.files)])].sort()) {
    const inB = key in b.files;
    const inT = key in t.files;
    if (key in o.files && !(inB && inT)) continue;
    const branchChanged = inB && (!(key in o.files) || b.files[key] !== o.files[key]);
    files[key] = /** @type {number} */ branchChanged || !inT ? b.files[key] : t.files[key];
  }
  const next: Record<string, any> = { ...t, ...b, ceiling: Math.min(b.ceiling, t.ceiling) };
  if (b.tiers || t.tiers) {
    const tiers: Record<string, { ceiling?: number }> = {};
    const bt = b.tiers ?? {};
    const tt = t.tiers ?? {};
    for (const tier of [...new Set([...Object.keys(tt), ...Object.keys(bt)])].sort()) {
      const ceiling = lower(bt[tier]?.ceiling, tt[tier]?.ceiling);
      tiers[tier] = { ...tt[tier], ...bt[tier], ...(ceiling === undefined ? {} : { ceiling }) };
    }
    next.tiers = tiers;
  }
  next.files = files;
  return `${JSON.stringify(next, null, 2)}\n`;
}

/**
 * Mid-merge in DIR: when ci/test-times.json is conflicted and rebuildTimes settles it,
 * write it and stage it. Returns whether it did.
 */
export function applyTimesInMerge(dir: string, file: string = TIMES_FILE) {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  try {
    if (!git("diff", "--name-only", "--diff-filter=U", "--", file)) return false;
    const sides = sidesAt(dir, "MERGE_HEAD", "HEAD", file);
    const text = sides && rebuildTimes(sides);
    if (!text) return false;
    writeFileSync(join(dir, file), text);
    git("add", "--", file);
    return true;
  } catch (e) {
    console.error(`sync-changelog: settling ${file} failed: ${(e as Error).message}`);
    return false;
  }
}

/** Whether applyTimesInMerge would settle FILE in a merge of TRUNK into BRANCH (revs in REPO). */
export function timesResolveInMerge(repo: string, trunk: string, branch: string, file: string = TIMES_FILE) {
  const sides = sidesAt(repo, trunk, branch, file);
  return !!sides && rebuildTimes(sides) !== null;
}

/**
 * Mid-merge in DIR: when both sides changed the context pairs and rebuildPairs settles them,
 * write them and stage them, conflicted or not. Returns whether it did.
 */
export function applyPairsInMerge(dir: string, file: string = PAIRS_FILE) {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  try {
    // Most projects have no such file: asked quietly, before any side is read.
    if (!git("ls-tree", "--name-only", "MERGE_HEAD", "--", file)) return false;
    const sides = sidesAt(dir, "MERGE_HEAD", "HEAD", file);
    if (!sides || sides.branch === sides.base || sides.trunk === sides.base) return false;
    const text = rebuildPairs(sides);
    if (text === null) return false;
    writeFileSync(join(dir, file), text);
    git("add", "--", file);
    return true;
  } catch (e) {
    console.error(`sync-changelog: settling ${file} failed: ${(e as Error).message}`);
    return false;
  }
}

/** Whether applyPairsInMerge would settle FILE in a merge of TRUNK into BRANCH (revs in REPO). */
export function pairsResolveInMerge(repo: string, trunk: string, branch: string, file: string = PAIRS_FILE) {
  const sides = sidesAt(repo, trunk, branch, file);
  return !!sides && rebuildPairs(sides) !== null;
}

if (isMain(import.meta.url)) {
  const [cmd, dir] = process.argv.slice(2);
  if (cmd !== "apply" || !dir) {
    console.error("usage: sync-changelog.ts apply <dir>");
    process.exit(2);
  }
  if (applyInMerge(dir)) console.log("CHANGELOG.md: kept the branch's Unreleased lines under Unreleased");
  if (applyBudgetsInMerge(dir)) console.log(`${BUDGETS_FILE}: kept each doc's higher budget from both sides`);
  if (applyTimesInMerge(dir)) console.log(`${TIMES_FILE}: kept both sides' rows and the lower ceilings`);
  if (applyPairsInMerge(dir))
    console.log(`${PAIRS_FILE}: added up both sides' changes to each pair's number`);
}
