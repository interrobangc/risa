// check-tooling.mjs: the check's tooling step, which check-hook.sh runs after the
// project's check passed and the check plan said the diff touches the tooling.
// The Vitest projects of the config's testProjects.tooling (and its
// browserHarness with --harness: the plan decided), under the check's rerun
// rules, reporting to the check's state directory as the project's check does.
// The tests `pnpm test:tooling` runs (tooling-tests.mjs), without its lint (the
// check's static steps linted everything) and without the check plan (decided).
//
//   node check-tooling.mjs [--harness] [--state DIR] [--rerun-max N] [--file F]… [--ran] [--hook-ran P]… [--diff BASE [--diff-files FILE]]
//
// With --file (check-hook.sh, after a slice's own check: its Check files), only
// those files of the projects; a file in none of them runs nothing, and passes.
// With --ran too, those files already passed a run of their own (the slice's unit
// step, RISA-1021): any the projects hold (Vitest's own list) is skipped, and one
// the projects don't hold has nothing to run, so once the list answers no Vitest
// run starts, in one line (RISA-1369): a Check file that is also a tooling test
// (Risa's own repo) runs once. A list that fails runs the files as before.
// With --hook-ran (check-hook.sh, after the project's check hook: the projects
// it wrote to its state's `projects`, RISA-1273), those Vitest projects already
// ran in full and passed in the hook: they're skipped, in one line, so a full
// check of Risa's own repo, whose `pnpm check` runs its tooling tests, runs them once.
//
// With --diff BASE (check-hook.sh, after a slice's Check field that is a command, as
// `pnpm docs:budget`: no Check files to narrow to; RISA-1515), only the tooling
// tests the slice's diff against BASE reaches (diffTests): a changed test itself, a
// changed module's importers (one hop, importer-tests.mjs), a changed script's tests
// (check-plan.mjs's runsScript), the
// guard tests listing a changed file's folder (a prompt's Markdown: those alone); other Markdown none; a root config or lint-rule file
// (CONFIG_FILES, RISA-2396) its readers (CONFIG_CAP at most, whatever else the diff picks,
// RISA-3121), then the cheapest by ci/test-times.json up to CONFIG_CAP in all, naming the
// readers and the count left to the wave's CI run (and marking the check capped,
// RISA_CHECK_CAPPED). A change it can't place (a module no test imports, a
// script no test runs, any other file) or a diff it can't read runs them all, as before.
// With --diff-files FILE too, the diff is FILE's files, one a line: a slice's own
// changes when it merged the trunk (lib.sh: slice_own_changes, RISA-1474).
//
// With --ci-ref BRANCH (check-hook.sh, on a slice or quick check, never the full one;
// RISA-3664), a selection that is the whole tooling tests (--diff unread or unplaced, or
// --wide: the hook's changed script no test names, its own guard tests as --own) runs only
// the diff's own tests and the guard tests here, then asks CI's unit tier for the rest
// (`risa ci run unit --ref BRANCH --wait`), whose verdict is the step's (wideStep). CI
// unreachable or giving no verdict: it says so, and the whole tooling tests run here.
// With --lease "<kind> <N> <pid>" too (check-hook.sh: the lease `lease.sh run` holds for the
// check, RISA_LEASE_HELD; RISA-3674), the step gives that lease back once its own tests
// passed, so CI's wait holds no check slot, and takes a check lease again before the whole
// tooling tests run here.
//
// No tooling tests in the config (testProjects.tooling unset): the project has
// none, so the step runs nothing and passes (tooling-tests.mjs too). First, the
// project-data check (project-check.mjs): its failure fails the step with its
// lines (step `tooling`), and no test runs.
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  GUARD_TESTS,
  guardTests,
  helpTests,
  isDocsFile,
  prdTests,
  runsScript,
  startsCommand,
} from "./check-plan.mjs";
import { isPromptText } from "./package-diff.mjs";
import { loadConfig } from "./config/config.mjs";
import { readTableFiles, TABLE_FILE } from "./dispatch/load-gate.mjs";
import { boundTests, importerTests, movedChanges, repoMoves } from "./importer-tests.mjs";
import { isMain } from "./shared/is-main.mjs";
import { ROUTE_FILES, USAGE_TS, repoOptionChanges, repoUsageChange } from "./prd-commands.mjs";
import { testLoad } from "./test-support/test-limits.mjs";
import { PROGRESS, streamed, unhandledError, vitestTimeouts } from "./tooling-run.mjs";

export {
  commandFiles,
  diffHunks,
  helpCommands,
  namesCommand,
  optionChange,
  usageChange,
} from "./prd-commands.mjs";
export { unhandledError } from "./tooling-run.mjs";

/** A test file. */
const TEST_FILE = /\.(test|spec)\.[^/]*$/;
/** A module: its tests import it. */
const MODULE = /\.[cm]?[jt]sx?$/;
/** Where a script's tests are found by their text (check-plan.mjs's SCRIPT_DIRS). */
const SCRIPT_DIRS = ["loops", "ci", "bin"];
/**
 * A data file in a folder outside SCRIPT_DIRS (not the root's package.json or tsconfig.json):
 * its readers name its path. One in SCRIPT_DIRS stays with runsScript, which finds the
 * tests reading it by a name relative to their own folder (fixture-project/risa.json).
 */
