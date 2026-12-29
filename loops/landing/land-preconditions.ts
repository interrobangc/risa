// What a landing is refused for before any gate runs, in order: the first refusal decides, and what
// comes after it is never read. In two halves, since land.sh judges the drift between them:
//
//   first   a landing cut off midway, main's state, unsaved plans, nothing to land, the plan's finish,
//           the doc budget, and whose word a --force stands on
//   last    uncommitted work, the cross-repo gate, the landing check (who holds the topic) and the tier
//
// Each fact is a function, read where it is first needed. The program is land-preconditions-acts.ts.
import type { Cause, PhaseResult, Values } from "./phase-result.ts";
import { CARD_EXIT, IDLE_LINE } from "./plan-finish.ts";

/** Whether `plans status`' words STATUS are of a pulled plan with edits not saved. */
export const isUnsaved = (status: string): boolean => status.startsWith("unsaved:");

const refuse = (cause: Cause, why: string): PhaseResult => ({ outcome: "refuse", cause, why, exit: 1 });
const go = (values: Values = {}): PhaseResult => ({ outcome: "go", values });
/** A landing with nothing left to do: land.sh exits 0. */
const ended = (): PhaseResult => go({ ended: "1" });
const refused = (r: PhaseResult) => r.outcome === "refuse";

/** What the landing is of. */
export type Landing = {
  branch: string;
  topic: string;
  kind: "prd" | "hotfix" | "plan";
  trunk: string;
  /** the trunk as the landing measures against it */
  base: string;
  /** the branch's worktree, and whether it is there */
  worktree: string;
  hasWorktree: boolean;
  /** what git reads of the branch: a landing's own branch (landing-tree.ts); default the branch */
  ref?: string;
  /** the builder's worktree, where that one is a landing's own: it holds the pulled plan */
  home?: string;
  force: boolean;
  byUser: boolean;
  /** what the project calls the tool's own command, and the backlog's */
  risa: string;
  backlog: string;
};

export type Finish = { code: number; out: string };

/** The plan's finish, or its check: a refusal is the card gate's or the skeptic's verdict. */
export function finishAnswer({ code, out }: Finish): PhaseResult {
  if (code === 0) return go({ plan_idle: out.split("\n").at(-1) === IDLE_LINE ? "1" : "" });
  const why = out || `commands/plan-finish-front.ts failed (exit ${code})`;
  return code === CARD_EXIT ? refuse("card", why) : refuse("skeptic", why);
}

/** A hotfix's landing with neither --pr nor --local: whether it is the user's (USERS), and BY whom its record says it was started. */
export function hotfixPath(session: string, { by, users }: { by: string; users: boolean }): PhaseResult {
  const lands = "a hotfix lands through a PR or locally, and";
  if (users)
    return refuse("usage", `${lands} the user chooses: ask them "PR or local?", then pass --pr or --local`);
  return refuse(
    "usage",
    `${lands} ${session}'s session chooses (started by ${by || "an agent"}, not the user): --local for a docs or tooling-only fix or a one-file fix with green CI, else --pr; ask the user nothing`,
  );
}

export type FirstFacts = {
  /** the branch's journal: none, held by a landing cut off midway, or why it can't be read */
  journal(): "none" | "held" | { unread: string };
  hasBranch(): boolean;
  /** the ref the main checkout is on, and whether it is mid-merge */
  mainHead(): string;
  midMerge(): boolean;
  /** whether the store holds the topics' plans */
  storePlans: boolean;
  /** the pulled plan in the worktree: `unsaved: <files>`, `saved`, or anything else */
  planSaved(): string;
  /** the branch's commits that the trunk lacks; null when they can't be counted, which is never none */
  commits(): number | null;
  /** the plan's finish; with `check` it only judges, and prints nothing */
  finishPlan(how: { branch: boolean; check: boolean }): Finish;
  /** the project's doc budget, or null with none */
  budget: null | {
    /** the branch holds the trunk */
    synced(): boolean;
    /** a commit merging the trunk into the branch, built only to measure; "" when it can't be */
    merge(): string;
    /** the hook on HEAD against BASE: 1 is a breach, past it a hook that didn't run */
    run(base: string, head: string): number;
  };
  /** whose word --force stands on (land-authorize.ts) */
  authorize(): PhaseResult;
  /** the trunk's brake, or the tip's: "" when all of it was read and there is none */
  brake(): { known: string } | { unread: string } | null;
  say(line: string): void;
  warn(line: string): void;
};

/**
 * The refusals before the drift is judged. A go names `ended` for the two landings that end well
 * here (a store topic's plan finished with no plan branch; its branch landed already), `plan_idle`
 * when the plan's finish has nothing to change, and a --force's `verdicts`.
 */
