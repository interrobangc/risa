// The affected tests that fill a capped slice check's places left over (RISA-3746). Past the
// cap (check-hook.sh, over_cap), the unit step narrows to the Check files, the changed tests,
// the tests naming changed scripts and the direct importers, often well under the cap: the
// rest of it goes to the affected tests nearest the change (fewest imports away, a changed
// file's own test first), then the cheapest by ci/test-times.json.
//
// The bound holds per changed file, as importer-tests.ts's does (RISA-2597, RISA-3381): its
// direct importers count first, and only what they leave of the bound is filled from the tests
// reaching it through other modules. So a file with a bound's worth of importers offers none,
// nor does one whose importers alone pass the cap (RISA-1576). A test no import chain reaches
// from a changed file offers no distance: the check names it and leaves it to CI.
//
// With --nearest (RISA-3535), the picked tests a loaded machine has room for within the hard
// limit (check-hook.sh, fit_load): nearest first as above, but no bound, and every test ranks:
// one of --named (a changed script's, a guard) as a direct importer, one nothing reaches last.
// The changed tests (--first) go before them all, for when they alone pass the limit (a rename
// slice changed 141, mostly one import line each): those with a change beyond the path an import
// or a mock names, then the rest.
//
// CLI: node fill-tests.ts --repo DIR --cap N --bound K --room R --rest "TESTS" < changed-files
//   → one line: at most R of TESTS (the affected tests the unit step doesn't run yet), nearest
//     first by name, space-separated
//      node fill-tests.ts --repo DIR --nearest --room R --rest "TESTS" --named "TESTS" < changed-files
//   → one line: the R of TESTS nearest the change, the same way
//      node fill-tests.ts --repo DIR --nearest --ranked --room R --rest "TESTS" --named "TESTS" < changed-files
//   → one line: the R of TESTS nearest the change, nearest first (check-hook.sh's fit_load, RISA-3839);
//     with --first "TESTS" --base BASE, the changed tests before them (changedOrder), within R too;
//     fails when git can't read BASE...HEAD
import { spawnSync } from "node:child_process";
import { isMain } from "../shared/is-main.mjs";
import { boundTests, importerTests, parseDiff, repoTexts, testSeconds } from "../importer-tests.ts";

type Source = { file: string; text: string };

/** More than any test's seconds: one import further costs more than any time does. */
const HOP = 1e6;

/** Each test reaching any of FILES through MODULES' imports, with the fewest imports between them (1: direct). */
export function testHops(files: string[], tests: Source[], modules: Source[]): Map<string, number> {
  const hops = new Map<string, number>();
  const reached = new Set(files);
  let frontier = files;
  for (let n = 1; frontier.length; n++) {
    for (const t of importerTests(frontier, tests)) if (!hops.has(t)) hops.set(t, n);
    frontier = importerTests(frontier, modules).filter((m) => !reached.has(m));
    for (const m of frontier) reached.add(m);
  }
  return hops;
}

const isOwn = (test: string, file: string): boolean =>
  test.replace(/\.(test|spec)\.[^/]*$/, "") === file.replace(/\.[^./]*$/, "");

/** At most ROOM of REST for CHANGED, each changed file offering only what BOUND leaves it. */
export function fillTests(
  changed: string[],
  rest: string[],
  { tests, modules }: { tests: Source[]; modules: Source[] },
  {
    cap,
    bound,
    room,
    seconds,
  }: { cap: number; bound: number; room: number; seconds: Record<string, number> },
): string[] {
  const wanted = new Set(rest);
  const offered: Record<string, number> = {};
  for (const file of changed) {
    const hops = testHops([file], tests, modules);
    const direct = [...hops].filter(([t, n]) => n === 1 && !changed.includes(t)).length;
    if (direct > cap || direct >= bound) continue;
    const rank: Record<string, number> = {};
    for (const [t, n] of hops)
      if (n > 1 && wanted.has(t)) rank[t] = (isOwn(t, file) ? 0 : n * HOP) + (seconds[t] ?? HOP - 1);
    for (const t of boundTests([], Object.keys(rank), bound - direct, rank).kept)
      offered[t] = Math.min(offered[t] ?? Infinity, rank[t]!);
  }
  return boundTests([], Object.keys(offered), room, offered).kept;
}

/** The ROOM of REST nearest CHANGED: a changed file's own test, then by imports away, then the cheapest. */
export function nearestTests(
  changed: string[],
  rest: string[],
  sources: { tests: Source[]; modules: Source[] },
  { room, seconds, named = [] }: { room: number; seconds: Record<string, number>; named?: string[] },
): string[] {
  return nearestOrder(changed, rest, sources, { seconds, named }).slice(0, Math.max(0, room)).sort();
}