const DATA = /^(?!(?:loops|ci|bin)\/)[^/]+\/.+\.json$/;
/**
 * A data file's tests (RISA-2405): those naming its path, and those importing a module
 * naming it.
 * @param {string} f
 * @param {{ file: string, text: string }[]} tests
 * @param {{ file: string, text: string }[]} modules
 */
const dataTests = (f, tests, modules) => [
  ...tests.filter((t) => t.text.includes(f)).map((t) => t.file),
  ...importerTests(
    modules.filter((m) => m.text.includes(f)).map((m) => m.file),
    tests,
  ),
];
/**
 * The root config and lint-rule files (RISA-2396): the check's static step reads them (the
 * type check, the lint), and few tests do, but each reached the whole tooling suite (536
 * files, a slice check past its budget). A change to one runs its readers (configTests) and
 * the cheapest of the rest by ci/test-times.json, CONFIG_CAP in all (the readers kept past it,
 * RISA-3121); the wave's CI run runs the rest. package.json and vitest.config.mjs, which decide how every test runs, are not here.
 */
export const CONFIG_FILES = ["tsconfig.json", "eslint.config.mjs", "loops/checks/lint-rules.ts"];
/** The most tooling test files a config change alone selects (RISA-2396). */
export const CONFIG_CAP = 12;
/**
 * A config file's readers: the tests importing it or naming its path, and those importing
 * a module naming it (dataTests), but this module, which names them to select for them:
 * its importers (loops/check-hook.test.mjs, 80 s) read no config.
 * @param {string} f
 * @param {{ file: string, text: string }[]} tests
 * @param {{ file: string, text: string }[]} modules
 */
const configTests = (f, tests, modules) => [
  ...importerTests([f], tests),
  ...dataTests(
    f,
    tests,
    modules.filter((m) => m.file !== "loops/check-tooling.mjs"),
  ),
];
/**
 * The tooling tests a slice's diff reaches (RISA-1515), for a slice check with no Check
 * files to narrow its tooling step to: each changed test file; a changed module's
 * importers (one hop, importer-tests.mjs); a changed script's tests (runsScript); a changed route table or
 * lookup (ROUTE_FILES) its importers' tests and every test starting a command by the front
 * door (check-plan.mjs's startsCommand, RISA-1940); the
 * help-text module (USAGE_TS) its importers' tests and, changed only in its usage text
 * (`usage`, prd-commands.mjs's usageChange), the tests prdTests picks for those help
 * lines, else every test starting a command; a command file in `help` (its options or usage
 * lines changed, prd-commands.mjs's repoOptionChanges) the help tests reading its text
 * too (check-plan.mjs's helpTests, RISA-2393); the
 * guard tests listing a changed file's folder (GUARD_TESTS); a JSON file in a folder
 * the tests naming its path or importing a module (`modules`) naming it (dataTests,
 * RISA-2405); a prompt's words (package-diff.mjs's isPromptText, RISA-2659) the guard tests
 * alone; docs (other Markdown and docs/context-map.json, isDocsFile, RISA-2444) none: the
 * static step's context check reads the map. A deleted
 * module or script goes the same way, its importers still naming it, and a deleted test
 * file (one not among TESTS) places nothing (RISA-1574). `full` with the files it can't
 * place (a module no test imports, a script no test runs, any other
 * file): the whole tooling tests run. A move (`moves`, importer-tests.mjs, RISA-2572): a pure
 * move's old path and the files that only follow it (not a test) place nothing, so a
 * move reaches only the moved file's own tests and its importers'. A config file
 * (CONFIG_FILES, RISA-2396): its readers (configTests; its own test, as
 * loops/checks/lint-rules.test.mjs, first), `cap` of them at most, whatever the other
 * changes picked (RISA-3121), and then the cheapest tests by `seconds`
 * (ci/test-times.json's files; untimed ones last) until `cap` files are picked, the
 * other changes' tests, the guard tests and the readers counted in it; `left` names the
 * tests it leaves to the wave's CI run, `unread` the readers among them.
 * @param {string[]} changed files changed against the base, deleted ones too
 * @param {{ file: string, text: string }[]} tests every test file and its text
 * @param {{ usage?: import("./prd-commands.mjs").PrdChange | null, help?: string[], guards?: { test: string, reads: RegExp }[], modules?: { file: string, text: string }[], moves?: import("./importer-tests.mjs").Moves | null, seconds?: Record<string, number>, cap?: number }} [opts]
 * @returns {{ mode: "narrow", tests: string[], left?: string[], unread?: string[] } | { mode: "full", unplaced: string[] }}
 */
