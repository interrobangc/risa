// A Sonnet slice's real hand-off check failures (RISA-2117): at its second, the check
// runner's last line tells the slice to hand off with `rerun on opus`, and the
// orchestrator runs `prd slice <topic> <n> --redo check-failed-twice`.
//
// A failure is real when it is a `slice hand-off` check of that worktree that failed, and
// not: every failed test file flaky; stopped by a limit (`breach`: budget or silence); or
// run after the load gate gave up (`loadWaited` at RISA_LOAD_WAIT, 600 s); or a time-gate
// failure (verdict `fail`: its tests passed but it took too long). A test that
// timed out under load and was recorded as a plain failed file still counts.
//
// Exports:
//   realFailures(runs, worktree, env)  the check log's runs (check-times.mjs parseLog) that
//       are WORKTREE's real hand-off failures (WORKTREE: its path or its name, the log's
//       second field). Pure.
//   rerunHandoff(n)                     the hand-off's first two lines for the rerun
//   stepUpHandoff(n)                    the same for a step-up (slice-step-up.ts)
//   mainCheckout(worktree, env)         the main checkout: RISA_MAIN, else the first worktree
//   RERUN_LINE                          the line the check runner prints at the second
//   afterCheck({ worktree, branch, main, log, env, model })  RERUN_LINE when the branch is
//       a slice branch whose model (MODEL, default slice-session.ts modelOf) is sonnet, no
//       rerun is recorded (slice-redo.ts redoModel) and the log has two or more real
//       failures for the worktree; else null.
//
// CLI: node slice-failures.ts after-check <worktree> [--log <file>]   check-run.sh runs it
//     after a failed `slice hand-off` check; prints afterCheck's line, or nothing. The log:
//     --log, else RISA_CHECK_LOG, else <main>/.loops/.check-times.log (the main checkout:
//     RISA_MAIN, else the worktree's repo's first worktree). Never fails: an error it can't
//     judge past is one stderr line, `slice-failures: couldn't judge the rerun: <error>`.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { branchKinds } from "../config/config.mjs";
import { parseLog } from "../check-times.mjs";
import { redoModel } from "./slice-redo.ts";

type Env = Record<string, string | undefined>;
type Run = {
  worktree: string;
  reason: string;
  exit: number;
  failedFiles: string[];
  flakyFiles: string[];
  breach: string;
  verdict: string;
  loadWaited: number | null;
};

/** The load gate's limit, in seconds (lib.sh load_gate_wait). */
const loadLimit = (env: Env) => {
  const v = Number(env.RISA_LOAD_WAIT);
  return env.RISA_LOAD_WAIT && Number.isFinite(v) && v >= 0 ? v : 600;
};

/** WORKTREE's real `slice hand-off` check failures among RUNS. Pure. */
export function realFailures<R extends Run>(runs: R[], worktree: string, env: Env = process.env): R[] {
  const name = basename(worktree);
  const limit = loadLimit(env);
  return runs.filter(
    (r) =>
      r.worktree === name &&
      r.reason === "slice hand-off" &&
      r.exit !== 0 &&
      !r.breach &&
      r.verdict !== "fail" &&
      !(r.loadWaited !== null && r.loadWaited >= limit) &&
      !(r.failedFiles.length > 0 && r.failedFiles.every((f) => r.flakyFiles.includes(f))),
  );
}

/** The hand-off's first two lines for the rerun: the marker alone (slice-handoff.mjs isFinal), then `rerun on opus`. */
export const rerunHandoff = (n: string | number) => `Hand-off: slice ${n}\nrerun on opus`;

/** A step-up's two lines (slice-step-up.ts): the second names it, so it isn't the two failures'. */
export const stepUpHandoff = (n: string | number) => `${rerunHandoff(n)} (stepped-up)`;

export const RERUN_LINE = (n: string | number) =>
  `This Sonnet slice failed its check twice: hand off now with "Hand-off: slice ${n}" alone on the first line and "rerun on opus" on the next`;

/** The rerun line when this check was a Sonnet slice's second real failure, else null. */
export async function afterCheck({
  worktree,
  branch,
  main,
  log,
  env = process.env,
  model,
}: {
  worktree: string;
  branch: string;
  main: string;
  log: string;
  env?: Env;
  model?: (main: string, worktree: string, topic: string, n: string) => string;
}): Promise<string | null> {
  const slice = branchKinds().sliceOf(branch);
  if (!slice) return null;
  const { topic, n } = slice;
  if (redoModel(main, topic, n, env)) return null;
  const modelFn = model ?? (await import("./slice-session.ts")).modelOf;
  if (modelFn(main, worktree, topic, n) !== "sonnet") return null;
  const text = existsSync(log) ? readFileSync(log, "utf8") : "";
  return realFailures(parseLog(text).runs, worktree, env).length >= 2 ? RERUN_LINE(n) : null;
}

/** The main checkout: RISA_MAIN, else WORKTREE's repo's first worktree. */
export function mainCheckout(worktree: string, env: Env = process.env) {
  if (env.RISA_MAIN) return env.RISA_MAIN;
  const r = spawnSync("git", ["-C", worktree, "worktree", "list", "--porcelain"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const first = r.status === 0 ? (r.stdout.split("\n")[0] ?? "").replace(/^worktree /, "") : "";
  if (!first) throw new Error(`no main checkout from ${worktree} (git worktree list exited ${r.status})`);
  return first;
}

if (isMain(import.meta.url)) {
  const [cmd, worktree, ...rest] = process.argv.slice(2);
  if (cmd !== "after-check" || !worktree) {
    console.error("usage: slice-failures.ts after-check <worktree> [--log <file>]");
    process.exitCode = 1;
  } else {
    try {
      const i = rest.indexOf("--log");
      const main = mainCheckout(worktree);
      const log =
        (i >= 0 ? rest[i + 1] : undefined) ||
        process.env.RISA_CHECK_LOG ||
        join(main, ".loops", ".check-times.log");
      const b = spawnSync("git", ["-C", worktree, "branch", "--show-current"], { encoding: "utf8" });
      if (b.status !== 0) throw new Error(`the branch of ${worktree}: git exited ${b.status}`);
      const branch = b.stdout.trim();
      const line = branch ? await afterCheck({ worktree, branch, main, log }) : null;
      if (line) console.log(line);
    } catch (e) {
      // the check's exit stands; the rerun it couldn't judge says so
      console.error(`slice-failures: couldn't judge the rerun: ${e instanceof Error ? e.message : e}`);
    }
  }
}
