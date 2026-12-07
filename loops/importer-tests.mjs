// The test files that import a changed module directly (RISA-1464): one hop, read
// from each test's import lines, not the whole graph `vitest related` follows. A
// slice check whose affected tests pass the cap (check-hook.sh) narrows to these,
// the Check files, the changed tests and the tests naming changed scripts.
// A changed non-test file in a folder (<dir>/<folder>/<file>) counts as a change to
// the module named like its folder too (<dir>/<folder>.mjs and .ts): a change under
// loops/dispatch/ picks the tests importing loops/dispatch.mjs.
//
// Past the slice check's cap (cappedImporters, RISA-2416), only a changed module whose
// own importers pass the cap (test-temp.mjs, which hundreds import) loses them: the
// rest keep theirs. Dropping them all once their sum passed it left a 35-importer
// loops/hub-ops.mjs change, beside two smaller ones, with none of its tests.
//
// CLI: node importer-tests.mjs [--repo DIR] [--cap N] < changed-files
//   → one line: the tracked test files importing a changed file, space-separated;
//     with --cap, a second: the count cappedImporters dropped
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { isMain } from "./is-main.mjs";

const TEST_FILE = /\.(test|spec)\.[^/]*$/;
/** A static import or re-export's specifier, a side-effect import's, or a dynamic import's literal one. */
const SPECIFIER = /(?:\bfrom|\bimport)\s*\(?\s*["']([^"'\n]+)["']/g;
/** The extensions an extensionless specifier may name, and an index module's. */
const EXTENSIONS = ["", ".mjs", ".js", ".cjs", ".ts", ".mts", ".tsx", ".jsx"];

/**
 * The modules TEXT (the test file FILE's) imports by a relative path, as repo paths.
 * @param {string} file
 * @param {string} text
 * @returns {string[]}
 */
export function importsOf(file, text) {
  const dir = posix.dirname(file);
  /** @type {string[]} */
  const out = [];
  for (const m of text.matchAll(SPECIFIER)) {
    const spec = /** @type {string} */ (m[1]);
    if (spec.startsWith(".")) out.push(posix.normalize(posix.join(dir, spec)));
  }
  return out;
}

/**
 * The tests that import a changed file directly, sorted; the changed tests themselves left out.
 * @param {string[]} changed files changed against the base
 * @param {{ file: string, text: string }[]} tests every test file and its text
 * @returns {string[]}
 */
export function importerTests(changed, tests) {
  const own = new Set(changed);
  const modules = new Set(changed.filter((f) => !TEST_FILE.test(f)));
  for (const f of [...modules]) {
    const folder = posix.dirname(f);
    if (posix.dirname(folder) === ".") continue;
    modules.add(`${folder}.mjs`).add(`${folder}.ts`);
  }
  const hits = (/** @type {string} */ path) =>
    EXTENSIONS.some((e) => modules.has(path + e) || (e && modules.has(`${path}/index${e}`)));
  return tests
    .filter((t) => !own.has(t.file) && importsOf(t.file, t.text).some(hits))
    .map((t) => t.file)
    .sort();
}

/**
 * importerTests past the slice check's cap (RISA-2416): each changed file's importers,
 * those of a file that alone has more than CAP dropped, so one widely imported module
 * (test-temp.mjs) sheds its hundreds and a module beside it keeps its own tests.
 * @param {string[]} changed files changed against the base
 * @param {{ file: string, text: string }[]} tests every test file and its text
 * @param {number} cap
 * @returns {{ tests: string[], dropped: number }} the kept tests, sorted, and how many
 *   tests only a dropped file's importers named
 */
export function cappedImporters(changed, tests, cap) {
  const own = new Set(changed);
  const kept = new Set();
  const gone = new Set();
  for (const f of changed) {
    const hits = importerTests([f], tests).filter((t) => !own.has(t));
    for (const h of hits) (hits.length > cap ? gone : kept).add(h);
  }
  return { tests: [...kept].sort(), dropped: [...gone].filter((t) => !kept.has(t)).length };
}

/** The CLI: importerTests (cappedImporters with CAP) on the repo's tracked test files, read once each. */
function cli(/** @type {string} */ repo, /** @type {string[]} */ changed, /** @type {number | null} */ cap) {
  const ls = spawnSync("git", ["-C", repo, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 << 20 });
  if (ls.status !== 0) {
    console.error(`importer-tests: can't list the test files in ${repo} (${ls.stderr.trim()})`);
    process.exit(2);
  }
  /** @type {{ file: string, text: string }[]} */
  const tests = [];
  for (const file of ls.stdout.split("\0").filter((f) => TEST_FILE.test(f)))
    try {
      tests.push({ file, text: readFileSync(join(repo, file), "utf8") });
    } catch {
      // deleted in the working tree
    }
  if (cap === null) return console.log(importerTests(changed, tests).join(" "));
  const r = cappedImporters(changed, tests, cap);
  console.log(`${r.tests.join(" ")}\n${r.dropped}`);
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  let repo = ".";
  /** @type {number | null} */
  let cap = null;
  for (let i = 0; i < args.length; i += 2) {
    const v = args[i + 1];
    if (args[i] === "--repo" && v) repo = v;
    else if (args[i] === "--cap" && v && /^\d+$/.test(v)) cap = Number(v);
    else {
      console.error("usage: importer-tests.mjs [--repo DIR] [--cap N] < changed-files");
      process.exit(2);
    }
  }
  let piped = "";
  for await (const chunk of process.stdin) piped += chunk;
  cli(repo, piped.split("\n").filter(Boolean), cap);
}
