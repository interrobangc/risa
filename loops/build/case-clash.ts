// Paths that clash by case alone (RISA-2364). On a case-insensitive file system (macOS,
// `core.ignorecase=true`) `git merge` of a branch adding `PeopleStack.ts` into one holding
// `peopleStack.ts` succeeds: the commit holds both paths, but the worktree has one file, written
// over with the second's content. The lander asks before it merges; path-based, so it behaves the
// same on Linux.
//
//   caseClashes(paths)                 groups of two or more paths (or folders) equal but for case
//   mergeCaseClashes(git, ours, theirs) caseClashes of the tree a merge of the two would write

type Git = (args: string[]) => { status: number | null; stdout: string; stderr: string };

/**
 * Groups of two or more distinct paths equal under toLowerCase(). Every prefix of a path is
 * compared too, so a folder clash (`Oven/a.txt` vs `oven/b.txt`) is found as `Oven` vs `oven`.
 */
export function caseClashes(paths: string[]): string[][] {
  const byFolded = new Map<string, Set<string>>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join("/");
      const folded = prefix.toLowerCase();
      const seen = byFolded.get(folded) ?? new Set<string>();
      seen.add(prefix);
      byFolded.set(folded, seen);
    }
  }
  const groups = [...byFolded.values()].filter((s) => s.size > 1).map((s) => [...s].sort());
  // A clash under a clashing folder is the folder's: report the outermost only.
  const folders = groups.map((g) => g[0].toLowerCase());
  return groups.filter((g) => {
    const folded = g[0].toLowerCase();
    return !folders.some((f) => f !== folded && folded.startsWith(`${f}/`));
  });
}

/**
 * The case clashes in the tree a merge of THEIRS into OURS would write (`git merge-tree`), none
 * when the merge has a content conflict (the merge itself reports that).
 */
export function mergeCaseClashes(git: Git, ours: string, theirs: string): string[][] {
  const merged = git(["merge-tree", "--write-tree", ours, theirs]);
  if (merged.status !== 0) return [];
  const tree = merged.stdout.split("\n")[0].trim();
  const listed = git(["ls-tree", "-r", "--name-only", "-z", tree]);
  if (listed.status !== 0)
    throw new Error(`git ls-tree ${tree} exited ${listed.status}: ${listed.stderr.trim()}`);
  return caseClashes(listed.stdout.split("\0").filter(Boolean));
}
