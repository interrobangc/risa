// The commit a landing is started on, read in the call that starts it: `risa job` hands it on (`--at`), so what
// the builder commits or edits once that call has returned is no part of the landing, however long the
// command itself takes to start.
import { spawnSync } from "node:child_process";

const COMMAND = "check-and-land";

/**
 * CMD, a `check-and-land` as typed, with the commit CWD's worktree is at; null for any other command, for one
 * that names its commit, and where git can't say (the command then says why). Throws over uncommitted work.
 */
export function atCommit(cmd: string[], cwd: string): string[] | null {
  if (cmd.indexOf(COMMAND) < 1 || cmd.includes("--at")) return null;
  const r = spawnSync("git", ["-C", cwd, "status", "--porcelain=v2", "--branch"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const at = /^# branch\.oid ([0-9a-f]{40,64})$/m.exec(r.stdout ?? "")?.[1];
  if (r.status !== 0 || !at) return null;
  if (r.stdout.split("\n").some((l: string) => l && !l.startsWith("#")))
    throw new Error(`${COMMAND}: commit your work first: ${cwd} has uncommitted changes`);
  return [...cmd, "--at", at];
}
