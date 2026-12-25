// One topic branch pushed to origin as it stands (RISA-4171): plain, never forced, so origin's copy is
// only ever moved forward. A landing's own push of the trunk is tip-readings.ts's.
import { spawnSync } from "node:child_process";

/** How long one push may take before it is given up for this tick. */
const PUSH_TIMEOUT_MS = 60_000;

export type Pushed =
  | { pushed: true }
  /** REJECTED: origin holds commits this branch lacks (a push only force would win); else it couldn't be reached or the like. */
  | { pushed: false; rejected: boolean; why: string };

/** git's words for a push origin refused because the branch isn't a fast-forward of its copy. */
const REJECTED = /\[rejected\]|non-fast-forward|fetch first|stale info/;

/**
 * Push MAIN's local BRANCH, or its commit TIP, to origin's branch of the same name, never forced, with no prompt. A push
 * that changes nothing is `pushed` too. Never throws.
 */
export function pushBranch(
  main: string,
  branch: string,
  { env = process.env, tip }: { env?: NodeJS.ProcessEnv; tip?: string } = {},
): Pushed {
  const ref = `refs/heads/${branch}`;
  const r = spawnSync("git", ["-C", main, "push", "--quiet", "origin", `${tip || ref}:${ref}`], {
    env: { ...env, GIT_TERMINAL_PROMPT: "0" },
    encoding: "utf8",
    stdio: ["ignore", "ignore", "pipe"],
    timeout: PUSH_TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  if (r.status === 0) return { pushed: true };
  const said = `${r.stderr ?? ""}${r.error ? r.error.message : ""}`.trim();
  const rejected = REJECTED.test(said);
  const line =
    said
      .split("\n")
      .filter((l) => (rejected ? REJECTED.test(l) : l.trim()))
      .pop()
      ?.trim() || `exit ${r.status ?? "none"}`;
  return { pushed: false, rejected, why: line };
}