export function diffTests(
  changed,
  tests,
  {
    usage = null,
    help = [],
    guards = GUARD_TESTS,
    modules = [],
    moves = null,
    seconds = {},
    cap = CONFIG_CAP,
  } = {},
) {
  if (moves) changed = movedChanges(changed, moves);
  /** @type {Set<string>} */
  const picked = new Set();
  /** @type {string[]} */
  const unplaced = [];
  /** @type {string[]} */
  const configs = [];
  const have = new Set(tests.map((t) => t.file));
  for (const f of changed) {
    if (isDocsFile(f) || isPromptText(f)) continue;
    if (CONFIG_FILES.includes(f)) {
      configs.push(f);
      continue;
    }
    /** @type {string[]} */
    let hits;
    if (TEST_FILE.test(f)) {
      if (have.has(f)) picked.add(f);
      continue;
    }
    if (ROUTE_FILES.includes(f))
      hits = [...importerTests([f], tests), ...tests.filter(startsCommand).map((t) => t.file)];
    else if (f === USAGE_TS)
      hits = [
        ...importerTests([f], tests),
        ...(usage ? prdTests(tests, usage) : tests.filter(startsCommand)).map((t) => t.file),
      ];
    else if (MODULE.test(f)) hits = importerTests([f], tests);
    else if (DATA.test(f)) hits = dataTests(f, tests, modules);
    else if (SCRIPT_DIRS.includes(f.split("/")[0] ?? "") && f.includes("/"))
      hits = tests.filter((t) => runsScript(t, f)).map((t) => t.file);
    else hits = [];
    if (!hits.length) unplaced.push(f);
    else if (help.includes(f)) hits = [...hits, ...helpTests(tests, [f]).map((t) => t.file)];
    for (const h of hits) picked.add(h);
  }
  if (unplaced.length) return { mode: "full", unplaced };
  for (const g of guardTests(
    changed.filter((f) => !isDocsFile(f)),
    [...have],
    guards,
  ))
    picked.add(g);
  if (!configs.length) return { mode: "narrow", tests: [...picked].sort() };
  const room = () => Math.max(0, cap - picked.size);
  const readers = [...new Set(configs.flatMap((f) => configTests(f, tests, modules)))].filter(
    (t) => !picked.has(t),
  );
  const { kept, skipped } = boundTests(configs, readers, cap, seconds);
  for (const t of kept) picked.add(t);
  const cost = (/** @type {string} */ t) => seconds[t] ?? Infinity;
  const rest = [...have]
    .filter((t) => !picked.has(t))
    .sort((a, b) => cost(a) - cost(b) || (a < b ? -1 : a > b ? 1 : 0));
  for (const t of rest.slice(0, room())) picked.add(t);
  return {
    mode: "narrow",
    tests: [...picked].sort(),
    left: [...have].filter((t) => !picked.has(t)).sort(),
    unread: skipped,
  };
}

/**
 * The diff's own tooling tests (RISA-3664): its changed test files still tracked and the
 * guard tests its changes select, for a whole-suite selection that runs only those here.
 * The diff as repoDiffTests reads it (LIST's files, else `BASE...HEAD`); unread, none.
 * @param {string} root
 * @param {string} base
 * @param {string} [list]
 * @returns {string[]}
 */
export function diffOwnTests(root, base, list) {
  const git = (/** @type {string[]} */ ...args) =>
    spawnSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 << 20 });
  let text;
  if (list)
    try {
      text = readFileSync(list, "utf8");
    } catch {
      // fallback: an unreadable list: no own tests, CI runs them all
      return [];
    }
  else {
    const diff = git("diff", "--name-only", "--no-renames", `${base}...HEAD`);
    if (diff.status !== 0) return [];
    text = diff.stdout;
  }
  const ls = git("ls-files", "-z");
  if (ls.status !== 0) return [];
  const tracked = ls.stdout.split("\0").filter((f) => TEST_FILE.test(f));
  const have = new Set(tracked);
  const changed = text.split("\n").filter(Boolean);
  const own = changed.filter((f) => have.has(f));
  const guards = guardTests(
    changed.filter((f) => !isDocsFile(f)),
    tracked,
  );
  return [...new Set([...own, ...guards])].sort();
}

/** The CI tier a whole-suite selection goes to (RISA-3664). */
export const WIDE_TIER = "unit";
/**
 * `risa ci run --wait`'s exits that are a verdict (ci/ci-io.mjs's EXIT). A flake passed on
 * its rerun and a tier past its seconds ceiling only warn (AGENTS.md), so they pass; any
 * other exit (infra, unknown, a refusal, the wait's timeout) is no verdict.
 * @type {Record<number, string>}
 */
const CI_VERDICTS = { 0: "green", 1: "brake", 2: "file", 3: "flake", 6: "time" };
const CI_PASSES = [0, 3, 6];

/**
 * The minutes the CI wait blocks (`--wait`): under twice the slice check's hard limit
 * (check-run.sh), the most of a lease wait it leaves out of the budget.
 */
const CI_WAIT_MIN = 30;
/** The milliseconds between two beats of the CI wait (ciWaitBeat). */
const CI_BEAT_MS = 15_000;
/**
 * One beat of the CI wait in a check (STATE, check-run.sh's state directory), as lease.sh's
 * lease_wait_beat writes a queued take's: "<pid> ci <seconds waited>" to its lease-wait file,
 * so the wait is neither silence nor budget (RISA-1209, RISA-3066). No state, none.
 * @param {string} state
 * @param {number} seconds
 */
