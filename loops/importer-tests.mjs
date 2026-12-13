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
// loops/store/hub-ops.mjs change, beside two smaller ones, with none of its tests.
//
// A move (RISA-2572): a slice check of a move runs the moved file's own tests and its
// importers', not every test reaching the files that only point at its new path. A move
// is pure when git finds it at 100% similarity, or when its content changed only in the
// paths it names: a relative path resolving to the same file from the old and the new
// folder, or a path naming a moved file (by its name, its extension aside: land-fence.mjs
// and land-fence.ts are one). A follower is a file whose every changed line is such a
// path change; a path is a token with a slash or a file's extension, never a dotted call.
// The check (check-hook.sh's unit step, check-tooling.mjs's diff) drops a pure move's old
// path and every follower that isn't a test (movedChanges); the wave's CI run runs the rest.
// The unit step (--moves, RISA-3535) drops a test follower too, but one named like a moved
// file (old or new path): a move of config.mjs in 302 files ran each test whose only change
// followed it (405 files, 1200 s). A test changing a line beyond a path stays a changed test.
// Plain JavaScript: check-hook.sh starts it from a project's node_modules.
//
// A bound (RISA-2597): a content change to a widely imported module (loops/asks/asks.mjs, 33
// importing tests, ~590 s) ran them all while they stayed under the cap. Past the bound
// (check-hook.sh: 12, RISA_IMPORTER_BOUND), a changed file keeps its own tests (named like
// it: loops/asks/asks.test.mjs) and the cheapest of the rest by ci/test-times.json (boundTests),
// up to the bound; the check names the rest, which the wave's CI run runs. A pure move's
// new path is bounded as any changed file (RISA-3535: its exemption ran every importer).
//
// Per file (RISA-2628): a bounded file's tests past the bound are its importers past it and
// every test reaching it only through other modules (reachTests, read from the tracked
// modules' imports), less any test another file keeps within its bound; the check runs
// every affected test but the ones named past the bound. The bound counts a file's whole
// reach (RISA-3381): a 3-line change to loops/fleet/fleet.mjs, 6 importing tests, ran 36
// reaching it through other modules (352 s). A file whose importers stay within the bound
// keeps them all, then its own tests and the cheapest by ci/test-times.json of the tests
// reaching it through others, up to the bound; the rest are named. --named binds each
// changed module's importers among them on its own, the rest (tests naming a script) as one.
// With no readable ci/test-times.json it says so once, and keeps the first by name.
//
// Fixture copies (RISA-3085): a test whose fixture copies modules at runtime imports them
// too. A copyBacklog call counts as importing backlog/backlog.mjs, and a copyBacklog or
// copyLoops call as importing each repo path its arguments name literally (the roots:
// "loops/landing/pin.mjs"); a computed root (a constant, copyLoops' default ones) counts as none.
//
// Prompt files (RISA-3617): prompt tests render prompts through the shell, which no import
// reaches, so a changed file under loops/prompts/ (a .sh or .md) counts as imported by each
// prompt test (*prompt*.test.mjs, loops/prompts/*.test.mjs) naming it: its file name in the
// test's text (coordinator.md), or the prompt kind it renders as a string ("coordinator").
// They are bounded as any file's importers. A slice changing shared.sh had its script tests
// capped and never ran coordinator-prompt.test.mjs for its coordinator.md change.
//
// CLI: node importer-tests.mjs [--repo DIR] [--cap N [--bound K [--named "TESTS"]]] < changed-files
//   → one line: the tracked test files importing a changed file, space-separated;
//     with --cap, a second: the count cappedImporters dropped; with --bound, a third:
//     the tests past the bound (a file's importers and the tests reaching it through
//     other modules past its bound, none another file keeps), and two more: the tests of --named (those
//     naming a changed script) within the bound and past it
//      node importer-tests.mjs [--repo DIR] --moves BASE < changed-files
//   → the changed files less those BASE...HEAD's moves drop (test followers too), one a
//     line, as given; exit 2 when git can't read the diff, 3 when a dropped test follower's
//     relative import names no file (brokenImports, RISA-3628), each said on stderr
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { isMain } from "./shared/is-main.mjs";

