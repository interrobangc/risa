// A command run beside others in one test case (check-plan.test.mjs, planning/plan-check.test.mjs).
import type { ChildProcess } from "node:child_process";
import { spawnGroup } from "./test-temp.mjs";

/**
 * Writes INPUT to CHILD's stdin and closes it. A child that ends without reading it closes the pipe (EPIPE, or
 * ECONNRESET with some of it unread): no fault of the run, whose exit and output say what happened, and never an
 * uncaught error (RISA-4281, RISA-5750). Any other error on it goes to FAIL.
 */
export function feedStdin(child: ChildProcess, input: string, fail: (e: Error) => void): void {
  child.stdin?.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code !== "EPIPE" && e.code !== "ECONNRESET") fail(e);
  });
  child.stdin?.end(input);
}

/**
 * runGroup without blocking, so a case's CLI runs go at once: CMD ARGS in a process group
 * of its own, INPUT on its stdin (none: stdin closed), killed at LIMIT seconds; its status
 * and output. It rejects when the command can't be started.
 */
export function runAsync(
  cmd: string,
  args: string[],
  {
    input,
    limit = 30,
    ...opts
  }: { input?: string; env?: NodeJS.ProcessEnv; cwd?: string; limit?: number } = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const child = spawnGroup(cmd, args, {
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    limit,
    ...opts,
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8").on("data", (d: string) => (stdout += d));
  child.stderr?.setEncoding("utf8").on("data", (d: string) => (stderr += d));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status: number | null) => resolve({ status, stdout, stderr }));
    if (input !== undefined) feedStdin(child, input, reject);
  });
}
