// A slice's stack comes down at its hand-off (RISA-3108): the orchestrator's read of a
// final hand-off (`watch --handoff <n>`) runs `commands/stack.sh down <topic>-<n> --if-up` for the
// slice's worktree, so the slice agent never runs `stack down` itself (Claude's auto-mode
// classifier denied it). A worktree with no stack, or none at all, is a quiet no-op; a
// failed stack down says so with the line to run, and never fails the read. A fix
// request's `stack up` brings the stack back.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { toolCmd } from "../config/config.ts";
import { sliceWorktree } from "./slice-name.ts";

const STACK_SH = fileURLToPath(new URL("../commands/stack.sh", import.meta.url));

/** What the stack down said: its line (empty when there was no stack) and whether it failed. */
export type HandoffStack = { said: string; failed: boolean };

/**
 * Take down the stack of slice N's worktree (`<mainDir>/.loops/<topic>-<n>`), if it has one.
 * `stackSh` and `env` are for tests.
 */
export function stackDownAtHandoff(
  mainDir: string,
  topic: string,
  n: string,
  opts: { stackSh?: string; env?: NodeJS.ProcessEnv } = {},
): HandoffStack {
  const name = `${topic}-${n}`;
  if (!existsSync(sliceWorktree(mainDir, topic, n))) return { said: "", failed: false };
  const r = spawnSync("bash", [opts.stackSh ?? STACK_SH, "down", name, "--if-up"], {
    cwd: mainDir,
    encoding: "utf8",
    env: opts.env ?? process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.status === 0) return { said: String(r.stdout ?? "").trim(), failed: false };
  const why = String(r.stderr ?? "").trim() || r.error?.message || `exit ${r.status}`;
  return {
    said: `${name}'s stack didn't come down (${why}): ${toolCmd.prd} stack down ${name}`,
    failed: true,
  };
}
