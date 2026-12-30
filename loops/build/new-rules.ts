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
 * The PRD cap as a number: decimal digits, and anything else (a word, nothing) as 0, which the shell's arithmetic
 * read a word as. A leading zero is decimal here ("010" is 10, "08" is 8): bash read "010" as octal 8 and failed on
 * "08", capping nothing; no machine sets one.
 */
export const prdCap = (text: string): number => (/^[0-9]+$/.test(text) ? Number(text) : 0);

/** The PRD worktrees of COUNT that hold a lane: less those of the topics PARKED, nobody in their worktree (RISA-5240, RISA-6014). */
export const prdsHeld = (count: number, parked: unknown[]): number => Math.max(0, count - parked.length);

/**
 * One PRD worktree more than the cap allows, or "". A worktree that is there already is no new one.
 * @param f.count the PRD worktrees that hold a lane (prdsHeld)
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

/** What the forward of a slice's behind base reads and does, each when it is reached. */
export type ForwardFacts = {
  kind: string;
  /** --base as given, "" for none */
  baseOpt: string;
  /** the topic's own branch, which a slice is cut from */
  base: string;
  trunk: string;
  prdCmd: string;
  /** whether the trunk names a commit */
  trunkThere: () => boolean;
  /** the trunk's commits the base lacks; 0 when git can't say */
  behind: () => number;
  /** the base's commits the trunk lacks; 1 when git can't say */
  ahead: () => number;
  /** the worktree that has the base checked out, "" for none */
  baseWorktree: () => string;
  /** the base's ref moved to the trunk; false when git wouldn't */
  moveRef: () => boolean;
  /** whether WORKTREE has no change to a tracked file (one git can't read counts as clean) */
  clean: (worktree: string) => boolean;
  /** the trunk merged fast-forward in WORKTREE; false when it didn't */
  mergeFf: (worktree: string) => boolean;
};

/**
 * A new slice's base behind the trunk: with nothing of its own it is fast-forwarded first (in the clean
 * worktree that has it, else its ref moves), and either way one line says so, or "" when nothing is behind
 * (or no trunk, another kind, a --base).
 */
export function forwardBase(f: ForwardFacts): Line {
  if (f.kind !== "slice" || f.baseOpt || !f.trunkThere()) return "";
  const behind = f.behind();
  if (!(behind > 0)) return "";
  let forwarded = false;
  if (f.ahead() === 0) {
    const worktree = f.baseWorktree();
    if (!worktree) forwarded = f.moveRef();
    else forwarded = f.clean(worktree) && f.mergeFf(worktree);
  }
  const commits = `${behind} commit${behind === 1 ? "" : "s"}`;
  return forwarded
    ? `${f.base} was ${commits} behind ${f.trunk} with nothing of its own: fast-forwarded to ${f.trunk}`
    : `${f.base} is ${commits} behind ${f.trunk}: a slice whose target is only on ${f.trunk} needs ${f.prdCmd} sync in the PRD worktree (or ${f.prdCmd} sync --force mid-wave) before a slice is cut; cutting this one from ${f.base} as it stands`;
}

/** A --plan-file that can't be read, or "". */
export const planFileRefusal = (planFile: string, readable: boolean): Line =>
  readable ? "" : `--plan-file ${planFile}: no such file`;

/**
 * Where a slice's plan is read from, and its text: the committed plan at the slice's base, or the store's
 * copy when the start's read brought one that differs (a store topic's; it then wins and names the store).
 * @param f.planAt the branch the committed plan is read at
 * @param f.planName the plan's file in a checkout, as planning names it
 * @param f.repoText the committed plan, "" when git has none
 * @param f.storeText the store's copy, "" when the read brought none
 */
export function planSource(f: { planAt: string; planName: string; repoText: string; storeText: string }): {
  ref: string;
  text: string;
  fromStore: boolean;
} {
  if (f.storeText && f.storeText !== f.repoText) {
    const file = f.planName.slice(f.planName.lastIndexOf("/") + 1);
    return { ref: `inbox store: ${file}`, text: f.storeText, fromStore: true };
  }
  return { ref: `${f.planAt}:${f.planName}`, text: f.repoText, fromStore: false };
}

/** N as the shell's arithmetic wrote it: its leading zeros gone. */
const plain = (n: string) => n.replace(/^0+(?=[0-9])/, "");

/**
 * A new slice branch whose plan has no section for it, or "": cut without one, the branch has no Check field.
 * A branch that is there is resumed, never refused.
 * @param f.ref where the plan was read, as planSource names it
 */