function ciWaitBeat(state, seconds) {
  if (!state || !existsSync(state)) return;
  const f = join(state, "lease-wait");
  try {
    writeFileSync(`${f}.${process.pid}`, `${process.pid} ci ${seconds}\n`);
    renameSync(`${f}.${process.pid}`, f);
  } catch {
    // fallback: an unwritable state: the wait counts as the check's own time
  }
}

// lease.sh, spawned straight: a shell-started module reaches no .ts file (checks/lease.ts).
const LEASE_SH = fileURLToPath(new URL("./lease.sh", import.meta.url));

/**
 * Take a KIND lease again (RISA-3674), as checks/lease.ts's takeLease does: a `lease.sh hold`
 * child, watching this process, holds it until the returned release closes its stdin.
 * Rejects if lease.sh exits before it prints its lease.
 * @param {string} kind
 * @param {{ label: string, env?: NodeJS.ProcessEnv }} opts
 * @returns {Promise<() => Promise<void>>}
 */
function holdLease(kind, { label, env = process.env }) {
  if (env.RISA_LEASES === "off") return Promise.resolve(async () => {});
  const child = spawn("bash", [LEASE_SH, "hold", kind, "--label", label, "--watch", String(process.pid)], {
    env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const gone = new Promise((resolve) => child.once("exit", resolve));
  let exited = false;
  void gone.then(() => (exited = true));
  const release = async () => {
    if (exited) return;
    child.stdin.end();
    await gone;
  };
  return new Promise((resolve, reject) => {
    let out = "";
    let done = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (!done && /^lease \d+ .+$/m.test(out)) {
        done = true;
        resolve(release);
      }
    });
    child.once("close", (code, signal) => {
      if (done) return;
      done = true;
      reject(new Error(`no ${kind} lease: lease.sh exited with ${code ?? signal}`));
    });
    child.once("error", (e) => {
      if (done) return;
      done = true;
      reject(e);
    });
  });
}

/**
 * Give back the check's lease LEASE ("<kind> <N> <pid>", lease.sh run's RISA_LEASE_HELD) for
 * the CI wait (RISA-3674): `lease.sh give`, which keeps the check's record for `lease wait`.
 * True when given; none, a malformed one or a refusal (its line said why): false.
 * @param {string} lease
 * @param {NodeJS.ProcessEnv} env
 */
