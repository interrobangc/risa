// The static step, every check to its end (RISA-3851): `pnpm static` runs the
// project's static scripts in order, each to its end even after one fails, so a
// slice check names every miss in one run and not only the first. Each script's
// output follows a line naming it; a failed one ends with a line naming it and its
// exit code; the last line names every script that failed, and the exit is then 1.
//
// A step marked `stop` ends the run when it fails (a check the later ones can't
// run past); none is marked today.
//
// CLI: node static-all.ts [script ...]   the scripts to run with `pnpm run`, in
//   order; none given: STATIC_SCRIPTS.
import { spawnSync } from "node:child_process";
import { writeSync } from "node:fs";

import { isMain } from "../shared/is-main.mjs";

/** A static step: a package.json script; `stop` ends the run when it fails. */
export type StaticStep = { script: string; stop?: boolean };

/** `pnpm static`'s scripts, in the order the `&&` chain ran them. */
export const STATIC_SCRIPTS: readonly StaticStep[] = Object.freeze([
  { script: "format:check" },
  { script: "lint" },
  { script: "docs:headings" },
  { script: "lines:check" },
  { script: "modules:check" },
  { script: "rules:check" },
  { script: "typecheck" },
  { script: "contexts" },
  { script: "times:missing" },
]);

/** Runs one script, its output going straight to this process's; returns its exit code. */
const runScript = (script: string) => {
  const r = spawnSync("pnpm", ["run", "--silent", script], { stdio: "inherit" });
  if (r.error) {
    console.error(`static: ${script} could not start: ${r.error.message}`);
    return 1;
  }
  return r.status ?? 1;
};

/**
 * Runs STEPS in order, each to its end unless a failed one is marked `stop`;
 * returns the names of the scripts that failed, in order. Lines go out with
 * writeSync: console.log on a pipe is async, so a header could land after the
 * output of the script it names.
 */
export function runStatic(
  steps: readonly StaticStep[],
  { run = runScript, log = (line: string) => writeSync(1, `${line}\n`) } = {},
): string[] {
  const failed: string[] = [];
  for (const { script, stop } of steps) {
    log(`── static: ${script} ──`);
    const code = run(script);
    if (code === 0) continue;
    failed.push(script);
    log(`── static: ${script} failed (exit ${code}) ──`);
    if (stop) {
      log(`── static: ${script} stops the run ──`);
      break;
    }
  }
  return failed;
}

if (isMain(import.meta.url)) {
  const named = process.argv.slice(2);
  const steps = named.length ? named.map((script: string) => ({ script })) : STATIC_SCRIPTS;
  const failed = runStatic(steps);
  if (failed.length) {
    writeSync(1, `static failed: ${failed.join(", ")}\n`);
    process.exit(1);
  }
}
