// What `rm` decides of a topic's row before its worktree goes: whether the topic is marked done, what is left
// of it, --replan's tail, a held topic's way out and the refusals for work left. On facts handed in: the rows,
// the plan's slices, the items and git's answers are loops/commands/rm-registry-step.ts's to read, in the order
// these ask (a fact handed as a function is read only when its rule gets to it).

/** A branch's commits past its last landing: `merged`, `unlanded`, `code`, `docs`, `plan` or `empty`, and how many. */
export type Tail = { kind: string; commits: number };

/** What the done check has found so far. */
export type DoneSoFar = {
  /** the lines said, each after `Not marking <topic> done: ` */
  says: string[];
  /** why the topic isn't done though its branch landed, "" when it may be */
  workLeft: string;
  /** why it isn't marked done for another reason (a code tail), "" for none */
  undone: string;
};

const none = (): DoneSoFar => ({ says: [], workLeft: "", undone: "" });

/** The line a reason is said in. */
export const undoneLine = (topic: string, why: string): string => `Not marking ${topic} done: ${why}`;

/**
 * The first step: a code tail is never marked done, a branch that never landed says nothing and is kept, and
 * anything else reads the plan's slices (`readsPlan`).
 */
export function doneStart(f: {
  inTrunk: boolean;
  /** null in the trunk, where it isn't read */
  tail: Tail | null;
  branch: string;
  trunk: string;
}): DoneSoFar & {
  readsPlan: boolean;
} {
  if (!f.inTrunk && !f.tail) throw new Error(`rm: ${f.branch}'s tail past ${f.trunk} wasn't read`);
  const kind = f.tail?.kind ?? "merged";
  if (kind === "code") {
    const undone = `${f.branch} has ${f.tail?.commits} commit(s) past its last landing in ${f.trunk} that aren't Markdown only`;
    return { says: [undone], workLeft: "", undone, readsPlan: false };
  }
  return { ...none(), readsPlan: kind !== "unlanded" };
}

/** A plan with no slice table, and no landing that brought code. */
export const noTable = (planName: string, branch: string): DoneSoFar => ({
  ...none(),
  says: [`${planName} has no _Status_ slice table to read, and no landing of ${branch} brought code`],
});

/** A registry that couldn't be read is work left, never a topic closed unread. @param why the failure's last line */
export const rowsUnread = (why: string): DoneSoFar => ({
  says: [why],
  workLeft: `the PRD registry couldn't be read (${why})`,
  undone: "",
});

/**
 * With the rows read (or not: FLAGS null, said already): a standing or done topic says so, slices left are work
 * left, and with none left the close-out follows (`closeOut`).
 */
export function afterRows(f: {
  /** the row's done flags, why it is skipped, or null with no rows read */
  flags: { flags: string[] } | { skip: string } | null;
  /** the slices still to run */
  left: string[];
  planName: () => string;
}): DoneSoFar & { closeOut: boolean } {
  if (!f.flags) return { ...none(), closeOut: false };
  if ("skip" in f.flags) return { ...none(), says: [f.flags.skip], closeOut: false };
  if (f.left.length) {
    const workLeft = `slices ${f.left.join(" ")} are still to run`;
    return { says: [`${workLeft} (${f.planName()})`], workLeft, undone: "", closeOut: false };
  }
  return { ...none(), closeOut: true };
}

/** What the close-out's sweep says: the items it landed, or nothing. */
export const sweptLine = (topic: string, swept: string[]): string =>
  swept.length
    ? `Close-out: no slice of ${topic} is left, so its in-progress items landed: ${swept.join(", ")}`
    : "";

/** A sweep that failed. @param why the failure's last line */
export const sweepFailedLine = (topic: string, why: string): string =>
  `The close-out sweep of ${topic} failed: ${why}`;

/**
 * After the sweep, by the topic's items: all landed marks it done; only blocked or triaged ones left parks it
 * (never after a failed sweep, whose in-progress items are still work); anything else, unread items too, is
 * work left.
 */
export function itemsVerdict(f: {
  /** the ids not landed, null when the items couldn't be read */
  open: string[] | null;
  sweptOk: boolean;
  /** how many of the open ones are work (not blocked, not triaged) */
  workOpen: () => number;
  /** the parked items in words, "" for none */
  parkedPhrase: () => string;
}): DoneSoFar & { done: boolean; parked: boolean } {
  const base = { ...none(), done: false, parked: false };
  if (!f.open)
    return {
      ...base,
      says: ["its items (unreadable) aren't landed yet"],
      workLeft: "its items couldn't be read",
    };
  if (!f.open.length) return { ...base, done: true };
  if (f.sweptOk && !f.workOpen())
    return { ...base, says: [f.parkedPhrase() || `${f.open.join(", ")} blocked`], parked: true };
  const workLeft = `${f.open.join(", ")} aren't landed yet`;
  return { ...base, says: [workLeft], workLeft };
}

/**
 * --replan: a topic not marked done lands its Markdown tail all the same. The refusal, the tail to land, or null
 * when there is none to land (not asked, done, or merged).
 */
