// What `rm` decides of a worktree before it removes anything and once it is gone, on facts handed in: each
// refusal in the order loops/commands/rm.sh has always checked them, which checks follow, and what becomes of
// the branch. The registry's part is rm-registry.ts. A fact handed as a function is read only when the rule
// gets to it, as the script read it; loops/commands/rm-first.ts and rm-fate.ts gather them and carry out.

/** The configured branch prefixes, each with its slash. */
export type Prefixes = { prd: string; slice: string; plan: string; hotfix: string };

/** A refusal's line, or "" for none. */
type Line = string;

/** Whether git is asked to repair a worktree's folder: its .git link is lost and git still lists it (asked only then). */
export const repairAsked = (f: { gitLink: boolean; listed: () => boolean }): boolean =>
  !f.gitLink && f.listed();

/** Why a repair that left no .git link ends rm, or "". */
export const repairRefusal = (name: string, gitLinkNow: boolean): Line =>
  gitLinkNow
    ? ""
    : `rm: ${name}'s worktree has lost its .git link and git couldn't repair it; nothing was removed`;
