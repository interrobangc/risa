// check-tooling.mjs: the check's tooling step, which check-hook.sh runs after the
// project's check passed and the check plan said the diff touches the tooling.
// The Vitest projects of the config's testProjects.tooling (and its
// browserHarness with --harness: the plan decided), under the check's rerun
// rules, reporting to the check's state directory as the project's check does.
// The tests `pnpm test:tooling` runs (tooling-tests.mjs), without its lint (the
// check's static steps linted everything) and without the check plan (decided).
//
//   node check-tooling.mjs [--harness] [--state DIR] [--rerun-max N] [--file F]… [--ran] [--hook-ran P]… [--diff BASE]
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
// (check-plan.mjs's runsScript; help lines alone in loops/prd.sh, the tests reading
// its help or naming the commands they changed), the guard tests listing a changed
// file's folder; Markdown none. A change it can't place (a module no test imports, a
// script no test runs, any other file) or a diff it can't read runs them all, as before.
//
// No tooling tests in the config (testProjects.tooling unset): the project has
// none, so the step runs nothing and passes (tooling-tests.mjs too). First, the
// project-data check (project-check.mjs): its failure fails the step with its
// lines (step `tooling`), and no test runs.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { GUARD_TESTS, guardTests, runsScript } from "./check-plan.mjs";
import { loadConfig } from "./config.mjs";
import { importerTests } from "./importer-tests.mjs";
import { isMain } from "./is-main.mjs";
import { testLoad } from "./test-limits.mjs";

/** A test file. */
const TEST_FILE = /\.(test|spec)\.[^/]*$/;
/** A module: its tests import it. */
const MODULE = /\.[cm]?[jt]sx?$/;
/** Where a script's tests are found by their text (check-plan.mjs's SCRIPT_DIRS). */
const SCRIPT_DIRS = ["loops", "ci", "bin"];
/** The script whose help lines alone select only the tests reading them. */
const PRD_SH = "loops/prd.sh";

/**
 * The hunks of a `git diff -U0` text: each one's old and new start line and count.
 * @param {string} text
 * @returns {{ oldStart: number, oldCount: number, newStart: number, newCount: number }[]}
 */
