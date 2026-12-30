// The failure digest (slice-waits): a failed check's output turned into at most 30
// lines that name what failed and how to rerun just that, so a slice acts on it in
// one turn and reads the full log only when the digest isn't enough. A pure
// function, digest(), and a thin CLI that check-run.sh calls on a slice check's
// output file.
//
// Sections are found from the output's content, whatever the step: check-hook.sh's
// `static` step runs typecheck, lint and format together, and a slice with no
// Check field runs the project's whole check hook and writes no step. The step
// only names what the first line says.
//
// - the first line: the failing step (or `check`) and the exit code;
// - typecheck (tsc): the first five error lines;
// - lint (ESLint's stylish format): `file:line rule message` lines, at most ten;
// - format (Prettier's --check list): the files, at most ten, and the format
//   command with them;
// - tests (Vitest): the failed files from Vitest's own FAIL lines (the state's
//   `failed` list only when the output names none: check-hook.sh's unit step writes
//   every file it ran there, or the affected-tests command); per file, at most
//   five, its first failing test, the first lines of its error (at most six) and
//   the test-file command with the file; "and N more files" past five;
// - nothing recognised: the last 20 lines;
// - the last line: `full log: <path>`.
//
// formatOnly(output): whether the output's only recognised section is format (a
// Prettier list, no typecheck, lint or test lines; RISA-3204); the CLI's
// --format-only --out <file> exits 0 when it holds, else 1, printing nothing
// (check-run.sh logs a static failure that holds as step `format`).
//
// static-all.ts's output (RISA-3851): its `── static: <script> ──` sections and its
// last line, `static failed: <a>, <b>`. Each failed script whose section the
// parsers above don't recognise gets a section of its own, its name and its last
// lines; formatOnly then holds only when format:check is the one failed script.
import { readFileSync } from "node:fs";

import { isMain } from "../shared/is-main.mjs";

export const LIMITS = Object.freeze({
  lines: 30,
  tail: 20,
  files: 5,
  assertion: 6,
  lint: 10,
  format: 10,
  typecheck: 5,
  width: 240,
});

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const clip = (s: string) => (s.length > LIMITS.width ? `${s.slice(0, LIMITS.width - 1)}…` : s);
const more = (n: number, what: string) => `  and ${n} more ${what}`;