export function replanTail(f: {
  replan: boolean;
  done: boolean;
  inTrunk: boolean;
  tail: Tail | null;
  branch: string;
  trunk: string;
  /** the branch the main checkout is on, null when git gave none */
  mainOn: () => string | null;
  /** whether the branch merges into the trunk with no conflict */
  mergesClean: () => boolean;
}): { refuse: string } | { kind: string; commits: number } | null {
  const { branch, trunk, tail } = f;
  if (!f.replan || f.done || f.inTrunk || !tail || tail.kind === "merged") return null;
  const n = tail.commits;
  const past = `${branch}'s ${n} commit(s) past its last landing`;
  if (tail.kind === "code")
    return {
      refuse: `rm --replan: ${branch} has ${n} commit(s) past its last landing in ${trunk} that aren't Markdown only: land them first; nothing was removed`,
    };
  if (tail.kind === "unlanded")
    return { refuse: `rm --replan: ${branch} hasn't landed in ${trunk}; nothing was removed` };
  if (f.mainOn() !== trunk)
    return {
      refuse: `rm --replan: the main checkout isn't on ${trunk} to land ${past}; nothing was removed`,
    };
  if (!f.mergesClean())
    return { refuse: `rm --replan: ${past} don't merge cleanly into ${trunk}; nothing was removed` };
  return { kind: tail.kind, commits: n };
}

/** Whether a held topic has no commit, edit or live session of its own: its worktree alone makes it read running. */
export const heldAlone = (f: {
  held: boolean;
  /** how many commits its branch is past the trunk, as git prints it; null when git gave none */
  ahead: () => string | null;
  /** its worktree's `git status --porcelain`, null when git gave none */
  changes: () => string | null;
  /** whether its orchestrator's or planner's session is live */
  live: () => boolean;
}): boolean => f.held && f.ahead() === "0" && f.changes() === "" && !f.live();

/** The facts of the registry step's end. */
export type EndFacts = {
  topic: string;
  name: string;
  dir: string;
  main: string;
  /** the topic is marked done */
  done: boolean;
  workLeft: string;
  undone: string;
  gone: boolean;
  force: boolean;
  replan: boolean;
  /** called by the topic's own session from inside the worktree */
  own: boolean;
  heldAlone: () => boolean;
  prdCmd: string;
  backlogCmd: string;
};

/**
 * The refusals once the done check and --replan's tail are settled, in order: no worktree and not done; work
 * left without --force (but a held topic with nothing of its own: `heldFree`); and from inside its own session,
 * any topic rm won't mark done.
 */
export function registryEnd(f: EndFacts): { refuse: string } | { heldFree: boolean } {
  const { topic, name, prdCmd } = f;
  if (f.gone && !f.done)
    return {
      refuse: `rm: ${name} has no worktree at ${f.dir} and isn't done (above), so nothing was changed: from the main checkout, run \`cd ${f.main} && ${prdCmd} start ${name}\` to put it back, finish and land what's left there, then \`${prdCmd} rm ${name}\``,
    };
  let { workLeft } = f;
  let heldFree = false;
  if (workLeft && !f.force && !f.replan && !f.gone && f.heldAlone()) {
    workLeft = "";
    heldFree = true;
  }
  if (workLeft && !f.force && !f.replan)
    return {
      refuse: f.own
        ? `rm: ${topic} isn't done (${workLeft}), and this is its own session inside ${name}, so nothing was removed: finish or move what is left (its follow-ups to another topic, or \`${f.backlogCmd} move\`), then \`${prdCmd} rm ${name}\``
        : `rm: ${topic} isn't done (${workLeft}), so nothing was removed: finish it, or remove it anyway with \`${prdCmd} rm ${name} --force\``,
    };
  const undone = workLeft || f.undone;
  if (f.own && undone && !f.replan)
    return {
      refuse: `rm: ${topic} isn't done (${undone}), and this is its own session inside ${name}: removing it would end the session with ${topic}'s row not done, for the dispatcher to start again; nothing was removed: finish or move what is left, then \`${prdCmd} rm ${name}\``,
    };
  return { heldFree };
}

/** The facts the script goes on with, in the order they have always been written. */
export function registryFacts(f: {
  topic: string;
  done: boolean;
  flags: string[];
  parked: boolean;
  replanTail: { kind: string; commits: number } | null;
  inTrunk: boolean;
  tail: Tail | null;
  heldFree: boolean;
}): Record<string, string> {
  const facts: Record<string, string> = {};
  if (f.done) facts.flags = f.flags.join(",");
  if (f.parked) facts.parked = f.topic;
  if (f.replanTail) {
    facts.replan_tail = f.replanTail.kind;
    facts.tail_n = String(f.replanTail.commits);
  }
  if (f.done) {
    facts.done = f.topic;
    if (!f.inTrunk && f.tail && f.tail.kind !== "merged") {
      facts.tail = f.tail.kind;
      facts.tail_n = String(f.tail.commits);
    }
  }
  if (f.heldFree) facts.held_free = f.topic;
  return facts;
}
