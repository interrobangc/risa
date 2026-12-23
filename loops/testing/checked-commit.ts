// The record of a worktree's passing check (RISA-5043): the `*-checked` marker in its git dir, which
// `check` writes on a pass, its first word the commit that passed.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The commit the passing check of the worktree whose git dir is GITDIR names, or null with none to read. */
export function checkedCommit(gitDir: string): string | null {
  try {
    const marker = readdirSync(gitDir).find((f: string) => f.endsWith("-checked"));
    return marker ? readFileSync(join(gitDir, marker), "utf8").trim().split(/\s+/)[0] || null : null;
  } catch {
    // fallback: no readable marker is no record
    return null;
  }
}
