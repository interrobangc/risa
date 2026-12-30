// Whether a branch's tip can land on the trunk as the landing sees it, reading only: as it is, unsynced
// (dev-brought.ts: the trunk's news shares nothing with it), only once the trunk is synced into it, or not
// at all. Every fact is a function, read where it is first needed. The program is tip-acts.ts; the sync,
// the gate and the queue are tip-sync.ts, tip-gate.ts and tip-queue.ts.
import type { Row } from "./pr-ready.ts";
import { isTopicWave } from "./code-gate.ts";
import { type Brake, NO_BRAKE } from "./dev-brake.ts";
import type { Answered, Unanswered } from "./dev-brought.ts";
import type { PhaseResult } from "./phase-result.ts";
import type { TrialMerge } from "./trial-merge.ts";

/** What the landing is of, and what it was asked to do. */
export type Tip = {
  branch: string;
  /** the branch as the landing's command named it */
  what: string;
  topic: string;
  kind: "prd" | "hotfix" | "plan";
  path: "pr" | "local";
  trunk: string;
  /** the trunk as the landing measures against it: its local ref, or origin's */
  base: string;
  main: string;
  worktree: string;
  /** the builder's worktree, where that one is a landing's own, gone with it: where a refusal sends its reader */
  home?: string;
  /** what the project calls the tool's own command */
  risa: string;
  row: Row;
  force: boolean;
  byUser: boolean;
  /** the items a brake's fix names; "" for none */
  fixes: string;
  /** RISA_UNSYNCED=off */
  onlySynced: boolean;
};

/** How an unsynced tip is checked: by the merged result's typecheck, or, Markdown only, not at all. */
export type Unsynced = "" | "docs" | "typecheck";

/** What one stage of a landing's loop leaves for the next (tip-acts.ts); land.sh only hands it back. */
export type TipState = {
  /** `<trunk> <tip>` judged with no drift: the same two commits get the same answer (RISA-3465) */
  clean: string;
  /** the trunk's tip whose brake was read before a sync, the last brake read, and whether an unread one was said */
  brakeSeen: string;
  brake: Brake;
  brakeSaid: boolean;
  /** the tips the context check and the tooling tests are done with, and the one synced for the latter */
  context: string;
  tooling: string;
  toolingSynced: string;
  unsynced: Unsynced;
  /** the last CI gate's kind of verdict */
  gate: string;
  /** the landing's syncs, and how often it lost the queue's head at its merge */
  syncs: number;
  losses: number;
};

export const FRESH: TipState = {
  ...{ clean: "", brakeSeen: "", brake: NO_BRAKE, brakeSaid: false, context: "", tooling: "" },
  ...{ toolingSynced: "", unsynced: "", gate: "", syncs: 0, losses: 0 },
};

/** TEXT as a state: one that doesn't parse, or lacks a field, is no state, since the bounds are counted in it. */
export function stateOf(text: string): TipState {
  const read = JSON.parse(text) as Record<string, unknown> | null;
  const like = (value: unknown, model: object): boolean =>
    typeof value === "object" &&
    value !== null &&
    Object.entries(model).every(([key, own]) => {
      const got = (value as Record<string, unknown>)[key];
      return typeof own === "object" ? like(got, own as object) : typeof got === typeof own;
    });
  if (!like(read, FRESH)) throw new Error(`the landing's state isn't whole: ${text}`);
  return read as unknown as TipState;
}

export type DriftFacts = {
  state: TipState;
  /** the branch's worktree is there */
  hasWorktree(): boolean;
  docsOnly(): boolean;
  /** the branch's diff is owed no review (review-need.ts) */
  noneOwed(): boolean;
  /** what the branch has past its last landing (landed.ts tail) */
  tail(): string;
  /** in the queue, the branch's place kept for its next landing: the refusal's words for it, or "" */
  keepPlace(): string;
};

/** How a sync-and-retry hint ends: on the PR path the synced tip must reach the PR and its review first (RISA-1600, RISA-3211). */
export function landAgain(l: Tip, noneOwed: () => boolean): string {
  if (l.path !== "pr") return "then land again";
  if (l.row !== "unread" && isTopicWave(l.kind === "prd", l.row, noneOwed))
    return "then land again: it pushes the synced tip itself, and its code gate names any review the synced tip needs";
  return `then \`${l.risa} pr ${l.what}\` to push the synced tip, \`${l.risa} review ${l.what} --wait\` for the new head, and land again`;
}

/**
 * The refusal of a tip the trunk has moved past, WHY it couldn't land unsynced. With the worktree gone it
 * names what to run from the main checkout (RISA-1200): `rm` where only Markdown is left (RISA-1205).
 */
