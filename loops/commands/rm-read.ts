// What rm's fronts share (rm-checks.ts, rm-registry-step.ts): the flags as given, a refusal, and git's answers.
import { execFileSync } from "node:child_process";

/** The flags as given: each `--key value`. */
export type Asked = Record<string, string | undefined>;

/** A refusal: its line, nothing removed. */
export class Refused extends Error {}
export const refuse = (line: string): never => {
  throw new Refused(line);
};

export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** git's output in DIR, trimmed, or null when it fails (an unknown ref, "not an ancestor"). */
export function git(dir: string, ...args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    }).trim();
  } catch {
    // fallback: every caller reads null as "can't say", which never lets a removal through
    return null;
  }
}
export const merged = (repo: string, branch: string, into: string) =>
  git(repo, "merge-base", "--is-ancestor", branch, into) !== null;
