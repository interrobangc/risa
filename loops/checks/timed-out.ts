// Which failed test files only timed out (RISA-3217): read from a Vitest run's printed
// failures, so a project's own test step, which writes no JSON report, is read as the
// tooling step is. A file only timed out when every failure Vitest prints for it, a
// test's or a hook's, is its own time limit ("Test timed out in 20000ms").
//
// Exports:
//   vitestTimeouts(out)   { failed, timedOut }: the run's failed files, and those of them
//       that only timed out, sorted; null when OUT can't be judged: not exactly one Vitest
//       summary, an unhandled error, or failures that don't add up to the summary's count
//       (a test printing a FAIL line of its own, a file failing in two projects). Pure.
//
// CLI: node timed-out.ts --out <file> --state <dir>   check-run.sh runs it after a failed
//     check: when a failed file only timed out, it writes those to the state's `timed-out`
//     and, in `failed`, the files Vitest names in place of what the step wrote (the
//     affected-tests command's text, or every file it was given). Nothing otherwise, and
//     nothing when the step wrote `timed-out` itself (check-tooling.mjs) or is `tooling`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { unhandledError } from "../tooling-run.mjs";

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
/** Vitest's own limit on a test or a hook, as its error's first line. */
const TIMED_OUT = /^(?:Error: )?(?:Test|Hook) timed out in \d+ms\b/;
const FAIL = /^\s*FAIL\s+(.+)$/;
const SUMMARY = /^\s*Test Files\s+(?:(\d+) failed)?/;
/** Stdout's lines, which the check's two tees may set among stderr's failures. */
const STDOUT = /^\s*(?:Test Files|Tests|Start at|Duration)\s{2}|^Vitest: \d+ of \d+ test files done/;

/** A FAIL line's file: `[|project| ]<file> > <test>`, or `<file> [ <file> ]` for a whole file. */
const fileOf = (text: string) =>
  text
    .split(/ > | \[ /)[0]
    .trim()
    .split(/\s+/)
    .at(-1) ?? "";

export function vitestTimeouts(out: string): { failed: string[]; timedOut: string[] } | null {
  const lines = out.replace(ANSI, "").split(/\r?\n/);
  const summaries = lines.flatMap((l) => {
    const m = SUMMARY.exec(l);
    return m ? [Number(m[1] ?? 0)] : [];
  });
  if (summaries.length !== 1 || unhandledError(out)) return null;
  const failed = new Set<string>();
  const other = new Set<string>();
  // One error's FAIL lines come together (Vitest merges identical errors), then the error.
  let open: string[] = [];
  for (const l of lines) {
    if (!l.trim() || STDOUT.test(l)) continue;
    const m = FAIL.exec(l);
    if (m) {
      const file = fileOf(m[1]);
      failed.add(file);
      open.push(file);
    } else {
      if (!TIMED_OUT.test(l)) for (const f of open) other.add(f);
      open = [];
    }
  }
  for (const f of open) other.add(f);
  if (failed.size !== summaries[0]) return null;
  const sorted = [...failed].sort();
  return { failed: sorted, timedOut: sorted.filter((f) => !other.has(f)) };
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(name);
    return i < 0 ? "" : (args[i + 1] ?? "");
  };
  const state = opt("--state");
  const step = join(state, "step");
  const tooling = existsSync(step) && readFileSync(step, "utf8").trim() === "tooling";
  if (!tooling && !existsSync(join(state, "timed-out"))) {
    const read = vitestTimeouts(readFileSync(opt("--out"), "utf8"));
    if (read?.timedOut.length) {
      writeFileSync(join(state, "failed"), `${read.failed.join("\n")}\n`);
      writeFileSync(join(state, "timed-out"), `${read.timedOut.join("\n")}\n`);
    }
  }
}
