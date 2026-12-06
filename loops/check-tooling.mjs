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
// (check-plan.mjs's runsScript; help lines and case arms alone in loops/prd.sh, the
// tests reading its help or naming the commands they changed, prd-commands.mjs), the
// guard tests listing a changed file's folder; Markdown none. A change it can't place (a module no test imports, a
// script no test runs, any other file) or a diff it can't read runs them all, as before.
// With --diff-files FILE too, the diff is FILE's files, one a line: a slice's own
// changes when it merged the trunk (lib.sh: slice_own_changes, RISA-1474).
//
// No tooling tests in the config (testProjects.tooling unset): the project has
// none, so the step runs nothing and passes (tooling-tests.mjs too). First, the
// project-data check (project-check.mjs): its failure fails the step with its
// lines (step `tooling`), and no test runs.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { GUARD_TESTS, guardTests, helpTests, prdTests, runsScript } from "./check-plan.mjs";
import { loadConfig } from "./config.mjs";
import { importerTests } from "./importer-tests.mjs";
import { isMain } from "./is-main.mjs";
import {
  PRD_SH,
  ROUTE_FILES,
  USAGE_TS,
  repoOptionChanges,
  repoPrdChange,
  repoUsageChange,
} from "./prd-commands.mjs";
import { testLoad } from "./test-limits.mjs";

export {
  commandFiles,
  diffHunks,
  helpCommands,
  namesCommand,
  optionChange,
  prdChange,
  usageChange,
} from "./prd-commands.mjs";

/** A test file. */
const TEST_FILE = /\.(test|spec)\.[^/]*$/;
/** A module: its tests import it. */
const MODULE = /\.[cm]?[jt]sx?$/;
/** Where a script's tests are found by their text (check-plan.mjs's SCRIPT_DIRS). */
const SCRIPT_DIRS = ["loops", "ci", "bin"];
/**
 * The tooling tests a slice's diff reaches (RISA-1515), for a slice check with no Check
 * files to narrow its tooling step to: each changed test file; a changed module's
 * importers (one hop, importer-tests.mjs); a changed script's tests (runsScript), and
 * for prd.sh changed only in its help lines and case arms (`prd`: the commands
 * prd-commands.mjs's prdChange read, null for any other change) only the tests naming
 * those commands (check-plan.mjs's prdTests, RISA-1570); a changed route table or
 * lookup (ROUTE_FILES) its importers' tests and every test running prd.sh; the
 * help-text module (USAGE_TS) its importers' tests and, changed only in its usage text
 * (`usage`, prd-commands.mjs's usageChange), the tests prdTests picks for those help
 * lines, else every test running prd.sh; a command file in `help` (its options or usage
 * lines changed, prd-commands.mjs's repoOptionChanges) the help tests reading its text
 * too (check-plan.mjs's helpTests, RISA-2393); the
 * guard tests listing a changed file's folder (GUARD_TESTS); Markdown none. A deleted
 * module or script goes the same way, its importers still naming it, and a deleted test
 * file (one not among TESTS) places nothing (RISA-1574). `full` with the files it can't
 * place (a module no test imports, a script no test runs, any other
 * file): the whole tooling tests run.
 * @param {string[]} changed files changed against the base, deleted ones too
 * @param {{ file: string, text: string }[]} tests every test file and its text
 * @param {{ prd?: import("./prd-commands.mjs").PrdChange | null, usage?: import("./prd-commands.mjs").PrdChange | null, help?: string[], guards?: { test: string, reads: RegExp }[] }} [opts]
 * @returns {{ mode: "narrow", tests: string[] } | { mode: "full", unplaced: string[] }}
 */
