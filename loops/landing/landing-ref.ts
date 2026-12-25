// The names of a landing's own worktree and branch (landing-tree.ts makes them), for what must tell one
// from the builder's: landing's parts, and `sync` and `tier`, which run in either. It loads nothing.

/** Set for the `risa pr`, `review` and `land` of `check-and-land`: the landing's worktree, whose branch they read, push and merge. */
export const LANDING_TREE = "RISA_LANDING_TREE";
const PREFIX = "landing/";
const FOLDER = ".land-";

/** On a merge into a branch that brings what a landing beside it added: the branch, and the landing's commit (trunk-facts.ts ownLine). */
export const LANDED_TRAILER = "Risa-Landing";
/** LANDED_TRAILER's line for a merge that brings the commit AT of a landing of BRANCH. */
export const landedLine = (branch: string, at: string): string => `${LANDED_TRAILER}: ${branch} ${at}`;

/** The name, for a review in a detached copy of a landing's commit, of the variable that says which branch it is of. */
export const LANDING_BRANCH = "RISA_LANDING_BRANCH";

/** The folder, in `.loops/`, of the worktree of a landing started in the builder's folder NAME. */
export const treeName = (name: string): string => `${FOLDER}${name}`;
/** Whether the folder NAME in `.loops/` is a landing's worktree, never a topic's. */
export const isTree = (name: string): boolean => name.startsWith(FOLDER);

/** The local branch a landing of BRANCH works on. */
export const landingRef = (branch: string): string => `${PREFIX}${branch}`;
/** The branch the landing's branch REF is for; null for any other branch. */
export const landingOfRef = (ref: string): string | null =>
  ref.startsWith(PREFIX) ? ref.slice(PREFIX.length) : null;
