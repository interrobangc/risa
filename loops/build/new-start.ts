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
  planFields,
  planFileRefusal,
  planSource,
  prdCapRefusal,
  probeAnswer,
  probeRefusal,
  redoRefusal,
  replanAsked,
  replanRefusal,
  rerunRefusal,
  restartChoice,
  sectionRefusal,
  sideAsked,
  sideRefusal,
  sliceNumberRefusal,
  sliceOnlyRefusal,
  sliceOptions,
  sliceStack,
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

/** A slice's folder, branch and base, which kindNames alone spells (a slice is never refused there). */
const sliceNamed = (
  f: { topic: string; base: string; trunk: string; prefixes: Prefixes },
  n: string,
  stack = "",
): Named => kindNames({ ...f, kind: "slice", n, stack }) as Named;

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
  const dir = `${f.loops}/${sliceNamed(f, n).name}`;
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

/** What a slice's start reads and does past its first refusals, each when it is reached. */
export type SliceFacts = LastFacts &
  SliceWords & {
    /** --base as given, "" for none */
    base: string;
    /** --stack as "1", --no-stack as "0", "" for neither */
    stack: string;
    /** --plan-file as given, "" for none */
    planFile: string;
    trunk: string;
    prefixes: Prefixes;
    /** the plan's file in a checkout, as planning names it */
    planName: string;
    /** this project's name */
    project: string;
    /** the config's tool.self, "" when it has none */
    self: string;
    /** the start's read left the registry's rows */
    rows: () => boolean;
    /** the registry's word on a replan: how its check ended and what it said */
    replan: () => { code: number; said: string };
    /** the forward of a behind base (forwardBase), its line said */
    forward: () => void;
    /** whether the --plan-file can be read */
    readable: () => boolean;
    fileText: () => string;
    /** the committed plan at REF, "" when git has none */
    repoText: (ref: string) => string;
    /** the store's copy the start's read brought, "" for none */
    storeText: () => string;
    /** the start's probe: how it ended and its answer; TEXT, the plan its fields are read from, null for none */
    probe: (text: string | null) => { code: number; out: string };
  };

/** What a slice's start goes on with: a refusal, its side to start, or the worktree to make. */
export type SliceFound =
  | { refuse: string[] }
  | { does: "side"; repo: string; text: string }
  | ({ does: "make"; model: string; fromStore: boolean; headless: string; headlessWarn: string } & Made);

/** A slice's plan: where it was read and its text, or why it can't be. */
function planOf(f: SliceFacts): { refuse: string[] } | ReturnType<typeof planSource> {
  if (f.planFile) {
    const unread = planFileRefusal(f.planFile, f.readable());
    return unread ? no(unread) : { ref: f.planFile, text: f.fileText(), fromStore: false };
  }
  const planAt = sliceNamed(f, f.n).base;
  const repoText = f.repoText(`${planAt}:${f.planName}`);
  return planSource({ planAt, planName: f.planName, repoText, storeText: f.storeText() });
}

/**
 * A slice's start past its first refusals, in new.sh's order: a topic flagged replan, a behind base's forward,
 * the plan and its section, the start's probe and the plan's fields, a side, the rerun's model, its stack, then
 * the last refusals (newLast).
 */
export function newSlice(f: SliceFacts): SliceFound {
  const { topic, n } = f;
  const { branch } = sliceNamed(f, n);
  const branchExists = () => f.branchThere(branch);
  if (replanAsked({ redo: f.redo, branchExists, rows: f.rows })) {
    const flagged = replanRefusal({ topic, ...f.replan() });
    if (flagged) return no(flagged);
  }
  if (!f.planFile && !branchExists()) f.forward();
  const plan = planOf(f);
  if ("refuse" in plan) return plan;
  const fields: ReturnType<typeof planFields> = { stack: null, model: null, repo: null };
  if (plan.text) {
    const section = sectionRefusal({ topic, n, ...plan, branchExists });
    if (section) return no(section);
  }
  const probed = f.probe(plan.text ? plan.text : null);
  if (probed.code !== 0) return no(probeRefusal({ topic, n, code: probed.code }));
  const probe = probeAnswer(probed.out);
  if (plan.text) {
    if (probe.fieldErrors.length) return no(...probe.fieldErrors);
    Object.assign(fields, planFields(probe.fields));
    if (sideAsked(fields.repo, f.project)) {
      const refusal = sideRefusal({ topic, n, repo: fields.repo ?? "", self: f.self });
      return refusal ? no(refusal) : { does: "side", repo: fields.repo ?? "", text: plan.text };
    }
  }
  const rerun = rerunRefusal({ topic, n, rerunFailed: probe.rerunFailed });
  if (rerun) return no(rerun);
  const { line, stack } = sliceStack({ n, planned: fields.stack, stack: f.stack });
  f.say(line);
  const named = sliceNamed(f, n, stack);
  const last = newLast(f, named, { n, redo: f.redo, cliFailed: probe.cliFailed, drain: probe.drain });
  if ("refuse" in last) return last;
  return {
    ...last,
    model: probe.rerun || (fields.model ?? probe.usual),
    fromStore: plan.fromStore,
    headless: probe.headless,
    headlessWarn: probe.headlessWarn,
  };
}
