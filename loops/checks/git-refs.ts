// checks/git-refs.ts: the ref lookup the checks that compare HEAD with a trunk share.
import { execFileSync } from "node:child_process";

/** The first ref of REFS that names a commit in REPO, else null. */
export const firstRef = (repo: string, refs: string[]): string | null => {
  for (const ref of refs) {
    try {
      execFileSync("git", ["-C", repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
        stdio: "ignore",
      });
      return ref;
    } catch {
      // fallback: no such ref here, the next
    }
  }
  return null;
};
