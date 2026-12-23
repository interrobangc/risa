// The static step, every check to its end (RISA-3851): `pnpm static` runs the
// project's static scripts in order, each to its end even after one fails, so a
// slice check names every miss in one run and not only the first. Each script's
// output follows a line naming it; a failed one ends with a line naming it and its
// exit code; the last line names every script that failed, and the exit is then 1.
//
// A step marked `stop` ends the run when it fails (a check the later ones can't
// run past); none is marked today.
//
// Under a check (RISA_CHECK_STATE set), each script's seconds go into the state's
// `static-times` as it ends, `<seconds> <script>` (RISA-4217): a static step that ate a
// check's budget (510 s against its usual 70) left no word of which script took it, and
// the stop blamed the unit step; check-run.sh's stop now names the scripts' times.
//
// A slice or quick check scales with its diff (RISA-4447): check-hook.sh's static step
// sets RISA_STATIC_CHANGED to the slice's own changed paths (one a line, deleted ones
// too), and the run takes only what those can affect (scopedSteps): format and lint on
// the changed files that are still there, and each whole-repo script only when a path
// among its inputs (INPUTS) changed; a change to the checks or their config (wide) runs
// every whole-repo script. Format and lint go whole only on a change to what their own
// verdicts read (WHOLE; RISA-4571): a line in loops/checks/context-pairs.json ran both over
// the repo, 300-650 s of a small change's check. An exceptions list whose changed lines are
// all entries (LISTS, read against RISA_STATIC_BASE) lints the files they name. Unset or empty, as under `pnpm check`, every script runs whole. A one-file
// test-only diff's static step took 400-620 s at load 13 before.
//
// The format step fixes files on a developer's machine and passes (RISA-4057). Under a check,
// which judges the commit it names, a run that passed but fixed some ends with exit 1 (formatted),
// so the check stops before its tests: risa check refuses the moved tree whatever they say.
//
// CLI: node static-all.ts [script ...]   the scripts to run with `pnpm run`, in
//   order; none given: STATIC_SCRIPTS, scoped by RISA_STATIC_CHANGED when it is set.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, writeSync } from "node:fs";
import { join } from "node:path";

import { isMain } from "../shared/is-main.mjs";

/**
 * A static step: a package.json script; `stop` ends the run when it fails. A scoped one
 * runs `as` (another script, its own name by default) with `args` appended, still under
 * its own name.
 */
export type StaticStep = { script: string; stop?: boolean; as?: string; args?: string[] };

/** `pnpm static`'s scripts, in the order the `&&` chain ran them. */
export const STATIC_SCRIPTS: readonly StaticStep[] = Object.freeze([
  { script: "format:check" },
  { script: "lint" },
  { script: "docs:headings" },
  { script: "lines:check" },
  { script: "modules:check" },
  { script: "rules:check" },
  { script: "models:check" },
  { script: "providers:check" },
  { script: "typecheck" },
  { script: "contexts" },
  { script: "times:missing" },
]);

// A code file ESLint, the line check and the rules read; a test file; a module the
// typecheck and the context map read (tsconfig.json's include, less its tests).
const CODE = /\.(mjs|cjs|js|ts|sh)$/;
const LINTED = /\.(mjs|ts)$/;
const TEST = /\.test\.(mjs|ts)$/;
const isModule = (p: string) =>
  /^(loops|backlog|ci|release|types)\//.test(p) && /\.(mjs|ts)$/.test(p) && !TEST.test(p);

/** The paths a whole-repo script reads: a change to none of them leaves it out of a scoped run. */
export const INPUTS: Readonly<Record<string, (path: string) => boolean>> = Object.freeze({
  "docs:headings": (p) =>
    /^loops\/docs\/[^/]+\.md$/.test(p) || p === "CHANGELOG.md" || p.startsWith("types/hub-read"),
  "lines:check": (p) => CODE.test(p),
  "modules:check": (p) => p.startsWith("loops/") && p.endsWith(".mjs") && !TEST.test(p),
  "rules:check": (p) => CODE.test(p),
  "models:check": (p) => CODE.test(p),
  "providers:check": (p) => CODE.test(p),
  typecheck: isModule,
  contexts: (p) => isModule(p) || p === "docs/context-map.json",
  "times:missing": (p) => TEST.test(p) || p.startsWith("ci/") || p === "risa-tiers.json",
});

// The checks themselves and their config: a change to one runs every script whole.
const WIDE = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.json",
  "eslint.config.mjs",
  ".prettierrc",
  ".prettierignore",
  "vitest.config.mjs",
  "risa.json",
  "loops/silent-catches.json",
]);
const wide = (p: string) => WIDE.has(p) || (p.startsWith("loops/checks/") && !TEST.test(p));

// What format's and lint's verdicts on an unchanged file read: a change to one runs that
// script over the whole repo.
const TOOLS = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"];
const WHOLE: Readonly<Record<string, ReadonlySet<string>>> = {
  "format:check": new Set([...TOOLS, ".prettierrc", ".prettierignore", "loops/checks/format-check.ts"]),
  lint: new Set([
    ...TOOLS,
    "eslint.config.mjs",
    "risa.json",
    "loops/checks/git-refs.ts",
    "loops/checks/lint-rules.ts",
    "loops/checks/lint-silent-catch.ts",
    "loops/silent-catches.json",
  ]),
};

/** The files holding lint's exceptions by path: an entry changes the verdict on its own file only. */
const LISTS = new Set(["loops/checks/lint-rules.ts", "loops/silent-catches.json"]);
const ENTRY = /^[-+]\s*"([^"\s]+\.(?:mjs|ts))"(?:: \d+)?,?$/;