function giveLease(lease, env) {
  const [kind, n, pid] = lease.trim().split(/\s+/);
  if (!kind || !/^\d+$/.test(n ?? "") || !/^\d+$/.test(pid ?? "")) return false;
  const r = spawnSync("bash", [LEASE_SH, "give", kind, n, "--pid", pid], {
    env,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (r.status !== 0) {
    console.log(
      `tooling: couldn't give the ${kind} lease back (exit ${r.status ?? r.signal}), so CI's wait holds it`,
    );
    return false;
  }
  console.log(`tooling: the check gives its ${kind} lease back while CI's ${WIDE_TIER} tier runs`);
  return true;
}

/**
 * A slice check whose tooling selection is the whole tooling tests (RISA-3664: 581 files,
 * 36 minutes at load ~31): `own` (the diff's own tests and the guard tests) run here by
 * `local`, then CI's unit tier runs the rest on the branch's tip (`risa ci run unit --ref
 * REF --wait`, its lines streamed), and its verdict is the step's: a failure goes into the
 * state's `failed` as the command's text. A local failure asks no CI run. RISA_CHECK_CI=0,
 * no branch, no origin remote, or CI giving no verdict: one line why, and null. The wait
 * beats the check's lease-wait file (ciWaitBeat), so check-run.sh's silence limit and budget
 * leave it out, and is bounded by CI_WAIT_MIN. With `lease` (the check's, RISA-3674) the wait
 * holds no check lease: given back after the local part (giveLease), and before null (the whole
 * tooling tests run here) a check lease is taken again, its release put on `held` for the caller.
 * @param {{ ref: string, own: string[], local: (files: string[]) => Promise<number>, root: string, state?: string, lease?: string, held?: (() => Promise<void>)[], env?: NodeJS.ProcessEnv }} opts
 * @returns {Promise<number | null>} the step's exit code, or null: the whole tooling tests run here
 */
export async function wideStep({
  ref,
  own,
  local,
  root,
  state = "",
  lease = "",
  held = [],
  env = process.env,
}) {
  const here = (/** @type {string} */ why) => {
    console.log(`tooling: ${why}, so the whole tooling tests run here, as before`);
    return null;
  };
  if (env.RISA_CHECK_CI === "0") return here("RISA_CHECK_CI=0 keeps a whole-suite selection local");
  if (!ref) return here("the check can't name the branch for CI's run (a detached HEAD)");
  if (spawnSync("git", ["-C", root, "remote", "get-url", "origin"], { stdio: "ignore" }).status !== 0)
    return here("the repo has no origin remote for CI's run");
  if (own.length) {
    console.log(
      `tooling: the selection is the whole tooling tests: the step runs the diff's own tests and the guard tests here (${own.join(" ")}), then asks CI's ${WIDE_TIER} tier for the rest`,
    );
    const code = await local(own);
    if (code !== 0) {
      console.log("tooling: the diff's own tests failed here, so no CI run is asked");
      return code;
    }
  } else
    console.log(
      `tooling: the selection is the whole tooling tests and the diff has no test of its own: the step asks CI's ${WIDE_TIER} tier for them`,
    );
  const args = ["ci", "run", WIDE_TIER, "--ref", ref, "--wait", String(CI_WAIT_MIN)];
  const given = Boolean(lease) && giveLease(lease, env);
  console.log(`tooling: risa ${args.join(" ")}`);
  const started = Date.now();
  const beat = () => ciWaitBeat(state, Math.round((Date.now() - started) / 1000));
  beat();
  const beating = setInterval(beat, CI_BEAT_MS);
  const exit = await new Promise((done) => {
    const child = spawn("risa", args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (b) => process.stdout.write(b));
    child.stderr.on("data", (b) => process.stdout.write(b));
    child.on("error", (e) => done(e.message));
    child.on("close", (code, signal) => done(code ?? signal));
  }).finally(() => {
    clearInterval(beating);
    beat();
  });
  const kind = typeof exit === "number" ? CI_VERDICTS[exit] : undefined;
  if (typeof exit !== "number" || !kind) {
    const why = `CI gave no verdict (risa ci run exited ${exit}: unreachable, infra, unknown, refused or past its wait)`;
    if (given) {
      console.log(`tooling: ${why}: the check takes a check lease again to run the whole tooling tests`);
      try {
        held.push(await holdLease("check", { label: `pnpm check: whole tooling tests of ${ref}`, env }));
      } catch (e) {
        console.log(
          `tooling: no check lease again (${/** @type {Error} */ (e).message}), so they run without one`,
        );
      }
    }
    return here(why);
  }
  if (CI_PASSES.includes(exit)) {
    console.log(`tooling: CI's ${WIDE_TIER} tier passed (${kind})`);
    return 0;
  }
  if (state) appendFileSync(join(state, "failed"), `risa ${args.join(" ")}\n`);
  console.log(
    `tooling: CI's ${WIDE_TIER} tier failed (${kind}, its failures above): fix them, then check again`,
  );
  return exit;
}

/**
 * The line saying what a capped config change's run leaves to the wave's CI run (RISA-2396):
 * the readers it leaves out by name (RISA-3121), then the count of the rest.
 * @param {string[]} left every test left out
 * @param {string[]} [unread] the readers among them
 * @returns {string}
 */
export function cappedLine(left, unread = []) {
  const named = unread.length ? `${unread.length} file(s) reading it (${unread.join(" ")}) and ` : "";
  return `tooling: the slice changes a root config or lint-rule file (${CONFIG_FILES.join(", ")}), which the static step's type check and lint read: past the files reading it, the step fills its cap of ${CONFIG_CAP} test files with the cheapest by ${TABLE_FILE} and leaves ${named}${left.length - unread.length} other(s) to the wave's CI run`;
}

/**
 * diffTests on ROOT's diff against BASE (`BASE...HEAD`, as check-hook.sh reads it) and
 * its tracked test files; null when git can't tell, so every tooling test runs. With
 * LIST (a file's path), its files, one a line, stand for the diff (RISA-1474).
 * @param {string} root
 * @param {string} base
 * @param {string} [list]
 * @returns {ReturnType<typeof diffTests> | null}
 */
export function repoDiffTests(root, base, list) {
  const git = (/** @type {string[]} */ ...args) =>
    spawnSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 << 20 });
  let listed;
  if (list)
    try {
      listed = readFileSync(list, "utf8");
    } catch {
      // fallback: an unreadable list: every tooling test runs
      return null;
    }
  const diff = listed === undefined ? git("diff", "--name-only", "--no-renames", `${base}...HEAD`) : null;
  const ls = git("ls-files", "-z");
  if ((diff && diff.status !== 0) || ls.status !== 0) return null;
  const changed = (listed ?? diff?.stdout ?? "").split("\n").filter(Boolean);
  const moves = repoMoves(root, base, changed);
  const usage = changed.includes(USAGE_TS) ? repoUsageChange(root, base) : null;
  const files = ls.stdout.split("\0");
  const read = (/** @type {string[]} */ names) =>
    names.flatMap((file) => {
      try {
        return [{ file, text: readFileSync(join(root, file), "utf8") }];
      } catch {
        // fallback: deleted in the working tree: no text to read
        return [];
      }
    });
  const tests = read(files.filter((f) => TEST_FILE.test(f)));
  const config = changed.some((f) => CONFIG_FILES.includes(f));
  // The modules a changed data or config file's readers are among, read only for one.
  const modules =
    config || changed.some((f) => DATA.test(f))
      ? read(files.filter((f) => MODULE.test(f) && !TEST_FILE.test(f)))
      : [];
  return diffTests(changed, tests, {
    usage,
    help: repoOptionChanges(root, base, changed),
    modules,
    moves,
    seconds: config ? testSeconds(root) : {},
  });
}