export function diffTests(
  changed,
  tests,
  { prd = null, usage = null, help = [], guards = GUARD_TESTS } = {},
) {
  /** @type {Set<string>} */
  const picked = new Set();
  /** @type {string[]} */
  const unplaced = [];
  const have = new Set(tests.map((t) => t.file));
  for (const f of changed) {
    if (f.endsWith(".md")) continue;
    /** @type {string[]} */
    let hits;
    if (TEST_FILE.test(f)) {
      if (have.has(f)) picked.add(f);
      continue;
    }
    if (ROUTE_FILES.includes(f))
      hits = [...importerTests([f], tests), ...tests.filter((t) => runsScript(t, PRD_SH)).map((t) => t.file)];
    else if (f === USAGE_TS)
      hits = [
        ...importerTests([f], tests),
        ...(usage ? prdTests(tests, usage) : tests.filter((t) => runsScript(t, PRD_SH))).map((t) => t.file),
      ];
    else if (MODULE.test(f)) hits = importerTests([f], tests);
    else if (f === PRD_SH && prd) hits = prdTests(tests, prd).map((t) => t.file);
    else if (SCRIPT_DIRS.includes(f.split("/")[0] ?? "") && f.includes("/"))
      hits = tests.filter((t) => runsScript(t, f)).map((t) => t.file);
    else hits = [];
    if (!hits.length) unplaced.push(f);
    else if (help.includes(f)) hits = [...hits, ...helpTests(tests, [f]).map((t) => t.file)];
    for (const h of hits) picked.add(h);
  }
  if (unplaced.length) return { mode: "full", unplaced };
  for (const g of guardTests(
    changed.filter((f) => !f.endsWith(".md")),
    [...have],
    guards,
  ))
    picked.add(g);
  return { mode: "narrow", tests: [...picked].sort() };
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
      return null;
    }
  const diff = listed === undefined ? git("diff", "--name-only", "--no-renames", `${base}...HEAD`) : null;
  const ls = git("ls-files", "-z");
  if ((diff && diff.status !== 0) || ls.status !== 0) return null;
  const changed = (listed ?? diff?.stdout ?? "").split("\n").filter(Boolean);
  const prd = changed.includes(PRD_SH) ? repoPrdChange(root, base) : null;
  const usage = changed.includes(USAGE_TS) ? repoUsageChange(root, base) : null;
  /** @type {{ file: string, text: string }[]} */
  const tests = [];
  for (const file of ls.stdout.split("\0").filter((f) => TEST_FILE.test(f)))
    try {
      tests.push({ file, text: readFileSync(join(root, file), "utf8") });
    } catch {
      // deleted in the working tree
    }
  return diffTests(changed, tests, { prd, usage, help: repoOptionChanges(root, base, changed) });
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
 * Whether a Vitest run's output reports an unhandled error: only the runner's own
 * report line (`Vitest caught N unhandled error(s) during the test run`, or a
 * collection's `There were unhandled errors during test collection`), at a line's
 * start, colours stripped, so a test's title that says "unhandled error" (a `✓`
 * line, its file and describe first) never counts. The core's copy of the
 * project's check-failed.mjs's.
 * @param {string} text
 * @returns {boolean}
 */
