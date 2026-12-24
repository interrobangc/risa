// What `new` decides of a worktree before it makes one, on facts handed in: each refusal in the order
// loops/commands/new.sh has always checked them, what each kind is named and based on, a slice's restart, its
// plan and its side, a behind base's forward, and how the worktree is added. A fact handed as a function is
// read only when the rule gets to it, as the script read it; loops/commands/new-first.ts gathers them and
// carries out. The wait for a slice slot is slot-wait.ts' waitAtStart.

/** The configured branch prefixes, each with its slash. */
export type Prefixes = { prd: string; slice: string; plan: string; hotfix: string };

/** A refusal's line, or "" for none. */
type Line = string;

/** A topic's (or a hotfix's) name that isn't one, or "". */
export const topicRefusal = (topic: string): Line =>
  /^[a-z0-9][a-z0-9-]*$/.test(topic)
    ? ""
    : `refused: topic "${topic}": lowercase letters, digits and dashes, starting with a letter or digit`;

/** --restart or --continue asked of another kind than a slice, or "". */
export const sliceOnlyRefusal = (f: { kind: string; restart: boolean; continuing: boolean }): Line =>
  (f.restart || f.continuing) && f.kind !== "slice" ? "--restart and --continue are a slice's" : "";

/**
 * One PRD worktree more than the cap allows, or "". A worktree that is there already is no new one.
 * @param f.count the PRD worktrees there are
 * @param f.from what set the cap
 */
export const prdCapRefusal = (f: {
  exists: boolean;
  count: number;
  max: number;
  from: string;
  prdCmd: string;
}): Line =>
  !f.exists && f.count >= f.max
    ? `already ${f.count} PRD worktrees (cap ${f.max}; from ${f.from}: ${f.prdCmd} dispatch --cap <n> changes it)`
    : "";

/** A slice's number that isn't digits, or "". */
export const sliceNumberRefusal = (n: string): Line => (/^[0-9]+$/.test(n) ? "" : "slice number: digits");

/** What a slice's words after its number ask. `missing`: --redo came with no reason, which the shell says in its own words. */
export type SliceAsked =
  { restart: boolean; continuing: boolean; redo: string } | { refuse: string } | { missing: "redo" };

/**
 * A slice's words after its number, on what the options before the kind set already.
 * @param rest the words after the number
 */
export function sliceOptions(rest: string[], before: { restart: boolean; continuing: boolean }): SliceAsked {
  let { restart, continuing } = before;
  let redo = "";
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === "--restart") restart = true;
    else if (word === "--continue") continuing = true;
    else if (word === "--redo") {
      const why = rest[++i];
      if (!why) return { missing: "redo" };
      redo = why;
    } else return { refuse: `slice takes --restart, --continue or --redo <why>, not ${word}` };
  }
  return { restart, continuing, redo };
}

/** A rerun asked with a restart or a --continue start, or "". */
export const redoRefusal = (f: { redo: string; restart: boolean; continuing: boolean }): Line =>
  f.redo && (f.restart || f.continuing)
    ? "--redo continues the slice itself: not with --restart or --continue"
    : "";

/**
 * What a slice asked with --restart or --continue does about a worktree that is there: its session restarted,
 * its session started with the --continue prompt, or the start going on as a new slice's.
 * @param f.exists the slice's worktree folder is there
 * @param f.crossHome RISA_CROSS_HOME, "" when unset or empty: a side starts no session
 * @param f.enabled whether this machine starts slices headless, asked only when it decides
 */
export function restartChoice(f: {
  restart: boolean;
  continuing: boolean;
  exists: boolean;
  dir: string;
  crossHome: string;
  enabled: () => boolean;
}): { refuse: string } | { does: "restart" | "continue" | "go" } {
  if (!f.restart && !(f.continuing && f.exists)) return { does: "go" };
  if (!f.exists) return { refuse: `--restart: no worktree ${f.dir}` };
  if (f.restart) return { does: "restart" };
  return { does: !f.crossHome && f.enabled() ? "continue" : "go" };
}

/**
 * Whether the registry is asked if the topic is flagged replan: for a new slice only (a rerun and a resumed
 * branch never), and only when the rows were read.
 * @param f.rows the start's read left the registry's rows
 */
export const replanAsked = (f: { redo: string; branchExists: () => boolean; rows: () => boolean }): boolean =>
  !f.redo && !f.branchExists() && f.rows();

/**
 * Why a new slice of a topic flagged replan is refused, or "".
 * @param f.code how the registry's check ended: 0 flagged, 3 not; any other can't tell, and refuses too
 * @param f.said what it said, its first line named
 */
export function replanRefusal(f: { topic: string; code: number; said: string }): Line {
  if (f.code === 0)
    return `refused: ${f.topic} is flagged replan: land what is merged, then rotate (no new slice until it is replanned)`;
  if (f.code === 3) return "";
  return `refused: can't tell whether ${f.topic} is flagged replan (commands/close-verdict.ts replan-close exited ${f.code}): ${f.said.split("\n")[0] ?? ""}`;
}