/**
 * ROOT's ci/test-times.json files' seconds (a config change's cheapest tests, RISA-2396),
 * or none, said once: the cap then keeps the first tests by name.
 * @param {string} root
 * @returns {Record<string, number>}
 */
function testSeconds(root) {
  try {
    return /** @type {Record<string, number>} */ (readTableFiles(root));
  } catch {
    // fallback: an unreadable table: said below, and the first tests by name
  }
  console.log(`tooling: can't read ${TABLE_FILE}, so the config change's capped tests are the first by name`);
  return {};
}

/**
 * The failed test files of a Vitest JSON report, relative to cwd, sorted; none
 * from an unreadable report. The core's copy of the project's check-failed.mjs (a
 * small pure module both sides use is copied, not shared).
 * @param {string} text
 * @param {string} cwd
 * @returns {string[]}
 */
export function failedFiles(text, cwd) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    // fallback: an unreadable report names no failed file
    return [];
  }
  if (!Array.isArray(report?.testResults)) return [];
  const names = report.testResults
    .filter((/** @type {any} */ r) => r?.status === "failed" && typeof r.name === "string")
    .map((/** @type {any} */ r) => (isAbsolute(r.name) ? relative(cwd, r.name) : r.name));
  return [...new Set(names)].sort();
}

/**
 * A Vitest JSON report's slowest test files, by each file's start and end time,
 * slowest first, names relative to cwd; none from an unreadable report. The core's
 * copy of the project's check-failed.mjs's.
 * @param {string} text
 * @param {string} cwd
 * @param {number} [n]
 * @returns {{ name: string, seconds: number }[]}
 */
export function slowestFiles(text, cwd, n = 10) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    // fallback: an unreadable report names no slow file
    return [];
  }
  if (!Array.isArray(report?.testResults)) return [];
  return report.testResults
    .filter(
      (/** @type {any} */ r) =>
        typeof r?.name === "string" &&
        Number.isFinite(r.startTime) &&
        Number.isFinite(r.endTime) &&
        r.endTime >= r.startTime,
    )
    .map((/** @type {any} */ r) => ({
      name: isAbsolute(r.name) ? relative(cwd, r.name) : r.name,
      seconds: Math.round((r.endTime - r.startTime) / 100) / 10,
    }))
    .sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name))
    .slice(0, n);
}

/**
 * The projects the check's tooling step runs: the config's testProjects.tooling,
 * and its browserHarness when the check plan asked for it. Null when the config
 * names no tooling tests: the project has none, so the step has nothing to run.
 * @param {Record<string, any>} config
 * @param {boolean} harness
 * @returns {string[] | null}
 */
export function checkProjects(config, harness) {
  const { tooling, browserHarness } = config.testProjects ?? {};
  if (!tooling) return null;
  return harness && browserHarness ? [...tooling, browserHarness] : [...tooling];
}

/**
 * The files of `files` the projects hold, by Vitest's own list (`vitest list
 * --filesOnly`), as given; null when the list fails, so each file runs as before.
 * @param {{ root: string, projects: string[], files: string[], vitest?: string }} opts
 * @returns {string[] | null}
 */
