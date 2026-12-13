// A Sonnet slice steps up (RISA-2852): `risa step-up "<why>"`, run in its slice worktree,
// writes the reason as the Opus rerun's brief and prints the two hand-off lines; the
// orchestrator then runs `slice <topic> <n> --redo stepped-up`.
//
// Exports:
//   StepUpRefusal            a refused step-up; its message is one line
//   stepUp({ worktree, why, main, env })  reads WORKTREE's branch (slice/<topic>/<n>),
//       writes the brief (slice-redo.ts redoBriefPath) and returns the hand-off lines
//       (slice-failures.ts stepUpHandoff). Refuses a branch that isn't a slice's, an empty
//       reason, a slice with a rerun recorded and one whose model (slice-session.ts
//       modelOf) isn't sonnet, and a failed git read (its stderr). MAIN: RISA_MAIN, else the
//       worktree's repo's first worktree.
//
// CLI: node slice-step-up.ts "<why>"   in the slice worktree; a refusal: its line, exit 1.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { branchKinds } from "../config/config.mjs";
import { mainCheckout, stepUpHandoff } from "./slice-failures.ts";
import { redoBriefPath, redoModel } from "./slice-redo.ts";
import { modelOf } from "./slice-session.ts";

type Env = Record<string, string | undefined>;

/** A refused step-up. */
export class StepUpRefusal extends Error {}

/** Git's one line of output in CWD; a failed git is a refusal naming its stderr (RISA-3443). */
const gitLine = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0)
    throw new StepUpRefusal(
      `git ${args.join(" ")} failed in ${cwd}: ${(r.stderr || "").trim() || r.error?.message || `exit ${r.status}`}`,
    );
  return r.stdout.trim();
};

export function stepUp({
  worktree,
  why,
  main,
  env = process.env,
}: {
  worktree: string;
  why: string;
  main?: string;
  env?: Env;
}): string {
  const branch = gitLine(worktree, "rev-parse", "--abbrev-ref", "HEAD");
  const slice = branchKinds().sliceOf(branch);
  if (!slice) throw new StepUpRefusal(`not on a slice branch (${branch}): nothing to step up`);
  const reason = why.trim();
  if (!reason) throw new StepUpRefusal('an empty reason: say why, as step-up "<why>"');
  const { topic, n } = slice;
  const root = main ?? mainCheckout(worktree, env);
  if (redoModel(root, topic, n, env))
    throw new StepUpRefusal(`slice ${n} of ${topic} has already rerun on opus: no second rerun`);
  const model = modelOf(root, worktree, topic, n);
  if (model !== "sonnet")
    throw new StepUpRefusal(`slice ${n} of ${topic} runs on ${model}, not sonnet: nothing to step up`);
  const brief = redoBriefPath(root, topic, n, env);
  mkdirSync(dirname(brief), { recursive: true });
  writeFileSync(brief, `This slice stepped up from Sonnet: ${reason}\n`);
  return stepUpHandoff(n);
}

if (isMain(import.meta.url)) {
  try {
    const worktree = gitLine(process.cwd(), "rev-parse", "--show-toplevel");
    console.log(stepUp({ worktree, why: process.argv.slice(2).join(" ") }));
  } catch (e) {
    console.error(`step-up: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}