export function sectionRefusal(f: {
  topic: string;
  n: string;
  text: string;
  ref: string;
  fromStore: boolean;
  branchExists: () => boolean;
}): Line {
  if (f.branchExists()) return "";
  const heading = new RegExp(
    `^#{2,4}[ \\t\\r\\f\\v]+slice[ \\t\\r\\f\\v]+0*${plain(f.n)}([^\\p{L}\\p{N}_]|$)`,
    "imu",
  );
  if (heading.test(f.text)) return "";
  return f.fromStore
    ? `refused: slice ${f.topic}-${f.n}: no "Slice ${f.n}" section in the saved plan (${f.ref}); save the plan first (backlog plans save ${f.topic})`
    : `refused: slice ${f.topic}-${f.n}: no "Slice ${f.n}" section in the committed plan (${f.ref}); commit the plan first`;
}

/** A start's probe that didn't end well, which refuses. */
export const probeRefusal = (f: { topic: string; n: string; code: number }): Line =>
  `refused: slice ${f.topic}-${f.n}: couldn't read its start (commands/slice-probe-front.ts exited ${f.code})`;

/** What the start's probe (commands/slice-probe-front.ts) answered, a word a line. */
export type Probe = {
  /** the usual model of a slice, "" when the probe named none */
  usual: string;
  /** the plan's fields for the slice, a line each */
  fields: string[];
  /** what is wrong with a field, a line each */
  fieldErrors: string[];
  /** the model of the slice's rerun, "" for none */
  rerun: string;
  /** why the rerun's model couldn't be read, "" when it could */
  rerunFailed: string;
  cli: string;
  /** why the slice's CLI is unknown, "" when it is known */
  cliFailed: string;
  /** why a drain refuses the slice, "" when none does */
  drain: string;
  /** whether this machine starts slices headless */
  headless: string;
  /** what reading that warned, "" for nothing */
  headlessWarn: string;
};

const past = (line: string, word: string) => line.slice(word.length);

/** The probe's answer read, the last of a word winning and any other line passed over. */
export function probeAnswer(out: string): Probe {
  const p: Probe = {
    usual: "",
    fields: [],
    fieldErrors: [],
    rerun: "",
    rerunFailed: "",
    cli: "",
    cliFailed: "",
    drain: "",
    headless: "no",
    headlessWarn: "",
  };
  for (const line of out.split("\n")) {
    if (line.startsWith("usual ")) p.usual = past(line, "usual ");
    else if (line.startsWith("fields-error ")) p.fieldErrors.push(past(line, "fields-error "));
    else if (line.startsWith("field ")) p.fields.push(past(line, "field "));
    else if (line.startsWith("rerun-failed ")) p.rerunFailed = past(line, "rerun-failed ");
    else if (line === "rerun" || line.startsWith("rerun ")) p.rerun = past(line, "rerun").replace(/^ /, "");
    else if (line.startsWith("cli-failed ")) p.cliFailed = past(line, "cli-failed ");
    else if (line.startsWith("cli ")) p.cli = past(line, "cli ");
    else if (line.startsWith("drain ")) p.drain = past(line, "drain ");
    else if (line.startsWith("enabled-warn ")) p.headlessWarn = past(line, "enabled-warn ");
    else if (line.startsWith("enabled ")) p.headless = past(line, "enabled ");
  }
  return p;
}

/** A slice's Stack, Model and Repo fields, each null when the plan's fields have no such line. */
export function planFields(fields: string[]): {
  stack: string | null;
  model: string | null;
  repo: string | null;
} {
  const found: ReturnType<typeof planFields> = { stack: null, model: null, repo: null };
  for (const line of fields) {
    if (line.startsWith("Stack: ")) found.stack = past(line, "Stack: ");
    else if (line.startsWith("Model: ")) found.model = past(line, "Model: ");
    else if (line.startsWith("Repo: ")) found.repo = past(line, "Repo: ");
  }
  return found;
}

/** Whether the plan's Repo names another project: the slice is then made there, a side. */
export const sideAsked = (repo: string | null, project: string): boolean => !!repo && repo !== project;

/** A side asked of a project that isn't Risa's own, or "". @param f.self the config's tool.self, "" when it has none */
export const sideRefusal = (f: { topic: string; n: string; repo: string; self: string }): Line =>
  f.self === "true"
    ? ""
    : `refused: slice ${f.topic}-${f.n}: Repo: ${f.repo} is another project; only Risa's own topics (tool.self) change a subproject: what this topic needs from Risa is a Risa backlog item first`;

/**
 * What the side's own start is handed of this one's words: its slot and stack choice, and a rerun's reason.
 * @param f.stack --stack as "1", --no-stack as "0", "" for neither
 */