const TEST_FILE = /\.(test|spec)\.[^/]*$/;
/** A static import or re-export's specifier, a side-effect import's, or a dynamic import's literal one. */
const SPECIFIER = /(?:\bfrom|\bimport)\s*\(?\s*["']([^"'\n]+)["']/g;
/** The extensions an extensionless specifier may name, and an index module's. */
const EXTENSIONS = ["", ".mjs", ".js", ".cjs", ".ts", ".mts", ".tsx", ".jsx"];
/** A fixture copy's call: copyBacklog or copyLoops, its arguments after. */
const COPY_CALL = /\b(copyBacklog|copyLoops)\s*\(/g;
/** A string literal naming a repo path to a module: "loops/landing/pin.mjs". */
const MODULE_LITERAL = /["'`]((?:[\w.@-]+\/)+[\w.@-]+\.[cm]?[jt]sx?)["'`]/g;

/** A prompt file: a .sh or .md right under loops/prompts/, its kind the name. */
const PROMPT_FILE = /^loops\/prompts\/([\w-]+)\.(?:sh|md)$/;
/** A prompt test: one named for prompts, or one beside them. */
const PROMPT_TEST = /(^|\/)[^/]*prompt[^/]*\.test\.mjs$|^loops\/prompts\/[^/]+\.test\.mjs$/;

/**
 * Whether TEST is a prompt test naming the prompt file FILE (RISA-3617): its file name as a
 * word (coordinator.md) or its kind as a whole string literal ("coordinator").
 * @param {{ file: string, text: string }} test @param {string} file
 */
export function namesPrompt(test, file) {
  const kind = PROMPT_FILE.exec(file)?.[1];
  if (!kind || !PROMPT_TEST.test(test.file)) return false;
  const name = posix.basename(file).replace(/[.-]/g, "\\$&");
  return (
    new RegExp(`(^|[^\\w.-])${name}(?![\\w-])`).test(test.text) ||
    new RegExp(`(["'\`])${kind}\\1`).test(test.text)
  );
}

/** Each entry's imports (importsOf), read once. @type {WeakMap<{ file: string, text: string }, string[]>} */
const IMPORTS = new WeakMap();

/** @param {{ file: string, text: string }} t */
function entryImports(t) {
  let out = IMPORTS.get(t);
  if (!out) IMPORTS.set(t, (out = importsOf(t.file, t.text)));
  return out;
}

/**
 * The modules TEXT (the test file FILE's) imports by a relative path, as repo paths, and
 * those its fixture copies bring in (copiedModules).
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
  return [...out, ...copiedModules(text)];
}

/**
 * The modules TEXT's fixture copies bring in (RISA-3085): backlog/backlog.mjs for each
 * copyBacklog call, and the repo paths each copyBacklog or copyLoops call names literally.
 * @param {string} text
 * @returns {string[]}
 */
export function copiedModules(text) {
  /** @type {string[]} */
  const out = [];
  for (const m of text.matchAll(COPY_CALL)) {
    if (/\bfunction\s*$/.test(text.slice(Math.max(0, (m.index ?? 0) - 20), m.index))) continue;
    if (m[1] === "copyBacklog") out.push("backlog/backlog.mjs");
    const args = callArgs(text, (m.index ?? 0) + m[0].length);
    for (const l of args.matchAll(MODULE_LITERAL)) out.push(posix.normalize(/** @type {string} */ (l[1])));
  }
  return out;
}

/**
 * TEXT's call arguments from START (just past the opening parenthesis) to its closing one.
 * @param {string} text @param {number} start
 */
function callArgs(text, start) {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return text.slice(start, i);
  }
  return text.slice(start);
}

/**
 * The tests that import a changed file directly, and the prompt tests naming a changed prompt
 * file (namesPrompt), sorted; the changed tests themselves left out.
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
  const prompts = changed.filter((f) => PROMPT_FILE.test(f));
  return tests
    .filter((t) => !own.has(t.file) && (entryImports(t).some(hits) || prompts.some((p) => namesPrompt(t, p))))
    .map((t) => t.file)
    .sort();
}

/**
 * importerTests past the slice check's cap (RISA-2416): each changed file's importers,
 * those of a file that alone has more than CAP dropped, so one widely imported module
 * (test-temp.mjs) sheds its hundreds and a module beside it keeps its own tests.
 * @param {string[]} changed files changed against the base
 * @param {{ file: string, text: string }[]} tests every test file and its text
 * A file whose importers stay within CAP but pass BOUND keeps its own and the cheapest by
 * SECONDS (boundTests, RISA-2597), `skipped` naming the rest and every test reaching it
 * through other modules; one whose importers stay within BOUND keeps them, then the cheapest
 * of those reaching it through others up to BOUND (RISA-3381), `skipped` naming the rest.
 * @param {number} cap
 * @param {number} [bound]
 * @param {Record<string, number>} [seconds]
 * @param {{ file: string, text: string }[]} [modules] every non-test module and its text, for
 *   the tests reaching a file through others (reachTests); none: its importers alone
 * @returns {{ tests: string[], dropped: number, skipped: string[] }} the kept tests, sorted,
 *   how many tests only a dropped file's importers named, and those past the bound
 */
export function cappedImporters(changed, tests, cap, bound = Infinity, seconds = {}, modules = []) {
  const own = new Set(changed);
  const kept = new Set();
  const gone = new Set();
  const past = new Set();
  const whole = new Set();
  for (const f of changed) {
    const hits = importerTests([f], tests).filter((t) => !own.has(t));
    if (hits.length > cap) for (const h of hits) gone.add(h);
    else {
      const b = boundTests([f], hits, bound, seconds);
      for (const h of b.kept) kept.add(h);
      const through = reachTests(f, tests, modules).filter((t) => !own.has(t) && !hits.includes(t));
      const t = b.skipped.length
        ? { kept: [], skipped: through }
        : boundTests([f], through, bound - hits.length, seconds);
      for (const h of [...b.skipped, ...t.skipped]) past.add(h);
      for (const h of t.kept) whole.add(h);
    }
  }
  return {
    tests: [...kept].sort(),
    dropped: [...gone].filter((t) => !kept.has(t)).length,
    skipped: [...past].filter((t) => !kept.has(t) && !gone.has(t) && !whole.has(t)).sort(),
  };
}

/**
 * The tests reaching FILE through any chain of MODULES' relative imports (RISA-2628), its
 * direct importers among them: what `vitest related` runs for it, read without Vitest.
 * @param {string} file @param {{ file: string, text: string }[]} tests
 * @param {{ file: string, text: string }[]} modules every non-test module and its text
 * @returns {string[]} sorted
 */
export function reachTests(file, tests, modules) {
  const reached = new Set([file]);
  let frontier = [file];
  while (frontier.length) {
    frontier = importerTests(frontier, modules).filter((m) => !reached.has(m));
    for (const m of frontier) reached.add(m);
  }
  return importerTests([...reached], tests);
}

/**
 * NAMED (tests naming a changed script or importing a deleted module) within BOUND
 * (RISA-2628): each changed module's importers among them bound on their own, as
 * cappedImporters bounds a file's, so a deleted module keeps its tests beside a script's
 * many; the rest (a script's tests) bound as one.
 * @param {string[]} changed @param {string[]} named
 * @param {{ file: string, text: string }[]} tests every test file and its text
 * @param {number} bound @param {Record<string, number>} seconds
 * @returns {{ kept: string[], skipped: string[] }} both sorted
 */
export function boundNamed(changed, named, tests, bound, seconds) {
  const entries = tests.filter((t) => named.includes(t.file));
  const kept = new Set();
  const past = new Set();
  const claimed = new Set();
  const add = (/** @type {{ kept: string[], skipped: string[] }} */ b) => {
    for (const t of b.kept) kept.add(t);
    for (const t of b.skipped) past.add(t);
  };
  for (const f of changed.filter((c) => !TEST_FILE.test(c))) {
    const hits = importerTests([f], entries);
    for (const t of hits) claimed.add(t);
    add(boundTests([f], hits, bound, seconds));
  }
  add(
    boundTests(
      changed,
      named.filter((t) => !claimed.has(t)),
      bound,
      seconds,
    ),
  );
  return { kept: [...kept].sort(), skipped: [...past].filter((t) => !kept.has(t)).sort() };
}

/** A test's path less its test suffix: loops/asks/asks.test.mjs → loops/asks/asks. @param {string} t */
const testStem = (t) => t.replace(TEST_FILE, "");
/** A file's path less its extension: loops/asks/asks.mjs → loops/asks/asks. @param {string} f */
const fileStem = (f) => f.replace(/\.[^./]*$/, "");

/**
 * TESTS (those a changed file reaches) within BOUND (RISA-2597): the changed files' own
 * tests (named like one: loops/asks/asks.test.mjs for loops/asks/asks.mjs, loops/landing/land.test.mjs for
 * loops/landing/land.sh) always, then the cheapest of the rest by SECONDS (ci/test-times.json's
 * files; an untimed test after the timed ones) until BOUND are kept; the rest skipped.
 * @param {string[]} changed @param {string[]} tests @param {number} bound
 * @param {Record<string, number>} seconds
 * @returns {{ kept: string[], skipped: string[] }} both sorted
 */
export function boundTests(changed, tests, bound, seconds) {
  if (tests.length <= bound) return { kept: [...tests].sort(), skipped: [] };
  const stems = new Set(changed.map(fileStem));
  const own = tests.filter((t) => stems.has(testStem(t)));
  const cost = (/** @type {string} */ t) => seconds[t] ?? Infinity;
  const rest = tests
    .filter((t) => !own.includes(t))
    .sort((a, b) => cost(a) - cost(b) || (a < b ? -1 : a > b ? 1 : 0));
  const room = Math.max(0, bound - own.length);
  return { kept: [...own, ...rest.slice(0, room)].sort(), skipped: rest.slice(room).sort() };
}

/**
 * REPO's ci/test-times.json files' seconds, or none, said once on stderr (RISA-2628): with
 * no table the bound keeps the first tests by name, not the cheapest.
 * @param {string} repo @param {(line: string) => void} [say] @returns {Record<string, number>}
 */
export function testSeconds(repo, say = console.error) {
  const path = join(repo, "ci/test-times.json");
  try {
    const files = JSON.parse(readFileSync(path, "utf8")).files;
    if (files && typeof files === "object" && !Array.isArray(files)) return files;
    throw new Error("it has no files table");
  } catch (e) {
    say(
      `importer-tests: can't read ${path} (${e instanceof Error ? e.message : String(e)}): past the bound, a file keeps its own tests and the first of the rest by name, not the cheapest`,
    );
    return {};
  }
}

/** A module's extension: what reachTests reads. */
const MODULE = /\.[cm]?[jt]sx?$/;

/** A file's extension, as a path names it: what makes a dotted token a path. */
const EXTENSION = /\.(?:[cm]?[jt]sx?|d\.ts|sh|json|md|ya?ml|sql|html|css)$/;
/** A path-like run in a line: a word, a dotted name or a relative or folder path. */
const PATHISH = /[\w.@-]+(?:\/[\w.@-]+)*/g;

/** @typedef {{ from: string, to: string }} Move a file git found moved */
/** @typedef {{ moved: Move[], followers: string[] }} Moves a diff's pure moves and the files only following them */
/**
 * @typedef {{ from: string, to: string, similarity: number | null, removed: string[], added: string[],
 *   binary: boolean, created: boolean, deleted: boolean }} FileDiff one file's part of a diff (from === to unless moved)
 */

/** A path's name without its extension: loops/land-fence.mjs → land-fence. @param {string} path */
const stem = (path) => posix.basename(path).replace(EXTENSION, "");

/** Whether a token is a path: it has a slash or a file's extension. @param {string} token */
const isPath = (token) => token.includes("/") || EXTENSION.test(token);

/**
 * LINE with each path in it made comparable across a move: a relative path resolved
 * against DIR (the file's own folder, given for a moved file), and a path whose name is a
 * moved file's (old or new) the move's mark.
 * @param {string} line @param {Move[]} moves @param {string | null} dir
 */
function canonical(line, moves, dir) {
  return line.replace(PATHISH, (token) => {
    if (!isPath(token)) return token;
    const path =
      dir !== null && (token.startsWith("./") || token.startsWith("../"))
        ? posix.normalize(posix.join(dir, token))
        : token;
    const s = stem(path);
    const i = s === "" ? -1 : moves.findIndex((m) => stem(m.from) === s || stem(m.to) === s);
    return i < 0 ? path : `\u0000move${i}\u0000`;
  });
}

/**
 * Whether a file's diff changes only paths: its removed and added lines, made comparable
 * (canonical), are the same lines; a moved file's relative paths resolve against its old
 * folder on the removed side and its new one on the added side. No changed line: only a
 * move at 100% is.
 * @param {FileDiff} d @param {Move[]} moves
 */
export function onlyPaths(d, moves) {
  if (d.binary || d.created || d.deleted) return false;
  if (!d.removed.length && !d.added.length) return d.from !== d.to && d.similarity === 100;
  if (d.removed.length !== d.added.length) return false;
  const moved = d.from !== d.to;
  const was = d.removed.map((l) => canonical(l, moves, moved ? posix.dirname(d.from) : null)).sort();
  const is = d.added.map((l) => canonical(l, moves, moved ? posix.dirname(d.to) : null)).sort();
  return was.every((l, i) => l === is[i]);
}

/** A diff's pure moves and followers, from its files' diffs. @param {FileDiff[]} diffs @returns {Moves} */
export function movesOf(diffs) {
  const all = diffs.filter((d) => d.from !== d.to).map((d) => ({ from: d.from, to: d.to }));
  const moved = all.filter((m) => {
    const d = diffs.find((x) => x.from === m.from && x.to === m.to);
    return d !== undefined && onlyPaths(d, all);
  });
  if (!moved.length) return { moved, followers: [] };
  const followers = diffs.filter((d) => d.from === d.to && onlyPaths(d, moved)).map((d) => d.to);
  return { moved, followers };
}

/**
 * CHANGED (a diff's files, read with no rename detection) less what MOVES drops: each pure
 * move's old path and each follower that isn't a test file; with TESTS (the unit step's,
 * RISA-3535) each test follower too, but one named like a moved file's old or new path.
 * @param {string[]} changed @param {Moves} moves @param {boolean} [tests] @returns {string[]}
 */
export function movedChanges(changed, { moved, followers }, tests = false) {
  const own = new Set(moved.flatMap((m) => [fileStem(m.from), fileStem(m.to)]));
  const dropped = (/** @type {string} */ f) => !TEST_FILE.test(f) || (tests && !own.has(testStem(f)));
  const drop = new Set([...moved.map((m) => m.from), ...followers.filter(dropped)]);
  return changed.filter((f) => !drop.has(f));
}

/**
 * A comment, a relative import's specifier (static, re-export, side-effect, or a dynamic
 * import's lone literal), or else a whole string, template or regex literal, so an import
 * written inside one (a fixture's text) is not read as the file's.
 */
const RELATIVE_IMPORT =
  /\/\/.*|\/\*[\s\S]*?\*\/|(?:\bfrom\s*|\bimport\s*(?:\(\s*(?=["'][^"'\n]*["']\s*[,)]))?)["'](\.\.?(?:\/[^"'\n]*)?)["']|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|(?<=[(=,:[!&|?{};]\s*)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\//g;

/** @param {string} path */
function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    // fallback: a path that can't be stat'ed is no file, which brokenImports reports
    return false;
  }
}

/**
 * The relative imports of FILES (repo paths under ROOT) that name no file (RISA-3628): a
 * test a move's check leaves to CI is never run here, and no type check reads it. An
 * extensionless specifier or a folder's resolves as importers do (EXTENSIONS), and a .js
 * one may name its TypeScript source.
 * @param {string} root @param {string[]} files
 * @returns {{ file: string, spec: string, path: string }[]}
 */
export function brokenImports(root, files) {
  /** @type {{ file: string, spec: string, path: string }[]} */
  const out = [];
  for (const file of files)
    for (const m of readFileSync(join(root, file), "utf8").matchAll(RELATIVE_IMPORT)) {
      const spec = m[1];
      if (spec === undefined) continue;
      const path = posix.join(posix.dirname(file), spec.replace(/[?#].*$/, ""));
      const source = path.replace(/\.([cm]?)js(x?)$/, ".$1ts$2");
      const found = [path, source].some((p) =>
        EXTENSIONS.some((e) => isFile(join(root, p + e)) || (e && isFile(join(root, p, `index${e}`)))),
      );
      if (!found) out.push({ file, spec, path });
    }
  return out;
}

/** The files of `git diff -U0 -M --no-prefix` output. @param {string} text @returns {FileDiff[]} */
export function parseDiff(text) {
  /** @type {FileDiff[]} */
  const out = [];
  /** @type {FileDiff | null} */
  let cur = null;
  let inHunk = false;
  for (const line of text.split("\n")) {
    const head = /^diff --git (\S+) (\S+)$/.exec(line);
    if (head) {
      cur = {
        from: head[1] ?? "",
        to: head[2] ?? "",
        similarity: null,
        removed: [],
        added: [],
        binary: false,
        created: false,
        deleted: false,
      };
      out.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    if (inHunk && line.startsWith("-")) cur.removed.push(line.slice(1));
    else if (inHunk && line.startsWith("+")) cur.added.push(line.slice(1));
    else if (line.startsWith("@@")) inHunk = true;
    else if (inHunk) continue;
    else if (line.startsWith("rename from ")) cur.from = line.slice(12);
    else if (line.startsWith("rename to ")) cur.to = line.slice(10);
    else if (line.startsWith("similarity index ")) cur.similarity = Number.parseInt(line.slice(17), 10);
    else if (line.startsWith("new file mode")) cur.created = true;
    else if (line.startsWith("deleted file mode")) cur.deleted = true;
    else if (line.startsWith("Binary files")) cur.binary = true;
  }
  return out;
}

/**
 * The Moves of ROOT's diff against BASE (`BASE...HEAD`), among CHANGED only (a slice's
 * own changes when it merged the trunk); null when git can't tell.
 * @param {string} root @param {string} base @param {string[]} changed @returns {Moves | null}
 */
export function repoMoves(root, base, changed) {
  if (!changed.length) return { moved: [], followers: [] };
  const r = spawnSync(
    "git",
    [
      "-C",
      root,
      "diff",
      "-U0",
      "-M",
      "--no-prefix",
      "--no-color",
      "--no-ext-diff",
      `${base}...HEAD`,
      "--",
      ...changed,
    ],
    { encoding: "utf8", maxBuffer: 64 << 20 },
  );
  if (r.status !== 0) return null;
  const own = new Set(changed);
  return movesOf(parseDiff(r.stdout).filter((d) => own.has(d.from) && own.has(d.to)));
}

/**
 * REPO's tracked test files and, read when asked, its non-test modules, each with its text.
 * @param {string} repo
 */
export function repoTexts(repo) {
  const ls = spawnSync("git", ["-C", repo, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 << 20 });
  if (ls.status !== 0) {
    console.error(`importer-tests: can't list the test files in ${repo} (${ls.stderr.trim()})`);
    process.exit(2);
  }
  const files = ls.stdout.split("\0");
  /** @param {string[]} list @returns {{ file: string, text: string }[]} */
  const read = (list) => {
    const out = [];
    for (const file of list)
      try {
        out.push({ file, text: readFileSync(join(repo, file), "utf8") });
      } catch {
        // deleted in the working tree
      }
    return out;
  };
  return {
    tests: read(files.filter((f) => TEST_FILE.test(f))),
    modules: () => read(files.filter((f) => MODULE.test(f) && !TEST_FILE.test(f))),
  };
}

/**
 * The CLI: importerTests (cappedImporters with CAP, and BOUND) on the repo's tracked test
 * files, read once each; NAMED (tests naming a changed script) bounded too.
 * @param {string} repo @param {string[]} changed @param {number | null} cap
 * @param {number | null} bound @param {string[]} named
 */
function cli(repo, changed, cap, bound, named) {
  const { tests, modules } = repoTexts(repo);
  if (cap === null) return console.log(importerTests(changed, tests).join(" "));
  if (bound === null) {
    const r = cappedImporters(changed, tests, cap);
    return console.log(`${r.tests.join(" ")}\n${r.dropped}`);
  }
  const seconds = testSeconds(repo);
  const r = cappedImporters(changed, tests, cap, bound, seconds, modules());
  const n = boundNamed(changed, named, tests, bound, seconds);
  console.log([r.tests, [r.dropped], r.skipped, n.kept, n.skipped].map((l) => l.join(" ")).join("\n"));
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  let repo = ".";
  /** @type {number | null} */
  let cap = null;
  /** @type {number | null} */
  let bound = null;
  /** @type {string[]} */
  let named = [];
  /** @type {string | null} */
  let moves = null;
  for (let i = 0; i < args.length; i += 2) {
    const v = args[i + 1];
    if (args[i] === "--repo" && v) repo = v;
    else if (args[i] === "--cap" && v && /^\d+$/.test(v)) cap = Number(v);
    else if (args[i] === "--bound" && v && /^\d+$/.test(v)) bound = Number(v);
    else if (args[i] === "--named" && v !== undefined) named = v.split(" ").filter(Boolean);
    else if (args[i] === "--moves" && v) moves = v;
    else {
      console.error(
        'usage: importer-tests.mjs [--repo DIR] [--cap N [--bound K [--named "TESTS"]] | --moves BASE] < changed-files',
      );
      process.exit(2);
    }
  }
  let piped = "";
  for await (const chunk of process.stdin) piped += chunk;
  const changed = piped.split("\n").filter(Boolean);
  if (moves !== null) {
    const found = repoMoves(repo, moves, changed);
    if (!found) {
      console.error(`importer-tests: can't read the moves of ${repo}'s diff against ${moves}`);
      process.exit(2);
    }
    const kept = movedChanges(changed, found, true);
    if (kept.length) console.log(kept.join("\n"));
    const left = found.followers.filter((f) => TEST_FILE.test(f) && !kept.includes(f));
    const broken = brokenImports(repo, left);
    for (const b of broken)
      console.error(
        `importer-tests: ${b.file}, a move's follower left to CI, imports "${b.spec}", which names no file (tried ${b.path})`,
      );
    if (broken.length) process.exitCode = 3;
  } else if (bound !== null && cap === null) {
    console.error("importer-tests: --bound needs --cap");
    process.exit(2);
  } else cli(repo, changed, cap, bound, named);
}
