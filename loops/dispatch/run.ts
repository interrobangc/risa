// Running a command from a tick: each within a limit, the heartbeat told of it while it runs.
import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, openSync } from "node:fs";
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

/**
 * SCRIPT ARGS under bash, detached (offload-runner-0): its own process group, outliving the
 * tick, its output appended to LOG: a rotation waits for the end of the session it replaces, and a
 * removal for a whole worktree to go, longer than a tick's run may take. Ok once started; a missing
 * script or a log that can't be opened fails, said in err; a start that fails later is written
 * to LOG.
 */
export function detach(
  script: string,
  args: string[],
  { cwd, env, log }: { cwd: string; env: NodeJS.ProcessEnv; log: string },
) {
  const failed = (err: string) => ({ ok: false, code: null, out: "", err, pid: undefined });
  if (!existsSync(script)) return failed(`${script} is missing`);
  let fd: number;
  try {
    fd = openSync(log, "a");
  } catch (e) {
    return failed(`couldn't open ${log}: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    const child = spawn("bash", [script, ...args], { cwd, env, detached: true, stdio: ["ignore", fd, fd] });
    child.on("error", (e: Error) => appendFileSync(log, `bash ${script} didn't start: ${e.message}\n`));
    child.unref();
    return {
      ok: true,
      code: 0,
      out: `started (pid ${child.pid ?? "?"}, its output in ${log})`,
      err: "",
      pid: child.pid,
    };
  } finally {
    closeSync(fd);
    sessionsMayHaveChanged();
  }
}

/** This release's own backlog command, run in MAIN. */
export const backlog = (main: string, args: string[]) =>
  run("node", [...TS_HOOK_ARGS, join(HERE, "commands/backlog-front.ts"), ...args], { cwd: main });

/** A run's outcome in a line: its last line, or how it failed. */
export const resultOf = (r: { ok: boolean; code: number | null; out: string; err: string }) =>
  r.ok
    ? r.out.split("\n").pop() || "ok"
    : `failed (exit ${r.code ?? "timeout"}): ${(r.err || r.out).split("\n").pop()}`;