export function firstPreconditions(l: Landing, f: FirstFacts): PhaseResult {
  const journal = f.journal();
  if (typeof journal === "object") {
    f.warn(`land: the landing journal of ${l.branch} can't be read (${journal.unread}): nothing changed`);
    return refuse("fence", `land: ${l.branch}'s landing journal can't be read: nothing landed`);
  }
  if (journal === "held")
    return refuse(
      "resume",
      `a landing of ${l.branch} was cut off midway (its landing journal holds it): \`${l.risa} land --resume ${l.branch}\` finishes or undoes it first`,
    );

  const plan = l.kind === "plan";
  const saved = () => (l.hasWorktree ? f.planSaved() : "");
  // Unsaved edits refuse, so the topic is never judged done on a store plan that is behind. A landing with a
  // worktree of its own began with the plan saved and stops at no edit since: its last step judges none done
  // beside one (land-after-acts.ts topicDone).
  const unsaved = (status: string) =>
    refuse(
      "precondition",
      `${l.topic}'s pulled plan in ${l.home ?? l.worktree} has unsaved edits (${status.replace(/^unsaved: ?/, "")}): run \`${l.backlog} plans save ${l.topic}\` in ${l.home ?? l.worktree} first, then land`,
    );
  const finish = (how: { branch: boolean; check: boolean }) => {
    const done = f.finishPlan(how);
    if (done.code === 0 && done.out && !how.check) f.say(done.out);
    return finishAnswer(done);
  };

  // A store topic's planner works in a checkout detached at the trunk: with no plan branch, the
  // landing is the plan's finish in the store.
  if (!f.hasBranch()) {
    if (!f.storePlans || !plan) return refuse("precondition", `no branch ${l.branch}`);
    const status = saved();
    if (isUnsaved(status)) return unsaved(status);
    const done = finish({ branch: false, check: false });
    if (refused(done)) return done;
    f.say(`${l.topic}: plan finished in the store`);
    return ended();
  }
  if (f.mainHead() !== `refs/heads/${l.trunk}`)
    return refuse("precondition", `the main checkout isn't on ${l.trunk}`);
  if (f.midMerge()) return refuse("precondition", "the main checkout is in the middle of a merge");
  if (f.storePlans && l.kind !== "hotfix") {
    const status = saved();
    if (isUnsaved(status) && (l.home ?? l.worktree) === l.worktree) return unsaved(status);
    if (status === "saved" && plan && f.commits() === 0) {
      const done = finish({ branch: true, check: false });
      if (refused(done)) return done;
      f.say(`Landed already: ${l.topic}'s plan is in the store, and ${l.branch} has nothing more to land`);
      return ended();
    }
  }
  const commits = f.commits();
  if (commits === null)
    return refuse(
      "precondition",
      `the commits of ${l.branch} that ${l.base} lacks couldn't be counted (git's error is above): nothing landed`,
    );
  if (commits === 0)
    return refuse("precondition", `nothing to land: ${l.branch} has no commits that ${l.base} lacks`);
  // The finish refuses early; it clears the row's draft just before the merge.
  const planned = plan ? finish({ branch: true, check: true }) : go();
  if (refused(planned)) return planned;
  const over = f.budget && budgetRefusal(l, f.budget);
  if (over) return over;
  const forced = l.force ? forceAnswer(l, f) : go();
  if (forced.outcome !== "go") return forced;
  return go({ ...planned.values, ...forced.values });
}

/**
 * The project's doc budget, before anything asks CI (RISA-1588). An unsynced tip is measured by its
 * merge with the trunk: each side within a budget can still merge over it (RISA-1838).
 */
function budgetRefusal(l: Landing, b: NonNullable<FirstFacts["budget"]>): PhaseResult | null {
  const merge = b.synced() ? "" : b.merge();
  const code = merge ? b.run(l.base, merge) : b.run(l.trunk, l.ref ?? l.branch);
  if (code === 0) return null;
  if (code === 1 && merge)
    return refuse(
      "docs-budget",
      `the merge of ${l.branch} with ${l.base} (${merge.slice(0, 8)}, built only to measure) grows a doc that is over its budget: sync and trim it, then land`,
    );
  if (code === 1)
    return refuse("docs-budget", `${l.branch} grows a doc that is over its budget: trim it, then land`);
  return refuse(
    "docs-budget",
    `the doc budget (the config's docBudget hook) failed to run (exit ${code}): fix it, then land`,
  );
}