/** The output's lines, colour codes and trailing blanks gone. */
function linesOf(output: unknown) {
  return String(output ?? "")
    .replace(ANSI, "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""));
}

const TSC = /\berror TS\d+:/;

function typecheck(lines: string[]) {
  const errors = lines.filter((l) => TSC.test(l));
  if (!errors.length) return [];
  const out = ["typecheck:", ...errors.slice(0, LIMITS.typecheck).map((l) => `  ${clip(l.trim())}`)];
  if (errors.length > LIMITS.typecheck) out.push(more(errors.length - LIMITS.typecheck, "errors"));
  return out;
}

// ESLint's stylish format: a file's path on a line of its own, then its problems,
// `  12:5  error  Message text  rule-name` (no rule for a parse error).
const LINT_PROBLEM = /^\s+(\d+):\d+\s+(?:error|warning)\s+(.+?)(?:\s{2,}(\S+))?$/;

function lint(lines: string[]) {
  const problems: string[] = [];
  let file = "";
  for (const l of lines) {
    const m = LINT_PROBLEM.exec(l);
    if (m && file) problems.push(`${file}:${m[1]} ${m[3] ? `${m[3]} ` : ""}${m[2].trim()}`);
    else if (/^\S/.test(l) && !/\s/.test(l.trim())) file = l.trim();
    else if (!/^\s/.test(l)) file = "";
  }
  if (!problems.length) return [];
  const out = ["lint:", ...problems.slice(0, LIMITS.lint).map((p) => `  ${clip(p)}`)];
  if (problems.length > LIMITS.lint) out.push(more(problems.length - LIMITS.lint, "problems"));
  return out;
}

// Prettier's --check list: `[warn] <file>` per file, then a summary `[warn]` line.
function format(lines: string[], formatCmd: string) {
  const files: string[] = [];
  for (const l of lines) {
    const m = /^\[warn\] (\S+)$/.exec(l) ?? /^\[error\] ([^\s:]+): /.exec(l);
    if (m && !files.includes(m[1])) files.push(m[1]);
  }
  if (!files.length) return [];
  const shown = files.slice(0, LIMITS.format);
  const out = ["format:", ...shown.map((f) => `  ${clip(f)}`)];
  if (files.length > shown.length) out.push(more(files.length - shown.length, "files"));
  if (formatCmd) out.push(`  run: ${formatCmd} ${shown.join(" ")}`);
  return out;
}

// Vitest's FAIL lines: ` FAIL  [|project| ]<file> > <describe> > <test>`, or
// ` FAIL  <file> [ <file> ]` for a file that failed to load.
const VITEST_FAIL = /^\s*FAIL\s+(?:\|[^|]*\|\s+)?(\S+)(?:\s+>\s+(.+?)|\s+\[.*\])?$/;
const VITEST_END = /^\s*(?:⎯|❯\s|FAIL\s|Test Files\s)/;
const VITEST_SUMMARY = /^\s*Test Files\s+.*\bfailed\b/;

/** A failed file: its first failing test and that test's error lines. */
export type Failure = { file: string; test: string; error: string[] };

/** The failed files Vitest names, in order: { file, test, error lines }. */
export function vitestFailures(lines: string[]): Failure[] {
  const byFile = new Map<string, Failure>();
  for (let i = 0; i < lines.length; i++) {
    const m = VITEST_FAIL.exec(lines[i]);
    if (!m || byFile.has(m[1])) continue;
    const error: string[] = [];
    for (let j = i + 1; j < lines.length && !VITEST_END.test(lines[j]); j++)
      if (lines[j].trim()) error.push(lines[j]);
    byFile.set(m[1], { file: m[1], test: m[2] ?? "", error });
  }
  return [...byFile.values()];
}

/** Whether a `failed` entry is a command (the affected-tests command) and not a file. */
const isCommand = (entry: string) => /\s/.test(entry.trim());

function tests(lines: string[], { failed, testFile }: { failed: string[]; testFile: string }, room: number) {
  let failures = vitestFailures(lines);
  if (!failures.length) {
    if (!lines.some((l) => VITEST_SUMMARY.test(l))) return [];
    failures = failed.map((f) => ({ file: f, test: "", error: [] }));
    if (!failures.length) return [];
  }
  const shown = failures.slice(0, LIMITS.files);
  const extra = failures.length - shown.length;
  const rerun = (f: Failure) => (isCommand(f.file) ? f.file : testFile ? `${testFile} ${f.file}` : "");
  // Each file: its FAIL line, then its rerun line; what room is left goes to the
  // error lines, shared evenly, at most six a file.
  const fixed = 1 + shown.reduce((n, f) => n + 1 + (rerun(f) ? 1 : 0), 0) + (extra > 0 ? 1 : 0);
  const per = Math.max(0, Math.min(LIMITS.assertion, Math.floor((room - fixed) / shown.length)));
  const out = ["tests:"];
  for (const f of shown) {
    out.push(clip(`  FAIL ${isCommand(f.file) ? "(command)" : f.file}${f.test ? ` > ${f.test}` : ""}`));
    out.push(...f.error.slice(0, per).map((l) => clip(`    ${l.trim()}`)));
    if (rerun(f)) out.push(clip(`    rerun: ${rerun(f)}`));
  }
  if (extra > 0) out.push(more(extra, extra === 1 ? "file" : "files"));
  return out;
}

// static-all.ts's lines: a script's header, a failed script's line, the last line.
const STATIC_HEAD = /^── static: (\S+) ──$/;
const STATIC_FAILED = /^static failed: (.+)$/;
const STATIC_TAIL = 5;

/** The scripts static-all.ts names as failed, or null when the output isn't its. */
function staticFailed(lines: string[]) {
  const last = lines.findLast((l) => STATIC_FAILED.test(l));
  return last
    ? STATIC_FAILED.exec(last)![1]
        .split(", ")
        .map((s) => s.trim())
    : null;
}

/** A script's section in static-all.ts's output: the lines after its header, up to the next. */
function staticSection(lines: string[], script: string) {
  const start = lines.findIndex((l) => STATIC_HEAD.exec(l)?.[1] === script);
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (l.startsWith("── static: ") || STATIC_FAILED.test(l)) break;
    if (l.trim()) out.push(l);
  }
  return out;
}

