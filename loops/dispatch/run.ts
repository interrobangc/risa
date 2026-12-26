// Running a command from a tick: each within a limit, the heartbeat told of it while it runs.
import { basename, join } from "node:path";
import { RUN_GROUP_GRACE_MS, boundedRun } from "../shared/bounded-run.ts";
import { sessionsMayHaveChanged } from "../shared/tick-memo.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import { HERE } from "./code-stamp.ts";
import { runLimit } from "./worktrees.ts";

/** A command run() has in flight: its short name and the longest it may take (ms). */
export type RunWatch = (busy: { what: string; limitMs: number } | null) => void;

/** Told as each command run() starts, and with null as it ends (step-memory.ts beatRuns). */
let onRun: RunWatch | null = null;

/** Sets the watch on run()'s commands; null drops it. */
export const setOnRun = (fn: RunWatch | null) => {
  onRun = fn;
};

/** The first script a command line names (`session.sh`), else its program. */
const shortName = (cmd: string, args: string[]) =>
  /[\w-]+\.(?:sh|ts|mjs)\b/.exec(args.join(" "))?.[0] ?? basename(cmd);

/** CMD ARGS within a limit (opts.timeout, else runLimit), as shared/bounded-run.ts runs it, onRun told of it. Any but git or a --dry-run may start or end a session. */
export const run = (cmd: string, args: string[], opts: Record<string, any> = {}) => {
  const timeout = opts.timeout ?? runLimit();
  onRun?.({ what: shortName(cmd, args), limitMs: timeout + RUN_GROUP_GRACE_MS });
  try {
    return boundedRun(cmd, args, { ...opts, timeout });
  } finally {
    onRun?.(null);
    if (cmd !== "git" && !args.includes("--dry-run")) sessionsMayHaveChanged();
  }
};

/** This release's own backlog command, run in MAIN. */
export const backlog = (main: string, args: string[]) =>
  run("node", [...TS_HOOK_ARGS, join(HERE, "commands/backlog-front.ts"), ...args], { cwd: main });

/** A run's outcome in a line: its last line, or how it failed. */
export const resultOf = (r: { ok: boolean; code: number | null; out: string; err: string }) =>
  r.ok
    ? r.out.split("\n").pop() || "ok"
    : `failed (exit ${r.code ?? "timeout"}): ${(r.err || r.out).split("\n").pop()}`;