/** The paths a `git diff -U0` of a list names; null when a changed line is anything but an entry. */
export function entriesChanged(diff: string): string[] | null {
  const at = diff.indexOf("\n@@");
  if (at < 0) return null;
  const paths = new Set<string>();
  for (const line of diff.slice(at + 1).split("\n")) {
    if (!/^[-+]/.test(line)) continue;
    const path = ENTRY.exec(line)?.[1];
    if (!path) return null;
    paths.add(path);
  }
  return [...paths];
}

/** FILE's changed entries on this branch since BASE; null (so lint runs whole) without a base or when git can't say. */
function entriesSince(base: string | undefined, file: string): string[] | null {
  if (!base) return null;
  try {
    const args = ["diff", "--no-ext-diff", "--no-color", "-U0", `${base}...HEAD`, "--", file];
    return entriesChanged(execFileSync("git", args, { encoding: "utf8" }));
  } catch (e) {
    console.error(`static: ${file}'s changes can't be read, so lint runs whole: ${(e as Error).message}`);
    return null;
  }
}

/**
 * The steps a diff of CHANGED paths (repo-relative, deleted ones too) can affect, from
 * STEPS in order: format:check and lint on the changed files EXISTS finds (lint through
 * `lint:files`), each whole when WHOLE names one of the paths, less a list whose changed
 * entries ENTRIES gives: lint takes the files they name. The others run only when INPUTS says
 * one of the paths is theirs, or on a wide path; a script INPUTS doesn't name always runs.
 * No path: STEPS as they are.
 */
export function scopedSteps(
  changed: readonly string[],
  steps: readonly StaticStep[] = STATIC_SCRIPTS,
  exists: (path: string) => boolean = existsSync,
  entries: (list: string) => string[] | null = (list) => entriesSince(process.env.RISA_STATIC_BASE, list),
): StaticStep[] {
  if (!changed.length) return [...steps];
  const all = changed.some(wide);
  const here = changed.filter(exists);
  const toLint = new Set(here.filter((p) => LINTED.test(p)));
  const lintWhole = changed.some((p) => {
    if (!WHOLE.lint.has(p)) return false;
    const named = LISTS.has(p) ? entries(p) : null;
    for (const f of named ?? []) if (exists(f)) toLint.add(f);
    return !named;
  });
  const linted = [...toLint];
  return steps.flatMap((step): StaticStep[] => {
    if (step.script === "format:check") {
      if (changed.some((p) => WHOLE["format:check"].has(p))) return [step];
      return here.length ? [{ ...step, args: here }] : [];
    }
    if (step.script === "lint" && lintWhole) return [step];
    if (step.script === "lint") return linted.length ? [{ ...step, as: "lint:files", args: linted }] : [];
    const reads = INPUTS[step.script];
    return all || !reads || changed.some(reads) ? [step] : [];
  });
}

/** Runs one step's script, its output going straight to this process's; returns its exit code. */
const runScript = ({ script, as = script, args = [] }: StaticStep) => {
  const r = spawnSync("pnpm", ["run", "--silent", as, ...args], { stdio: "inherit" });
  if (r.error) {
    console.error(`static: ${script} could not start: ${r.error.message}`);
    return 1;
  }
  return r.status ?? 1;
};

/**
 * Where a script's seconds go: STATE's `static-times`, a line each; nowhere without a state.
 * A write that fails is said once on stderr and never fails the step.
 */
export function timesTo(state: string | undefined): (script: string, seconds: number) => void {
  if (!state) return () => {};
  let said = false;
  return (script, seconds) => {
    try {
      appendFileSync(join(state, "static-times"), `${seconds} ${script}\n`);
    } catch (e) {
      if (!said) console.error(`static: the script times couldn't be kept: ${(e as Error).message}`);
      said = true;
    }
  };
}

/** Whether the format step fixed files under the check whose state folder STATE is. */
export const formatted = (state: string | undefined): boolean =>
  !!state && existsSync(join(state, "formatted"));

/**
 * Runs STEPS in order, each to its end unless a failed one is marked `stop`;
 * returns the names of the scripts that failed, in order. Lines go out with
 * writeSync: console.log on a pipe is async, so a header could land after the
 * output of the script it names.
 */
export function runStatic(
  steps: readonly StaticStep[],
  {
    run = runScript,
    log = (line: string) => writeSync(1, `${line}\n`),
    timed = timesTo(process.env.RISA_CHECK_STATE),
    clock = () => performance.now(),
  } = {},
): string[] {
  const failed: string[] = [];
  for (const step of steps) {
    const { script, stop } = step;
    log(`── static: ${script} ──`);
    const t0 = clock();
    const code = run(step);
    timed(script, Math.round((clock() - t0) / 1000));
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
  const changed = (process.env.RISA_STATIC_CHANGED ?? "").split("\n").filter(Boolean);
  const steps: StaticStep[] = named.length
    ? named.map((script: string) => ({ script }))
    : scopedSteps(changed);
  const left = STATIC_SCRIPTS.filter((s) => !steps.some((t) => t.script === s.script));
  if (!named.length && steps.some((s) => s.args)) {
    const none = left.length
      ? `; left out, none of their inputs changed: ${left.map((s) => s.script).join(", ")}`
      : "";
    writeSync(1, `static: scoped to the ${changed.length} changed files${none}\n`);
  }
  const failed = runStatic(steps);
  if (failed.length) {
    writeSync(1, `static failed: ${failed.join(", ")}\n`);
    process.exit(1);
  }
  if (formatted(process.env.RISA_CHECK_STATE)) {
    writeSync(
      1,
      "static: every script passed, but the format step fixed files the checked commit lacks: commit them, then check again\n",
    );
    process.exit(1);
  }
}