/** A --force's word; a skeptic's covers no brake, nor a brake state nobody could read. */
function forceAnswer(l: Landing, f: FirstFacts): PhaseResult {
  const word = f.authorize();
  if (refused(word) || l.byUser) return word;
  const brake = f.brake();
  if (!brake) return word;
  if ("unread" in brake)
    return refuse(
      "brake",
      `a skeptic's go needs dev's brake state, and it couldn't be read (${brake.unread}): retry once it reads, or --force --by-user, on the user's word`,
    );
  return refuse(
    "brake",
    `a skeptic's go doesn't cover a brake (${brake.known}): --force --by-user, on the user's word`,
  );
}

/** A program's exit and what it printed. */
export type Said = { code: number; out: string };

export type LastFacts = {
  /** whether the worktree has uncommitted changes; null when git can't say */
  dirty(): boolean | null;
  crossGate(): Said;
  fence(): PhaseResult;
  /** no CI workflow on the trunk or the tip: no tier to pass (RISA-3192) */
  noWorkflow(): boolean;
  /** the plan checker's proposal beside the declared tier; null when it knows no such tier */
  propose(): { tier: string; why: string; status: string } | null;
  say(line: string): void;
};

/**
 * The refusals after the drift is judged. A go names what the landing goes on with: `tier`,
 * `tier_why` and `tierline`, `checkline` when no CI run is due, and the gates a --force --by-user skipped
 * (`cross_skipped`, `fence_skipped`).
 */
export function lastPreconditions(l: Landing & { tier: string; why: string }, f: LastFacts): PhaseResult {
  const dirty = l.hasWorktree && f.dirty();
  if (dirty === null)
    return refuse(
      "precondition",
      `whether ${l.worktree} has uncommitted changes couldn't be read (git's error is above): nothing landed`,
    );
  if (dirty) return refuse("precondition", `uncommitted changes in ${l.worktree}`);
  const values: Values = {};
  // The cross-repo gate: --force keeps it, --force --by-user skips it.
  const cross = f.crossGate();
  if (cross.code) {
    if (!l.force || !l.byUser)
      return refuse(
        "ci",
        cross.out || `the cross-repo gate (landing/cross-gate.ts) failed (exit ${cross.code})`,
      );
    values.cross_skipped = `the cross-repo gate was skipped (--force --by-user): ${cross.out || `exit ${cross.code}`}`;
    f.say(values.cross_skipped);
  } else if (cross.out) f.say(cross.out); // a pass's notes: a side that waits for a later landing
  const fence = f.fence();
  if (fence.outcome !== "go") return fence;
  Object.assign(values, fence.values);
  if (l.kind === "plan" || l.force) return go(values);
  const tier = tierAnswer(l, f);
  return tier.outcome === "go" ? go({ ...values, ...tier.values }) : tier;
}

/**
 * The landing check's answer (land-fence.ts), for a branch whose topic may be claimed: a refusal,
 * unless --force --by-user skips it. SKIPPED is the skip already said, which isn't said again.
 */
export function fenceAnswer(
  { code, out }: Said,
  { force, byUser, skipped, say }: { force: boolean; byUser: boolean; skipped: string; say(l: string): void },
): PhaseResult {
  if (code === 0) return go();
  if (!force || !byUser)
    return refuse("fence", out || `the landing check (landing/land-fence.ts) failed (exit ${code})`);
  const skip = `the landing check was skipped (--force --by-user): ${out || `exit ${code}`}`;
  if (skip !== skipped) say(skip);
  return go({ fence_skipped: skip });
}

/** The tier a landing waits for: the one declared, else what its diff proposes. */
function tierAnswer(l: { tier: string; why: string }, f: LastFacts): PhaseResult {
  if (f.noWorkflow()) {
    if (l.tier) f.say(`--tier ${l.tier} dropped: the project has no CI workflow`);
    const checkline = "none needed (the project has no CI workflow)";
    f.say(`check: ${checkline}`);
    return go({ tier: "", tier_why: "", checkline });
  }
  const proposed = f.propose();
  if (!proposed)
    return refuse("tier", `unknown tier ${l.tier} (none, static, unit, integration, components, full)`);
  const tier = l.tier || proposed.tier;
  const proposal = `${proposed.tier} (${proposed.why})`;
  if (proposed.status === "refused")
    return refuse(
      "tier",
      `--tier none skips the gate, and this diff proposes ${proposal}: declare a tier, or --force with a skeptic's go or --by-user`,
    );
  const below = proposed.status === "below";
  if (below && !l.why)
    return refuse(
      "tier",
      `--tier ${tier} is below the proposal, ${proposal}: add --why "<reason>", or declare ${proposed.tier}`,
    );
  const tierline = `tier ${tier} (proposed ${proposed.tier}: ${proposed.why})${below ? `; below the proposal because: ${l.why}` : ""}`;
  f.say(`tier: ${tierline}`);
  return go({
    ...{ tier, tier_why: l.why, tierline },
    ...(tier === "none" ? { checkline: "none needed (docs and tooling only)" } : {}),
  });
}
