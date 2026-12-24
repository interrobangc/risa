// The order of a start (`new`), on facts handed in: every refusal loops/commands/new.sh held before it makes a
// worktree, in the order it has always checked them, each rule new-rules.ts'. newFirst runs for every kind; a
// slice goes on in newSlice once its start's read is made; both end on newLast. A fact handed as a function is
// read only when the order gets to it, as the script read it; loops/commands/new-first.ts gathers them and
// carries out.
import {
  type Named,
  baseRefusal,
  detachAsked,
  detachedWithout,
  drainRefusal,
  existsRefusal,
  stacklessChoice,
} from "./new-rules.ts";

const no = (...refuse: string[]) => ({ refuse });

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