/** REST, nearest CHANGED first (nearestTests' order; RISA-3839: check-budget.ts fits them in it), ties by name. */
export function nearestOrder(
  changed: string[],
  rest: string[],
  { tests, modules }: { tests: Source[]; modules: Source[] },
  { seconds, named = [] }: { seconds: Record<string, number>; named?: string[] },
): string[] {
  const hops = testHops(changed, tests, modules);
  for (const t of named) hops.set(t, 1);
  const farthest = Math.max(0, ...hops.values()) + 1;
  const rank: Record<string, number> = {};
  for (const t of rest)
    rank[t] =
      (changed.some((f) => isOwn(t, f)) ? 0 : (hops.get(t) ?? farthest) * HOP) + (seconds[t] ?? HOP - 1);
  return [...new Set(rest)].sort((a, b) => rank[a] - rank[b] || (a < b ? -1 : a > b ? 1 : 0));
}

/** A quoted path an import, a require or a Vitest mock call names. */
const SPECIFIER =
  /(\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|\bvi\.(?:mock|doMock|unmock|doUnmock|importActual|importMock)\s*(?:<[^()]*>)?\(\s*)(["'`])[^"'`\n]+\2/g;

/**
 * Whether a file's changed lines differ only in the paths their imports and mocks name. Each must
 * name one: the sort would pair a moved statement with itself (RISA-3892).
 */
export function onlySpecifiers({ removed, added }: { removed: string[]; added: string[] }): boolean {
  const mask = (line: string) => line.replace(SPECIFIER, "$1");
  if (removed.length !== added.length || [...removed, ...added].some((l) => mask(l) === l)) return false;
  const is = added.map(mask).sort();
  return removed
    .map(mask)
    .sort()
    .every((l, i) => l === is[i]);
}

/**
 * The changed TESTS in the order a check that can't fit them all runs them (RISA-3535): those
 * DIFF (`git diff -U0`) changes beyond a specifier, then the specifier-only ones; in each, a test
 * with no SECONDS (a new one) first, then the cheapest, ties by name.
 */
export function changedOrder(tests: string[], diff: string, seconds: Record<string, number>): string[] {
  const light = new Set(
    parseDiff(diff)
      .filter((d) => !d.created && onlySpecifiers(d))
      .map((d) => d.to),
  );
  const rank = (t: string) => (light.has(t) ? HOP : 0) + (seconds[t] ?? 0);
  return [...new Set(tests)].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}

/** REPO's `git diff -U0` of BASE...HEAD for FILES; throws when git can't read it. */
function diffOf(repo: string, base: string, files: string[]): string {
  const flags = ["-U0", "--no-renames", "--no-prefix", "--no-color", "--no-ext-diff"];
  const r = spawnSync("git", ["-C", repo, "diff", ...flags, `${base}...HEAD`, "--", ...files], {
    encoding: "utf8",
    maxBuffer: 64 << 20,
  });
  if (r.status === 0) return r.stdout;
  throw new Error(`fill-tests: can't read the changed tests' diff against ${base} (${r.stderr.trim()})`);
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name: string): string => args[args.indexOf(name) + 1] ?? "";
  const nearest = args.includes("--nearest");
  const limits = nearest ? ["--room"] : ["--room", "--cap", "--bound"];
  const missing = ["--repo", "--rest", ...limits].filter((n) => !args.includes(n));
  const [room, cap, bound] = limits.map((n) => Number.parseInt(opt(n), 10));
  if (missing.length || ![room, cap, bound].slice(0, limits.length).every(Number.isInteger)) {
    console.error(
      'usage: fill-tests.ts --repo DIR (--cap N --bound K | --nearest [--named "TESTS"] [--ranked [--first "TESTS" --base BASE]]) --room R --rest "TESTS" < changed-files',
    );
    process.exit(2);
  }
  let piped = "";
  for await (const chunk of process.stdin) piped += chunk;
  const { tests, modules } = repoTexts(opt("--repo"));
  // importer-tests.ts, run just before, has said when the table can't be read.
  const seconds = testSeconds(opt("--repo"), () => {});
  const words = (name: string): string[] => (args.includes(name) ? opt(name).split(" ").filter(Boolean) : []);
  const changed = piped.split("\n").filter(Boolean);
  const sources = { tests, modules: modules() };
  const first = words("--first");
  const picked = args.includes("--ranked")
    ? [
        ...(first.length ? changedOrder(first, diffOf(opt("--repo"), opt("--base"), first), seconds) : []),
        ...nearestOrder(changed, words("--rest"), sources, { seconds, named: words("--named") }),
      ].slice(0, Math.max(0, room!))
    : nearest
      ? nearestTests(changed, words("--rest"), sources, { room: room!, seconds, named: words("--named") })
      : fillTests(changed, words("--rest"), sources, { cap: cap!, bound: bound!, room: room!, seconds });
  console.log(picked.join(" "));
}