/** A section per failed static script the parsers don't recognise: its name and last lines. */
function staticRest(lines: string[]) {
  const out: string[] = [];
  for (const script of staticFailed(lines) ?? []) {
    const section = staticSection(lines, script);
    if (typecheck(section).length || lint(section).length || format(section, "").length) continue;
    out.push(`${script}:`, ...section.slice(-STATIC_TAIL).map((l) => clip(`  ${l.trim()}`)));
  }
  return out;
}

/** Whether OUTPUT's only recognised section is format: a Prettier list, and no typecheck, lint or test lines. */
export function formatOnly(output: string) {
  const lines = linesOf(output);
  const failed = staticFailed(lines);
  if (failed) return failed.length === 1 && failed[0] === "format:check" && format(lines, "").length > 0;
  return (
    format(lines, "").length > 0 &&
    !typecheck(lines).length &&
    !lint(lines).length &&
    !vitestFailures(lines).length &&
    !lines.some((l) => VITEST_SUMMARY.test(l))
  );
}

/**
 * A failed check's digest: at most 30 lines, the first naming the step and the
 * exit code, the last the full log's path.
 * `output` is the check's output (stdout and stderr); `step` the failing step as
 * check-hook.sh writes it (empty: `check`); `exit` the check's exit code; `failed`
 * the state's failed list (files, or a command), a fallback; `testFile` the
 * test-file command (commands.testFile); `formatCmd` the format command; `logPath`
 * the full log's path.
 */
export function digest({
  output,
  step,
  exit,
  failed = [],
  testFile = "",
  formatCmd = "",
  logPath,
}: {
  output: string;
  step?: string;
  exit: number | string;
  failed?: string[] | string;
  testFile?: string;
  formatCmd?: string;
  logPath: string;
}): string[] {
  const lines = linesOf(output);
  const failedList = (Array.isArray(failed) ? failed : String(failed).split("\n"))
    .map((f) => f.trim())
    .filter(Boolean);
  const head = `${(step ?? "").trim() || "check"} failed (exit ${exit})`;
  const foot = `full log: ${logPath}`;
  const room = LIMITS.lines - 2;
  let body = [
    ...typecheck(lines),
    ...lint(lines),
    ...format(lines, (formatCmd ?? "").trim()),
    ...staticRest(lines),
  ];
  body.push(...tests(lines, { failed: failedList, testFile: (testFile ?? "").trim() }, room - body.length));
  if (!body.length) {
    while (lines.length && !lines.at(-1)) lines.pop();
    body = ["last lines:", ...lines.slice(-(LIMITS.tail - 1)).map(clip)];
  }
  return [head, ...body.slice(0, room), foot];
}

if (isMain(import.meta.url)) {
  // node check-digest.ts --out <file> [--step <s>] --exit <n> [--failed <a,b>]
  //   [--test-file <cmd>] [--format <cmd>] --log <path>
  //   --failed: comma-separated, or newline-separated (a command may hold commas).
  //   node check-digest.ts --format-only --out <file>: exits 0 when formatOnly holds, else 1.
  const args = process.argv.slice(2);
  const only = args.indexOf("--format-only");
  if (only >= 0) args.splice(only, 1);
  const opt: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) opt[args[i].replace(/^--/, "")] = args[i + 1] ?? "";
  let output: string;
  try {
    output = readFileSync(opt.out, "utf8");
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR")
      console.error(`check-digest: reading ${opt.out} failed: ${message}`);
    output = "";
  }
  if (only >= 0) process.exit(formatOnly(output) ? 0 : 1);
  const failed = opt.failed ?? "";
  const lines = digest({
    output,
    step: opt.step ?? "",
    exit: opt.exit ?? "?",
    failed: failed.includes("\n") ? failed.split("\n") : failed.split(","),
    testFile: opt["test-file"] ?? "",
    formatCmd: opt.format ?? "",
    logPath: opt.log ?? opt.out ?? "",
  });
  console.log(lines.join("\n"));
}
