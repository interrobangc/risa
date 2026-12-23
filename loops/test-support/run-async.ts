// A command run beside others in one test case (check-plan.test.mjs, planning/plan-check.test.mjs).
import { spawnGroup } from "./test-temp.mjs";

/**
 * runGroup without blocking, so a case's CLI runs go at once: CMD ARGS in a process group
 * of its own, INPUT on its stdin (none: stdin closed), killed at LIMIT seconds; its status
 * and output.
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
  if (input !== undefined) child.stdin?.end(input);
  return new Promise((resolve) =>
    child.on("close", (status: number | null) => resolve({ status, stdout, stderr })),
  );
}