export function driftRefusal(
  l: Tip,
  f: Pick<DriftFacts, "hasWorktree" | "noneOwed" | "tail">,
  why: string,
  { cause = "drift", kept = "" }: { cause?: "drift" | "brake"; kept?: string } = {},
): PhaseResult {
  const moved = `${l.base} has moved since ${l.branch} last synced${why ? ` (${why})` : ""}`;
  const tested = `${landAgain(l, f.noneOwed)}: the CI gate tests the synced tip`;
  const from = `and its worktree is gone`;
  const line = f.hasWorktree()
    ? `${moved}: run \`${l.risa} sync --force\` in ${l.home ?? l.worktree}, ${tested}`
    : l.kind === "prd" && ["empty", "plan", "docs"].includes(f.tail())
      ? `${moved}, ${from}; all it has past its last landing is Markdown, which rm lands: from the main checkout, run \`cd ${l.main} && ${l.risa} rm ${l.topic}\``
      : `${moved}, ${from}: from the main checkout, run \`cd ${l.main} && ${l.risa} ${l.kind === "prd" ? "start" : l.kind} ${l.topic}\` to put it back, then \`${l.risa} sync --force\` in it, ${tested}`;
  return { outcome: "refuse", cause, why: kept ? `${line}; ${kept}` : line, exit: 1 };
}

/** What the trunk brought, as a landing reads it: it may go ahead unsynced, or only a sync lands it. */
export type Brought =
  | {
      goes: true;
      dev: string;
      base: string;
      lint: boolean;
      markdown: string[];
      /** what asks for a sync and a second test run, where the project skips them (`landing.skipRetest`) */
      over?: string;
    }
  | { goes: false; why: string };
/** SKIPRETEST: the project lands on the merge's type check alone, whatever the trunk brought (RISA-5785). */
export function broughtSays(v: Answered | Unanswered | null, skipRetest = false): Brought {
  if (!v) return { goes: false, why: "git could not say what dev brought" };
  if (!v.answered || (v.refusal && !skipRetest))
    return { goes: false, why: v.refusal ?? "git could not say what dev brought" };
  if (!v.drift) return { goes: false, why: "dev brought nothing to land over" };
  return {
    goes: true,
    dev: v.dev,
    base: v.base,
    lint: v.lint,
    markdown: v.sharedMarkdown,
    ...(v.refusal ? { over: v.refusal } : {}),
  };
}

export type JudgeFacts = DriftFacts & {
  /** `<trunk> <tip>`; "" when git can't say */
  refs(): string;
  trunkTip(): string;
  /** whether the trunk changed a file, but the backlog's and CI's lists, since the branch last merged it */
  drifted(): boolean;
  /** CI's lists only a sync brings in (trunk-drift.ts takenListsMoved) */
  listsMoved(): string[];
  brought(): Brought;
  merge(): TrialMerge;
  brake(sha: string, only: "all" | "notices"): Brake;
  /** the worktree is at the branch's tip; and has no uncommitted change */
  atTip(): boolean;
  isClean(): boolean;
};

const sync = (reason: string): PhaseResult => ({ outcome: "sync", reason });
const go = (values: Record<string, string> = {}): PhaseResult => ({ outcome: "go", values });
const isFixed = (l: Tip, b: Brake) => `${b.why}, and its fix is on ${l.trunk}`;

/**
 * The refusal on a live brake of the trunk's whose fix isn't on it, on every path a drift takes: the
 * unsynced go, a sync and a conflict alike (RISA-2777); a fixed one passes, for the sync it makes
 * (RISA-2757). Read once for each tip of the trunk. The user's --force and --fixes skip it.
 */
export function brakeRefusal(l: Tip, f: JudgeFacts): PhaseResult | null {
  if (l.force || l.fixes) return null;
  const sha = f.trunkTip();
  if (sha !== f.state.brakeSeen) {
    f.state.brake = f.brake(sha, "all");
    f.state.brakeSeen = sha;
  }
  const { why, fixed } = f.state.brake;
  return why && !fixed ? driftRefusal(l, f, why, { cause: "brake" }) : null;
}

const moved = (l: Tip, lists: string[]) =>
  `${l.base} changed CI lists ${l.branch} took from it (${lists.join(" ")})`;

/** Why land syncs over files whose conflict a sync settles. */
export function takenWhy(l: Tip, taken: string[]): string {
  const lists = taken.filter((file) => file !== "CHANGELOG.md");
  return [
    ...(lists.length ? [moved(l, lists)] : []),
    ...(taken.includes("CHANGELOG.md")
      ? [`the merge with ${l.base} conflicts only in CHANGELOG.md's Unreleased lines, which the sync settles`]
      : []),
  ].join("; ");
}

/** The drift, judged with no CI asked: go, `sync`, or a refusal. The state then says how an unsynced tip is checked. */
export function judgeDrift(l: Tip, f: JudgeFacts, refs = f.refs()): PhaseResult {
  if (refs && refs === f.state.clean) return go();
  if (f.drifted()) return judgeUnsynced(l, f);
  const lists = f.listsMoved();
  if (lists.length) return sync(moved(l, lists));
  f.state.clean = refs;
  return go();
}

