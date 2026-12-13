// Which failed test files only timed out (RISA-3217): read from a Vitest run's printed
// failures, so a project's own test step, which writes no JSON report, is read as the
// tooling step is. A file only timed out when every failure Vitest prints for it, a
// test's or a hook's, is its own time limit ("Test timed out in 20000ms").
//
// The reading itself is tooling-run.mjs's vitestTimeouts: check-hook.sh reaches it through
// check-tooling.mjs, and Node strips no types from a project's node_modules copy.
//
// CLI: node timed-out.ts --out <file> --state <dir>   check-run.sh runs it after a failed
//     check. When Vitest's failures add up (vitestTimeouts), it writes, in `failed`, the
//     files Vitest names in place of what the step wrote (the affected-tests command's
//     text, or every file it was given), and those that only timed out to `timed-out`.
//     When they don't (a full check's several runs, an unhandled error), it adds every
//     file a FAIL line names to `failed`, so a failed full check's record still lists its
//     failing files (RISA-2173). Nothing when the step wrote `timed-out` itself
//     (check-tooling.mjs) or is `tooling`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { vitestFailedFiles, vitestTimeouts } from "../tooling-run.mjs";

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name: string) => {
    const i = args.indexOf(name);
    return i < 0 ? "" : (args[i + 1] ?? "");
  };
  const state = opt("--state");
  const step = join(state, "step");
  const failed = join(state, "failed");
  const tooling = existsSync(step) && readFileSync(step, "utf8").trim() === "tooling";
  if (!tooling && !existsSync(join(state, "timed-out"))) {
    const out = readFileSync(opt("--out"), "utf8");
    const read = vitestTimeouts(out);
    if (read?.failed.length) {
      writeFileSync(failed, `${read.failed.join("\n")}\n`);
      if (read.timedOut.length) writeFileSync(join(state, "timed-out"), `${read.timedOut.join("\n")}\n`);
    } else if (!read) {
      const named = vitestFailedFiles(out);
      const had = existsSync(failed) ? readFileSync(failed, "utf8").split("\n").filter(Boolean) : [];
      if (named.length) writeFileSync(failed, `${[...had, ...named].join("\n")}\n`);
    }
  }
}
