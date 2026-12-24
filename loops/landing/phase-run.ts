// What the landing's phases share to run other programs: git, and a child's exit and output as a
// shell reads them.
import { spawnSync } from "node:child_process";
import { constants } from "node:os";

/** S without its last newlines, as a shell's $(…) gives it. */
export const trimmed = (s: string | null) => (s ?? "").replace(/\n+$/, "");

/** A child's exit as a shell reads it: 128 + n for a signal, which is no answer of the child's own. */
export const exitOf = (r: { status: number | null; signal: NodeJS.Signals | null }) =>
  r.status ?? (r.signal ? 128 + constants.signals[r.signal] : 127);

/** Git in DIR: null where it failed, its own words on stderr; `ignore` is for a question whose no is an answer. */
export const gitIn =
  (dir: string, stderr: "inherit" | "ignore" = "inherit") =>
  (...args: string[]) => {
    const r = spawnSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", stderr],
      maxBuffer: 64 * 1024 * 1024,
    });
    return r.status === 0 ? trimmed(r.stdout) : null;
  };