export function sideStart(f: { slot: string; stack: string; redo: string }): {
  opts: string[];
  redo: string[];
} {
  const opts = f.slot ? ["--slot", f.slot] : [];
  if (f.stack) opts.push(f.stack === "0" ? "--no-stack" : "--stack");
  return { opts, redo: f.redo ? ["--redo", f.redo] : [] };
}

/** Why a slice whose rerun model couldn't be read stops, or "". */
export const rerunRefusal = (f: { topic: string; n: string; rerunFailed: string }): Line =>
  f.rerunFailed
    ? `couldn't read slice ${f.topic}-${f.n}'s rerun model (build/redo-log.ts model): ${f.rerunFailed}`
    : "";

/**
 * A slice's stack and what is said of it: the plan's Stack field decides, unless --stack or --no-stack did.
 * @param f.planned the plan's Stack field, null when it gives none (or there is no plan)
 * @param f.stack --stack as "1", --no-stack as "0", "" for neither
 */
export function sliceStack(f: { n: string; planned: string | null; stack: string }): {
  line: string;
  stack: string;
} {
  const planned = f.planned ?? "no";
  return {
    line: `plan: slice ${f.n} says Stack: ${planned}${f.stack ? " (overridden by --stack/--no-stack)" : ""}`,
    stack: f.stack || (planned === "yes" ? "1" : "0"),
  };
}

/** A worktree's name, its branch, what it is cut from and whether it gets a stack ("1" or "0"). */
export type Named = { name: string; branch: string; base: string; stack: string };

/**
 * What a kind's worktree is called and cut from, or why it is refused.
 * @param f.n a slice's number
 * @param f.base --base as given, "" for none
 * @param f.stack "1", "0", or "" for the kind's own (a slice's is its plan's: sliceStack)
 */
export function kindNames(f: {
  kind: string;
  topic: string;
  n: string;
  base: string;
  stack: string;
  trunk: string;
  prefixes: Prefixes;
}): { refuse: string } | Named {
  const { kind, topic, trunk, prefixes: p } = f;
  const base = f.base || trunk;
  if (kind === "prd") return { name: topic, branch: `${p.prd}${topic}`, base, stack: f.stack || "1" };
  if (kind === "slice")
    return {
      name: `${topic}-${f.n}`,
      branch: `${p.slice}${topic}/${f.n}`,
      base: f.base || `${p.prd}${topic}`,
      stack: f.stack || "0",
    };
  const stack = f.stack || "0";
  if (kind === "plan") return { name: `plan-${topic}`, branch: `${p.plan}${topic}`, base, stack };
  if (kind === "hotfix") return { name: `hotfix-${topic}`, branch: `${p.hotfix}${topic}`, base, stack };
  // A prototype worked by hand in an outside tool: its branch prefix is fixed, not a config key.
  if (kind === "review")
    return stack !== "0"
      ? { refuse: "refused: a review worktree is stackless: no --stack" }
      : { name: `review-${topic}`, branch: `review/${topic}`, base, stack };
  return { refuse: "kind must be prd, slice, plan, hotfix or review" };
}

/** What is said when a stack was asked of a repo with no stack hooks: it gets none. "" when nothing changes. */
export const stacklessChoice = (f: { stack: string; hasStackUp: boolean; name: string }): Line =>
  f.stack !== "0" && !f.hasStackUp ? `no stack hooks in the config: ${f.name} gets no stack` : "";

/** A worktree folder that is there already (a rerun goes on in its own), or "". */
export const existsRefusal = (f: { dir: string; exists: boolean; redo: string }): Line =>
  f.exists && !f.redo ? `${f.dir} already exists` : "";

/** A base git doesn't know, or "". */
export const baseRefusal = (base: string, there: boolean): Line => (there ? "" : `no branch ${base}`);

/** Why the drain or an unknown CLI refuses a slice: its lines, none for no refusal. */
export function drainRefusal(f: { topic: string; n: string; cliFailed: string; drain: string }): string[] {
  if (f.cliFailed) return [f.cliFailed, `refused: slice ${f.topic}-${f.n}: its CLI is unknown`];
  return f.drain ? [`refused: slice ${f.topic}-${f.n}: ${f.drain}`] : [];
}

/**
 * Whether a planner's worktree is asked to be a checkout detached at its base: a store's plans (inbox.planning)
 * and no plan/ branch to resume.
 */
export const detachAsked = (f: { kind: string; planning: boolean; branchExists: () => boolean }): boolean =>
  f.kind === "plan" && f.planning && !f.branchExists();

/**
 * Whether it is: "yes" for a topic neither origin's trunk nor the base holds a PRD or plan of; else "ask",
 * the plans' home deciding (homeDetaches).
 * @param inRepo origin's trunk or the base holds the topic's plan or PRD
 */
