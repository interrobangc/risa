// The order of a start (`new`), on facts handed in: every refusal loops/commands/new.sh held before it makes a
// worktree, in the order it has always checked them, each rule new-rules.ts'. newFirst runs for every kind; a
// slice goes on in newSlice once its start's read is made; both end on newLast. A fact handed as a function is
// read only when the order gets to it, as the script read it; loops/commands/new-first.ts gathers them and
// carries out.
import {
  type Named,
  type Prefixes,
  baseRefusal,
  detachAsked,
  detachedWithout,
  drainRefusal,
  existsRefusal,
  kindNames,
  prdCapRefusal,
  redoRefusal,
  restartChoice,
  sliceNumberRefusal,
  sliceOnlyRefusal,
  sliceOptions,
  stacklessChoice,
  topicRefusal,
} from "./new-rules.ts";

/** What the first refusals read, each when it is reached. */
export type FirstFacts = {
  kind: string;
  topic: string;
  /** the words after the topic */
  rest: string[];
  /** --restart and --continue given before the kind */
  restart: boolean;
  continuing: boolean;
  /** --base as given, "" for none */
  base: string;
  /** --stack as "1", --no-stack as "0", "" for neither */
  stack: string;
  trunk: string;
  prefixes: Prefixes;
  prdCmd: string;
  /** the checkout's .loops */
  loops: string;
  /** RISA_CROSS_HOME, "" when unset or empty */
  crossHome: string;
  /** whether a folder is at PATH */
  exists: (path: string) => boolean;
  /** the PRD worktrees there are, the cap and what set it */
  prds: () => { count: number; max: number; from: string };
  /** whether this machine starts slices headless */
  enabled: () => boolean;
} & LastFacts;

/** A slice's own words, once read. */
export type SliceWords = { n: string; restart: boolean; continuing: boolean; redo: string };

/** What the script goes on with: a refusal's lines; words the shell says itself; a slice's next step; or the worktree to make. */
export type FirstFound =
  | { refuse: string[] }
  | { missing: "n" | "redo" }
  | ({ does: "restart" | "continue" | "slice" } & SliceWords)
  | ({ does: "make" } & Made);

const no = (...refuse: string[]) => ({ refuse });

/** A slice's first refusals, and what it does about a worktree that is there. */
function sliceFirst(f: FirstFacts): FirstFound {
  const [n, ...rest] = f.rest;
  if (!n) return { missing: "n" };
  const digits = sliceNumberRefusal(n);
  if (digits) return no(digits);
  const words = sliceOptions(rest, f);
  if ("refuse" in words) return no(words.refuse);
  if ("missing" in words) return words;
  const redo = redoRefusal(words);
  if (redo) return no(redo);
  const dir = `${f.loops}/${f.topic}-${n}`;
  const choice = restartChoice({ ...f, ...words, dir, exists: f.exists(dir) });
  if ("refuse" in choice) return no(choice.refuse);
  return { does: choice.does === "go" ? "slice" : choice.does, n, ...words };
}

/**
 * Every refusal new.sh held before a kind's own work, in its order: the topic's name, --restart and --continue
 * on another kind, then the kind's (the PRD cap; a slice's number and words, and its restart), and for all but
 * a slice the last ones (newLast). A slice goes on in newSlice, once its start's read is made.
 */
export function newFirst(f: FirstFacts): FirstFound {
  const refusal = topicRefusal(f.topic) || sliceOnlyRefusal(f);
  if (refusal) return no(refusal);
  if (f.kind === "slice") return sliceFirst(f);
  const named = kindNames({ ...f, n: "" });
  if ("refuse" in named) return no(named.refuse);
  if (f.kind === "prd") {
    const cap = prdCapRefusal({
      ...f.prds(),
      exists: f.exists(`${f.loops}/${named.name}`),
      prdCmd: f.prdCmd,
    });
    if (cap) return no(cap);
  }
  return newLast(f, named, { n: "", redo: "", cliFailed: "", drain: "" });
}

/** What the last refusals read, each when it is reached. */
export type LastFacts = {
  kind: string;
  topic: string;
  loops: string;
  /** the config has a stackUp hook */
  hasStackUp: boolean;
  /** the plans live in a store (inbox.planning) */
  planning: boolean;
  exists: (path: string) => boolean;
  /** whether git knows REF */
  refThere: (ref: string) => boolean;
  /** whether BRANCH is there */
  branchThere: (branch: string) => boolean;
  /** whether origin's trunk or BASE holds the topic's plan or PRD */
  inRepo: (base: string) => boolean;
  say: (line: string) => void;
};

/** The worktree to make: its names, and whether it is a planner's checkout detached at its base ("ask": its plans' home decides). */
export type Made = Named & { detached: "yes" | "no" | "ask" };

/**
 * The refusals every kind ends on, in order: a stack asked of a repo with no stack hooks (said, and it gets
 * none), a folder that is there already, a base git doesn't know, and for a slice its unknown CLI or the drain.
 * Then whether a planner's checkout is detached.
 * @param slice a slice's number, its rerun reason and what its probe said of its CLI and the drain, each "" for none
 */
export function newLast(
  f: LastFacts,
  named: Named,
  slice: { n: string; redo: string; cliFailed: string; drain: string },
): { refuse: string[] } | ({ does: "make" } & Made) {
  let { stack } = named;
  const stackless = stacklessChoice({ ...f, ...named });
  if (stackless) {
    f.say(stackless);
    stack = "0";
  }
  const dir = `${f.loops}/${named.name}`;
  const refusal =
    existsRefusal({ dir, exists: f.exists(dir), redo: slice.redo }) ||
    baseRefusal(named.base, f.refThere(named.base));
  if (refusal) return no(refusal);
  if (f.kind === "slice") {
    const drained = drainRefusal({ ...slice, topic: f.topic });
    if (drained.length) return no(...drained);
  }
  const loose = detachAsked({ ...f, branchExists: () => f.branchThere(named.branch) })
    ? detachedWithout(f.inRepo(named.base))
    : "no";
  return { does: "make", ...named, stack, detached: loose };
}