export function projectFiles({ root, projects, files, vitest }) {
  if (!files.length) return [];
  const work = mkdtempSync(join(tmpdir(), `tooling-list-rt${process.pid}-`));
  const out = join(work, "list.json");
  try {
    const r = spawnSync(
      vitest ?? join(root, "node_modules/.bin/vitest"),
      ["list", "--filesOnly", `--json=${out}`, ...projects.flatMap((p) => ["--project", p]), ...files],
      { cwd: root, encoding: "utf8" },
    );
    if (r.status !== 0) return null;
    const listed = new Set(
      JSON.parse(readFileSync(out, "utf8")).map((/** @type {any} */ e) =>
        normalize(isAbsolute(e.file) ? relative(root, e.file) : e.file),
      ),
    );
    return files.filter((f) => listed.has(normalize(f)));
  } catch {
    // fallback: a list that fails runs each file as before
    return null;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * The check's tooling step: the tooling tests under the check's rerun rules. A
 * failed run reruns only its failed files, once, one at a time; a pass there
 * passes the step and names them as flakes. No rerun after an unhandled error (no
 * file owns it) or past `rerunMax` failed files. With a state directory, writes
 * `step` (tooling) and adds to `failed` and `flaky`, as the project's check does,
 * to `timed-out` (the failed files that only timed out, in the rerun too when there
 * was one: tooling-run.mjs, RISA-3217) and to `times` (`<seconds> tooling`, the rerun included) and `slowest` (the
 * first run's ten slowest files, `<seconds> <file>` lines). With `files`, only
 * those files of the projects (none of them there: nothing runs, and it passes);
 * with `ran` too, those files already passed on their own: the projects' own
 * among them are skipped and the rest have nothing to run, so once Vitest's list
 * answers no Vitest run starts, in one line, and it passes (RISA-1369). With
 * `hookRan`, projects the project's check hook already ran in full and passed:
 * they're skipped, in one line (none left: nothing runs, and it passes).
 *
 * The rerun's Vitest limits (test-limits.mjs) scale for the higher of the load
 * `load` read before the first run and the load it reads before the rerun, passed
 * as RISA_TEST_LOAD (RISA-1088): a rerun of files that timed out under load never
 * gets lower limits than the run they failed in. The first run reads its own.
 * @param {{ root: string, projects: string[], files?: string[], ran?: boolean, hookRan?: string[], state?: string, rerunMax?: number, vitest?: string, load?: () => number | null }} opts
 * @returns {Promise<number>} the step's exit code
 */
export async function toolingStep({
  root,
  projects,
  files = [],
  ran = false,
  hookRan = [],
  state = "",
  rerunMax = 20,
  vitest,
  load = testLoad,
}) {
  const bin = vitest ?? join(root, "node_modules/.bin/vitest");
  // Tagged with this pid as test-temp.mjs names its dirs, so a check killed before
  // the finally below (a stopped check) leaves one that the next test run sweeps.
  const work = mkdtempSync(join(tmpdir(), `tooling-step-rt${process.pid}-`));
  const record = (/** @type {string} */ kind, /** @type {string[]} */ files) => {
    if (state && files.length) appendFileSync(join(state, kind), files.map((f) => `${f}\n`).join(""));
  };
  const covered = projects.filter((p) => hookRan.includes(p));
  if (covered.length) projects = projects.filter((p) => !covered.includes(p));
  const flags = projects.flatMap((p) => ["--project", p]);
  const reported = (/** @type {string} */ json) => {
    try {
      return failedFiles(readFileSync(json, "utf8"), root);
    } catch {
      // fallback: no report: the run died before writing one
      return [];
    }
  };
  const started = Date.now();
  try {
    if (state) writeFileSync(join(state, "step"), "tooling\n");
    if (covered.length) {
      console.log(
        `tooling: the project's check already ran and passed ${covered.join(" ")}, so the tooling step doesn't run ${covered.length > 1 ? "them" : "it"} again`,
      );
      if (!projects.length) return 0;
    }
    if (ran) {
      // The unit step ran every file: those the projects hold passed there, and
      // the rest are in none of them, so a Vitest run would find no test file.
      if (projectFiles({ root, projects, files, vitest })) {
        console.log(
          `tooling: the slice's unit step already ran and passed every one of ${files.join(" ")}, so the tooling step starts no Vitest`,
        );
        return 0;
      }
    }
    const before = load();
    const first = join(work, "first.json");
    const run = await streamed(
      bin,
      [
        "run",
        ...flags,
        ...(files.length ? ["--passWithNoTests", ...files] : []),
        "--reporter=default",
        "--reporter=json",
        `--reporter=${PROGRESS}`,
        `--outputFile.json=${first}`,
      ],
      root,
      process.env,
      { report: first },
    );
    if (state) {
      let text = "";
      try {
        text = readFileSync(first, "utf8");
      } catch {
        // fallback: no report: no slowest files
      }
      appendFileSync(
        join(state, "slowest"),
        slowestFiles(text, root)
          .map((f) => `${f.seconds} ${f.name}\n`)
          .join(""),
      );
    }
    if (run.code === 0) return 0;
    const failed = reported(first);
    if (!failed.length) {
      console.log("tooling failed with no test file to rerun");
      return run.code;
    }
    if (unhandledError(run.out)) {
      console.log("tooling: an unhandled error, so no rerun");
      record("failed", failed);
      return run.code;
    }
    const slow = vitestTimeouts(run.out)?.timedOut ?? [];
    if (failed.length > rerunMax) {
      console.log(`tooling: ${failed.length} files failed, so no rerun`);
      record("failed", failed);
      record("timed-out", slow);
      return run.code;
    }
    console.log(`tooling: rerunning the ${failed.length} failed file(s) alone: ${failed.join(" ")}`);
    const again = join(work, "again.json");
    const peak = Math.max(before ?? 0, load() ?? 0);
    const rerunEnv = peak > 0 ? { ...process.env, RISA_TEST_LOAD: String(peak) } : process.env;
    const rerun = await streamed(
      bin,
      [
        "run",
        "--no-file-parallelism",
        ...flags,
        ...failed,
        "--reporter=default",
        "--reporter=json",
        `--reporter=${PROGRESS}`,
        `--outputFile.json=${again}`,
      ],
      root,
      rerunEnv,
      { report: again },
    );
    if (rerun.code === 0) {
      console.log(`tooling: passed alone, logged as flaky: ${failed.join(" ")}`);
      record("flaky", failed);
      return 0;
    }
    // A rerun that failed and names no file proves nothing: every file still counts.
    const named = reported(again);
    const still = named.length ? named : failed;
    record("failed", still);
    const stillSlow = vitestTimeouts(rerun.out)?.timedOut ?? [];
    record(
      "timed-out",
      still.filter((f) => slow.includes(f) && stillSlow.includes(f)),
    );
    record(
      "flaky",
      failed.filter((f) => !still.includes(f)),
    );
    console.log(`tooling: failed again: ${still.join(" ")}`);
    return rerun.code;
  } finally {
    if (state) appendFileSync(join(state, "times"), `${Math.round((Date.now() - started) / 1000)} tooling\n`);
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * The step the CLI runs after the project-data check: with `base` and no `files`, only the
 * tooling tests the diff reaches (repoDiffTests, `list` its files); then a selection that
 * is the whole tooling tests (that diff unread or unplaced, or `wide`, `own` its own tests)
 * goes to CI with `ciRef` (wideStep, RISA-3664), but with `harness` (the browser harness,
 * which CI's unit tier needn't cover), giving `lease` back for CI's wait (RISA-3674); else
 * toolingStep, as the header says.
 * @param {{ root: string, projects: string[], files?: string[], ran?: boolean, hookRan?: string[], base?: string, list?: string, wide?: boolean, own?: string[], ciRef?: string, lease?: string, harness?: boolean, state?: string, rerunMax?: number, vitest?: string, env?: NodeJS.ProcessEnv }} opts
 * @returns {Promise<number>} the step's exit code
 */
export async function toolingRun({
  root,
  projects,
  files = [],
  ran = false,
  hookRan = [],
  base,
  list,
  wide = false,
  own = [],
  ciRef,
  lease = "",
  harness = false,
  state = "",
  rerunMax = 20,
  vitest,
  env = process.env,
}) {
  files = [...files];
  /** @type {(() => Promise<void>)[]} */
  const held = [];
  const diff = Boolean(base && !files.length);
  const picked = diff && base ? repoDiffTests(root, base, list) : null;
  if (diff) {
    if (!picked)
      console.log(
        `tooling: can't read the slice's diff against ${base}: the selection is the whole tooling tests`,
      );
    else if (picked.mode === "full")
      console.log(
        `tooling: no test can be placed for ${picked.unplaced.join(" ")}: the selection is the whole tooling tests`,
      );
    else if (!picked.tests.length)
      console.log("tooling: the slice's diff reaches no tooling test (Markdown alone), so no Vitest starts");
    else
      console.log(
        `tooling: the slice's diff reaches ${picked.tests.length} tooling test file(s), and the step runs only those: ${picked.tests.join(" ")}`,
      );
    if (picked?.mode === "narrow" && picked.left?.length) {
      // A capped run (RISA-2396): land's tier-none tooling gate won't take its pass for the tests.
      if (env.RISA_CHECK_CAPPED) writeFileSync(env.RISA_CHECK_CAPPED, "");
      console.log(cappedLine(picked.left, picked.unread));
    }
  }
  const whole = wide || (diff && picked?.mode !== "narrow");
  // CI's unit tier needn't run the browser harness: a check asking for it runs here.
  if (whole && ciRef !== undefined && harness)
    console.log(
      "tooling: the check runs the browser harness, which CI's unit tier needn't cover, so the whole tooling tests run here",
    );
  else if (whole && ciRef !== undefined) {
    const code = await wideStep({
      ref: ciRef,
      own: wide ? own : diffOwnTests(root, base ?? "", list),
      root,
      state,
      lease,
      held,
      env,
      local: (mine) => toolingStep({ root, projects, files: mine, state, rerunMax, vitest }),
    });
    if (code !== null) return code;
  }
  if (picked?.mode === "narrow") {
    if (!picked.tests.length) return 0;
    files.push(...picked.tests);
  }
  try {
    return await toolingStep({
      root,
      projects,
      files,
      ran: files.length > 0 && ran,
      hookRan,
      state,
      rerunMax,
      vitest,
    });
  } finally {
    // The check lease wideStep took again for this run (RISA-3674).
    for (const release of held) await release();
  }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const root = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();
  const opt = (/** @type {string} */ name) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const max = Number(opt("--rerun-max") ?? 20);
  const projects = checkProjects(loadConfig().config, args.includes("--harness"));
  const state = opt("--state") ?? "";
  const files = args.flatMap((a, i) => (a === "--file" && args[i + 1] ? [args[i + 1]] : []));
  const here = dirname(fileURLToPath(import.meta.url));
  const checked = spawnSync(process.execPath, [join(here, "project-check.mjs")], {
    cwd: root || process.cwd(),
    stdio: "inherit",
  });
  if (checked.status !== 0) {
    if (state) writeFileSync(join(state, "step"), "tooling\n");
    console.log("tooling: the project-data check failed (above), so no tooling test ran");
    process.exitCode = checked.status ?? 1;
  } else if (!projects) {
    console.log(
      "The project config names no tooling tests (testProjects.tooling): the tooling step has none to run.",
    );
  } else {
    process.exitCode = await toolingRun({
      root: root || process.cwd(),
      projects,
      files,
      ran: args.includes("--ran"),
      hookRan: args.flatMap((a, i) => (a === "--hook-ran" && args[i + 1] ? [args[i + 1]] : [])),
      base: opt("--diff"),
      list: opt("--diff-files"),
      wide: args.includes("--wide"),
      own: args.flatMap((a, i) => (a === "--own" && args[i + 1] ? [args[i + 1]] : [])),
      ciRef: opt("--ci-ref"),
      lease: opt("--lease"),
      harness: args.includes("--harness"),
      state,
      rerunMax: Number.isInteger(max) && max >= 0 ? max : 20,
    });
  }
}