function judgeUnsynced(l: Tip, f: JudgeFacts): PhaseResult {
  const refuse = (why: string, more?: { cause?: "drift" | "brake"; kept?: string }) =>
    driftRefusal(l, f, why, more);
  if (l.onlySynced) return refuse("RISA_UNSYNCED=off");
  if (l.force && !l.byUser)
    return refuse(
      "a skeptic's go doesn't cover an unsynced tip: sync, or --force --by-user on the user's word",
    );
  if (l.fixes) return sync("a landing with --fixes lands only synced");
  const brought = f.brought();
  if (brought.goes === false) return sync(brought.why);
  // Refused now, not after the CI wait. It refuses either way, so no brake is read from GitHub; a live
  // notice, unfixed, names the refusal: the `sync --force` a conflict asks for would hit it (RISA-2804).
  const merge = f.merge();
  if (merge.conflicts) {
    const kept = f.keepPlace();
    if (!l.force) {
      f.state.brake = f.brake(f.trunkTip(), "notices");
      const { why, fixed } = f.state.brake;
      if (why && !fixed) return refuse(why, { cause: "brake", kept });
    }
    return refuse(`the merge with ${l.base} conflicts`, { kept });
  }
  const braked = brakeRefusal(l, f);
  if (braked) return braked;
  if (merge.taken.length) return sync(takenWhy(l, merge.taken));
  if (!l.force && f.state.brake.why && f.state.brake.fixed) return sync(isFixed(l, f.state.brake));
  // Over what would ask for a sync, the type check stands in for the tests: a prompt is Markdown and code.
  if (f.docsOnly() && !brought.over) f.state.unsynced = "docs";
  else {
    if (!f.hasWorktree()) return refuse("no worktree to typecheck the merge in");
    if (!f.atTip()) return refuse(`${l.worktree} isn't at ${l.branch}'s tip`);
    if (!f.isClean()) return refuse(`uncommitted changes in ${l.worktree}`);
    f.state.unsynced = "typecheck";
  }
  return go();
}

/** A trunk that moved while CI ran, in a way only a sync fixes, or whose merge conflicts; null when neither. */
export function movedUnderGate(l: Tip, f: JudgeFacts): { reason: string; conflicts: boolean } | null {
  const only = (reason: string, conflicts = false) => ({ reason: `${reason}, while CI ran`, conflicts });
  if (!f.drifted()) {
    const lists = f.listsMoved();
    return lists.length ? only(moved(l, lists)) : null;
  }
  if (l.onlySynced || l.fixes) return { reason: `${l.trunk} moved while CI ran`, conflicts: false };
  const brought = f.brought();
  if (brought.goes === false) return only(brought.why);
  const merge = f.merge();
  if (merge.conflicts) return only(`the merge with ${l.base} conflicts`, true);
  return merge.taken.length ? only(takenWhy(l, merge.taken)) : null;
}

export type EntryFacts = JudgeFacts & {
  /** the trunk's refs the queue's head will see that the branch lacks: the local one, and origin's */
  ahead(): string[];
  mergeOf(ref: string): TrialMerge;
  conflicted(ref: string): string[];
  /** the code review round a tip past this one needs next; "" for none, or when it can't say */
  round(): string;
  /** whether the code review of a clean merge with REF passes: "" when it does or can't be asked, else the no-go's line */
  carries(ref: string): string;
};

/**
 * Before the wait in the landing queue: a merge that conflicts, or that the code review won't carry to,
 * refuses at once, not after the wait and the head's sync (RISA-2723, RISA-2780).
 */
export function judgeEntry(l: Tip, f: EntryFacts): PhaseResult {
  const reviewed = () => !l.byUser && l.row !== "unread" && isTopicWave(l.kind === "prd", l.row, f.noneOwed);
  const ahead = f.ahead();
  for (const ref of ahead) {
    if (!f.mergeOf(ref).conflicts) continue;
    const braked = brakeRefusal(l, f);
    if (braked) return braked;
    const files = f.conflicted(ref).join(", ");
    const round = reviewed() ? f.round() : "";
    const review =
      round &&
      `; a merge that resolves a conflict carries no code review, so the synced tip needs ${l.topic}'s round ${round} (\`${l.risa} prompt skeptic code --topic ${l.topic} --tip <the synced tip> --round ${round} --evidence <diff file>\`, then record the verdict) before it lands`;
    return driftRefusal(l, f, `the merge with ${ref} conflicts${files && ` in ${files}`}${review}`);
  }
  if (!reviewed()) return go();
  for (const ref of ahead) {
    const line = f.carries(ref);
    if (line)
      return {
        outcome: "refuse",
        cause: "code-review",
        why: `${l.branch} merges ${ref} cleanly, but its code review won't carry to the synced tip: ${line} once synced (\`${l.risa} sync --force\` in ${l.home ?? l.worktree}), then land`,
        exit: 1,
      };
  }
  return go();
}