export const detachedWithout = (inRepo: boolean): "yes" | "ask" => (inRepo ? "ask" : "yes");

/** Whether a topic the repo holds is detached all the same: its plans' home is the store. @param home "" when it can't be read */
export const homeDetaches = (home: string): boolean => home === "store";

/**
 * What an existing hotfix branch on an old base does: with nothing of its own it moves to the base; with
 * commits of its own it stays, and a line says how far behind it is.
 * @param f.ahead its commits the base lacks
 * @param f.behind the base's commits it lacks
 */
export function hotfixBranchMove(f: { branch: string; base: string; ahead: number; behind: number }): {
  move: boolean;
  line: string;
} {
  const { branch, base, ahead, behind } = f;
  if (behind > 0 && ahead === 0)
    return {
      move: true,
      line: `${branch} was ${behind} commit(s) behind ${base} with nothing of its own: moved to ${base}`,
    };
  if (behind > 0)
    return {
      move: false,
      line: `${branch} has ${ahead} commit(s) of its own and is ${behind} commit(s) behind ${base}: kept as is; its land will merge ${base}`,
    };
  return { move: false, line: "" };
}

/** A hotfix branch git wouldn't move. */
export const moveRefusal = (branch: string, base: string): Line => `could not move ${branch} to ${base}`;

/** A new branch while origin can't say whether it has one of that name. */
export const originRefusal = (branch: string, why: string): Line =>
  `refused: origin couldn't be asked for ${branch} (${why}), and it may hold work of that name: nothing was made; try again once origin answers`;

/** What is said of a branch that is there and is checked out as it stands. */
export const resumeLine = (branch: string, base: string): string =>
  `branch ${branch} exists: checking it out (base ${base} ignored)`;

/** What adding the worktree reads and does, each when it is reached. */
export type AddFacts = {
  kind: string;
  dir: string;
  branch: string;
  base: string;
  /** a store topic's planner: detached at the base, no branch */
  detached: boolean;
  /** --plan-file as given, "" for none: a side's slice, whose base is forwarded only here */
  planFile: string;
  branchExists: () => boolean;
  /** whether origin has the branch with work the base lacks, fetched now (false: no origin, none there, or all of it in the base), or why that can't be told */
  onOrigin: () => boolean | { unread: string };
  /** the branch's commits the base lacks */
  ahead: () => number;
  /** the base's commits the branch lacks */
  behind: () => number;
  /** the branch's ref moved to the base; false when git wouldn't */
  moveBranch: () => boolean;
  /** the forward of a behind base (forwardBase), its line said */
  forward: () => void;
  say: (line: string) => void;
};

/**
 * How the worktree is added: git's words after `worktree add`, or why not. A branch that is there is checked
 * out (a hotfix's with nothing of its own moved to the base first). One that isn't: a `prd/` or `slice/` branch
 * origin has (another machine's, or this one's before its folder was lost) is cut from origin's branch,
 * following it, so the work pushed there goes on (RISA-4171); else it is cut from the base. With origin out of
 * reach it isn't cut: its push would be refused once origin turns out to have the branch (RISA-5471).
 */
export function worktreeAdd(f: AddFacts): { refuse: string } | { add: string[] } {
  if (f.detached) return { add: ["--detach", f.dir, f.base] };
  if (!f.branchExists()) {
    const there = (f.kind === "prd" || f.kind === "slice") && f.onOrigin();
    if (typeof there === "object") return { refuse: originRefusal(f.branch, there.unread) };
    if (there) {
      f.say(`${f.branch} is on origin: the worktree starts from origin's branch, with the work pushed there`);
      return { add: ["--track", "-b", f.branch, f.dir, `origin/${f.branch}`] };
    }
    if (f.kind === "slice" && f.planFile) f.forward();
    // Never tracking its base: a branch cut from origin's trunk is no branch of the trunk's.
    return { add: ["--no-track", "-b", f.branch, f.dir, f.base] };
  }
  let moved = false;
  if (f.kind === "hotfix") {
    const { move, line } = hotfixBranchMove({ ...f, ahead: f.ahead(), behind: f.behind() });
    if (move && !f.moveBranch()) return { refuse: moveRefusal(f.branch, f.base) };
    if (line) f.say(line);
    moved = move;
  }
  if (!moved) f.say(resumeLine(f.branch, f.base));
  return { add: [f.dir, f.branch] };
}

/** A row's flags as `prd show --json` gives them: comma-separated, "-" for none. Throws on what isn't that. */
export const rowFlags = (json: string): string => (JSON.parse(json).flags as string[]).join(",") || "-";