export function diffHunks(text) {
  return [...text.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map((m) => ({
    oldStart: +(m[1] ?? 0),
    oldCount: m[2] === undefined ? 1 : +m[2],
    newStart: +(m[3] ?? 0),
    newCount: m[4] === undefined ? 1 : +m[4],
  }));
}

/**
 * The 1-based line range of prd.sh's usage text (inside `cat <<USAGE` … `USAGE`), or null.
 * @param {string[]} lines
 */
function usageRange(lines) {
  const open = lines.findIndex((l) => /cat <<-?["']?USAGE["']?\s*$/.test(l));
  if (open < 0) return null;
  const close = lines.findIndex((l, i) => i > open && l === "USAGE");
  return close < 0 ? null : { first: open + 2, last: close };
}

/**
 * The commands whose help lines a prd.sh diff changed, when every changed line lies in
 * its usage text (a command's own line or its continuation lines below it), each as its
 * words (`db reader`); null when any change lies outside it or the usage can't be found.
 * @param {string} before prd.sh at the base
 * @param {string} after prd.sh at the head
 * @param {ReturnType<typeof diffHunks>} hunks
 * @returns {string[] | null}
 */
export function helpCommands(before, after, hunks) {
  const old = before.split("\n");
  const now = after.split("\n");
  const was = usageRange(old);
  const is = usageRange(now);
  if (!was || !is || !hunks.length) return null;
  const within = (
    /** @type {number} */ start,
    /** @type {number} */ count,
    /** @type {{ first: number, last: number }} */ r,
  ) => !count || (start >= r.first && start + count - 1 <= r.last);
  if (!hunks.every((h) => within(h.oldStart, h.oldCount, was) && within(h.newStart, h.newCount, is)))
    return null;
  /** The command a line of LINES (1-based AT) belongs to: its own or the nearest above it. */
  const commandAt = (
    /** @type {string[]} */ lines,
    /** @type {number} */ at,
    /** @type {number} */ first,
  ) => {
    for (let i = at; i >= first; i--) {
      const m = /^ {4}(\S.*)$/.exec(lines[i - 1] ?? "");
      if (!m) continue;
      const words = [];
      for (const w of (m[1] ?? "").split(/ {2,}/)[0]?.split(" ") ?? []) {
        if (!/^[a-z][a-z0-9-]*$/.test(w) || words.length === 3) break;
        words.push(w);
      }
      return words.join(" ");
    }
    return "";
  };
  const found = new Set();
  for (const h of hunks) {
    for (let i = 0; i < h.newCount; i++) found.add(commandAt(now, h.newStart + i, is.first));
    for (let i = 0; i < h.oldCount; i++) found.add(commandAt(old, h.oldStart + i, was.first));
  }
  found.delete("");
  return [...found].sort();
}

/** @param {string} s */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether TEST names COMMAND (`db reader`): its file is named for it (`db-reader.test.mjs`,
 * `db-reader-status.test.mjs`), or its text holds the command's words in a row, in one
 * string or as an argument list's (`"db", "reader"`); a one-word command, as a string of its own.
 * @param {{ file: string, text: string }} test
 * @param {string} command
 */
export function namesCommand(test, command) {
  const words = command.split(" ");
  const stem = basename(test.file).replace(TEST_FILE, "");
  const joined = words.join("-");
  if (stem === joined || stem.startsWith(`${joined}-`)) return true;
  if (words.length === 1) return new RegExp(`["'\`]${escapeRe(command)}["'\`]`).test(test.text);
  const gap = `(?:\\s+|["'\`]\\s*,\\s*["'\`])`;
  return new RegExp(`(?<![\\w-])${words.map(escapeRe).join(gap)}(?![\\w-])`).test(test.text);
}

/**
 * The tooling tests a slice's diff reaches (RISA-1515), for a slice check with no Check
 * files to narrow its tooling step to: each changed test file; a changed module's
 * importers (one hop, importer-tests.mjs); a changed script's tests (runsScript), and
 * for prd.sh changed only in its help (`help`: the commands helpCommands read, null for
 * any other change) the tests running prd.sh's help and those naming the commands; the
 * guard tests listing a changed file's folder (GUARD_TESTS); Markdown none. A deleted
 * module or script goes the same way, its importers still naming it, and a deleted test
 * file (one not among TESTS) places nothing (RISA-1574). `full` with the files it can't
 * place (a module no test imports, a script no test runs, any other
 * file): the whole tooling tests run.
 * @param {string[]} changed files changed against the base, deleted ones too
 * @param {{ file: string, text: string }[]} tests every test file and its text
 * @param {{ help?: string[] | null, guards?: { test: string, reads: RegExp }[] }} [opts]
 * @returns {{ mode: "narrow", tests: string[] } | { mode: "full", unplaced: string[] }}
 */
export function diffTests(changed, tests, { help = null, guards = GUARD_TESTS } = {}) {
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
    if (MODULE.test(f)) hits = importerTests([f], tests);
    else if (f === PRD_SH && help)
      hits = tests
        .filter(
          (t) => (runsScript(t, f) && /["'`]help["'`]/.test(t.text)) || help.some((c) => namesCommand(t, c)),
        )
        .map((t) => t.file);
    else if (SCRIPT_DIRS.includes(f.split("/")[0] ?? "") && f.includes("/"))
      hits = tests.filter((t) => runsScript(t, f)).map((t) => t.file);
    else hits = [];
    if (!hits.length) unplaced.push(f);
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
 * its tracked test files; null when git can't tell, so every tooling test runs.
 * @param {string} root
 * @param {string} base
 * @returns {ReturnType<typeof diffTests> | null}
 */
export function repoDiffTests(root, base) {
  const git = (/** @type {string[]} */ ...args) =>
    spawnSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 << 20 });
  const diff = git("diff", "--name-only", "--no-renames", `${base}...HEAD`);
  const ls = git("ls-files", "-z");
  if (diff.status !== 0 || ls.status !== 0) return null;
  const changed = diff.stdout.split("\n").filter(Boolean);
  /** @type {string[] | null} */
  let help = null;
  if (changed.includes(PRD_SH)) {
    const since = git("merge-base", base, "HEAD").stdout.trim();
    const before = git("show", `${since}:${PRD_SH}`);
    const after = git("show", `HEAD:${PRD_SH}`);
    const hunks = git("diff", "-U0", "--no-renames", `${since}`, "HEAD", "--", PRD_SH);
    if (since && before.status === 0 && after.status === 0 && hunks.status === 0)
      help = helpCommands(before.stdout, after.stdout, diffHunks(hunks.stdout));
  }
  /** @type {{ file: string, text: string }[]} */
  const tests = [];
  for (const file of ls.stdout.split("\0").filter((f) => TEST_FILE.test(f)))
    try {
      tests.push({ file, text: readFileSync(join(root, file), "utf8") });
    } catch {
      // deleted in the working tree
    }
  return diffTests(changed, tests, { help });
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
 * Runs a command in `cwd`, its output passed on as it comes and kept.
 * @param {string} cmd
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<{ code: number, out: string }>}
 */
const streamed = (cmd, args, cwd, env = process.env) =>
  new Promise((done) => {
    let out = "";
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (b) => {
      out += b;
      process.stdout.write(b);
    });
    child.stderr.on("data", (b) => {
      out += b;
      process.stderr.write(b);
    });
    child.on("error", (e) => {
      process.stderr.write(`${e.message}\n`);
      done({ code: 127, out });
    });
    child.on("close", (code, signal) => done({ code: code ?? (signal ? 128 : 1), out }));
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
        `--outputFile.json=${first}`,
      ],
      root,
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
        `--outputFile.json=${again}`,
      ],
      root,
      rerunEnv,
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
    const picked = base && !files.length ? repoDiffTests(root || process.cwd(), base) : null;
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
