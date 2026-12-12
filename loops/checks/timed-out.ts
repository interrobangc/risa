// Which failed test files only timed out (RISA-3217): read from a Vitest run's printed
// failures, so a project's own test step, which writes no JSON report, is read as the
// tooling step is. A file only timed out when every failure Vitest prints for it, a
// test's or a hook's, is its own time limit ("Test timed out in 20000ms").
//
// The reading itself is tooling-run.mjs's vitestTimeouts: check-hook.sh reaches it through
// check-tooling.mjs, and Node strips no types from a project's node_modules copy.
//
// CLI: node timed-out.ts --out <file> --state <dir>   check-run.sh runs it after a failed
//     check: when a failed file only timed out, it writes those to the state's `timed-out`
//     and, in `failed`, the files Vitest names in place of what the step wrote (the
//     affected-tests command's text, or every file it was given). Nothing otherwise, and
//     nothing when the step wrote `timed-out` itself (check-tooling.mjs) or is `tooling`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { vitestTimeouts } from "../tooling-run.mjs";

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
