// The commit a landing is started on, read in the call that starts it: `risa job` hands it on (`--at`), so what
// the builder commits or edits once that call has returned is no part of the landing, however long the
// command itself takes to start. The landing's own branch is made there and then too, which keeps the
// dispatcher from pushing a newer commit to the pull request (dispatch/step-branch-push.ts).
import { spawnSync } from "node:child_process";
import { landingRef } from "./landing-ref.ts";

const COMMAND = "check-and-land";

/**
 * CMD, a `check-and-land` as typed, with the commit CWD's worktree is at; null for any other command, for one
 * that names its commit, and where git can't say (the command then says why). Throws over uncommitted work.
 */
export function atCommit(cmd: string[], cwd: string): string[] | null {
  const i = cmd.indexOf(COMMAND);
  if (i < 1 || cmd.includes("--at")) return null;
  const r = spawnSync("git", ["-C", cwd, "status", "--porcelain=v2", "--branch"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const at = /^# branch\.oid ([0-9a-f]{40,64})$/m.exec(r.stdout ?? "")?.[1];
  if (r.status !== 0 || !at) return null;
  if (r.stdout.split("\n").some((l: string) => l && !l.startsWith("#")))
    throw new Error(`${COMMAND}: commit your work first: ${cwd} has uncommitted changes`);
  const branch = /^# branch\.head (.+)$/m.exec(r.stdout)?.[1] ?? "";
  // One that is there may hold what an earlier landing added: it stays as it is.
  if (cmd.slice(i + 1).some((w) => branch === w || branch.endsWith(`/${w}`)))
    spawnSync("git", ["-C", cwd, "update-ref", `refs/heads/${landingRef(branch)}`, at, ""], {
      stdio: "ignore",
    });
  return [...cmd, "--at", at];
}