export function unhandledError(text) {
  // eslint-disable-next-line no-control-regex -- the colour codes themselves
  const plain = text.replace(/\x1b\[[0-9;]*m/g, "");
  return /^(Vitest caught \d+ unhandled errors? during the test run|There were unhandled errors during test collection)/m.test(
    plain,
  );
}

/**
 * Vitest's progress reporter (test-progress.mjs), named beside the step's own reporters,
 * which replace the config's: without it a long tooling run printed no files-done line,
 * and a stopped check named the unit step's last one as the tooling step's (RISA-2396).
 */
const PROGRESS = fileURLToPath(new URL("./test-progress.mjs", import.meta.url));
/** Vitest's progress line (test-progress.mjs) once every file is done: `Vitest: 2 of 2 test files done`. */
const ALL_DONE = /^Vitest: (\d+) of \1 test files done/m;
/** The seconds a Vitest run that is done may stay quiet or hold its pipes (RISA_TOOLING_DONE_GRACE, 15). */
const doneGrace = () => {
  const s = Number(process.env.RISA_TOOLING_DONE_GRACE);
  return Number.isFinite(s) && s >= 0 ? s : 15;
};

/** @param {number} pid → it and every process under it, by `pgrep -P`. */
const processTree = (pid) => {
  const kids = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" })
    .stdout.split("\n")
    .filter((p) => /^\d+$/.test(p))
    .flatMap((p) => processTree(Number(p)));
  return [pid, ...kids];
};

/**
 * Runs a command in `cwd`, its output passed on as it comes and kept. A run that is
 * done ends within `grace` seconds whatever it leaves behind (RISA-2396): one that
 * exited while a process it started still holds its output pipes ends with its own
 * exit code, and one whose files are all done (its JSON `report` written, or Vitest's
 * progress line naming every file) but that neither exits nor prints for `grace` is
 * stopped, with everything under it, and ends with the report's result (1 with none).
 * @param {string} cmd
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ report?: string, grace?: number }} [opts]
 * @returns {Promise<{ code: number, out: string }>}
 */
const streamed = (cmd, args, cwd, env = process.env, { report = "", grace = doneGrace() } = {}) =>
  new Promise((done) => {
    let out = "";
    let heard = Date.now();
    /** @type {number | null} */
    let exited = null;
    let exitedAt = 0;
    let ended = false;
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const end = (/** @type {number} */ code) => {
      if (ended) return;
      ended = true;
      clearInterval(watch);
      child.stdout.destroy();
      child.stderr.destroy();
      done({ code, out });
    };
    child.stdout.on("data", (b) => {
      out += b;
      heard = Date.now();
      process.stdout.write(b);
    });
    child.stderr.on("data", (b) => {
      out += b;
      heard = Date.now();
      process.stderr.write(b);
    });
    child.on("error", (e) => {
      process.stderr.write(`${e.message}\n`);
      end(127);
    });
    child.on("exit", (code, signal) => {
      exited = code ?? (signal ? 128 : 1);
      exitedAt = Date.now();
    });
    child.on("close", (code, signal) => end(code ?? (signal ? 128 : 1)));
    const ms = grace * 1000;
    const watch = setInterval(() => {
      const t = Date.now();
      if (exited !== null) {
        if (t - exitedAt > ms) end(exited);
        return;
      }
      if (t - heard <= ms || !((report && existsSync(report)) || ALL_DONE.test(out))) return;
      const pids = child.pid ? processTree(child.pid) : [];
      for (const p of pids) {
        try {
          process.kill(p, "SIGKILL");
        } catch {
          // gone already
        }
      }
      let code = 1;
      try {
        code = JSON.parse(readFileSync(report, "utf8")).success === true ? 0 : 1;
      } catch {
        // no report to read: the files' result is unknown, so the run fails
      }
      // The report's success ignores unhandled errors, which fail a run that ends.
      if (unhandledError(out)) code = 1;
      console.log(
        `${cmd.split("/").at(-1)}: every test file was done but the run hadn't ended after ${grace}s of quiet, so it was stopped; its files' result stands (exit ${code})`,
      );
      end(code);
    }, 250);
  });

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
 * and to `times` (`<seconds> tooling`, the rerun included) and `slowest` (the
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
      return []; // no report: the run died before writing one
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
        // no report: no slowest files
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
    if (failed.length > rerunMax) {
      console.log(`tooling: ${failed.length} files failed, so no rerun`);
      record("failed", failed);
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
    const base = opt("--diff");
    const picked =
      base && !files.length ? repoDiffTests(root || process.cwd(), base, opt("--diff-files")) : null;
    if (base && !files.length) {
      if (!picked)
        console.log(`tooling: can't read the slice's diff against ${base}, so the whole tooling tests run`);
      else if (picked.mode === "full")
        console.log(
          `tooling: no test can be placed for ${picked.unplaced.join(" ")}, so the whole tooling tests run`,
        );
      else if (!picked.tests.length)
        console.log(
          "tooling: the slice's diff reaches no tooling test (Markdown alone), so no Vitest starts",
        );
      else
        console.log(
          `tooling: the slice's diff reaches ${picked.tests.length} tooling test file(s), and the step runs only those: ${picked.tests.join(" ")}`,
        );
    }
    if (picked?.mode === "narrow") files.push(...picked.tests);
    process.exitCode =
      picked?.mode === "narrow" && !picked.tests.length
        ? 0
        : await toolingStep({
            root: root || process.cwd(),
            projects,
            files,
            ran: files.length > 0 && args.includes("--ran"),
            hookRan: args.flatMap((a, i) => (a === "--hook-ran" && args[i + 1] ? [args[i + 1]] : [])),
            state,
            rerunMax: Number.isInteger(max) && max >= 0 ? max : 20,
          });
  }
}
