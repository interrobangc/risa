// Topic branches reach origin as they change (RISA-4171): each tick, on every machine, the `prd/<topic>`
// branch of each lane with a worktree here, and each `slice/` branch under it, is pushed when its local tip
// isn't origin's and it holds something origin's trunk lacks. Plain pushes only (landing's pushBranch): a branch origin has moved past is never forced.
// That refusal is reported once and the branch left alone until its local tip moves; the mark is `pushNotice`
// in the state. A push that fails any other way (origin out of reach) is one line, tried again next tick.
// A branch with a landing's own beside it (`landing/<branch>`) is the landing's to push: the pull request is the
// commit it was started on, not what the builder commits meanwhile. It goes as the landing ends, or, once the branch
// holds what one added, at the next sync or landing (one that was killed left it).
// A topic whose row has the flag `hold-pushes` has none of its branches pushed (RISA-6231): a push to a public
// repository can't be taken back, so the rows are read again after the branches' tips, and unread nothing goes.
// No slice merge or builder commit has a function to hook a push on (they are raw git in the role docs),
// which is why this is a step. step-push.ts is the phone push's, not this.
import { spawnSync } from "node:child_process";
import { branchKinds, loadConfig } from "../config/config.ts";
import { readBacklogOf } from "./facts.ts";
import { landingRef, pushBranch, type Pushed } from "../landing/door.ts";
import { readState, type DispatchState } from "./state.ts";
import type { Say, Step } from "./step.ts";
import { reportDoor, type ReportDoor } from "./step-door.ts";
import type { HubCall } from "./step-early.ts";
import { runLimit } from "./worktrees.ts";

type Notices = NonNullable<DispatchState["pushNotice"]>;
/** LANDED: the local branches origin's trunk holds whole, as last fetched. */
type Refs = { local: Map<string, string>; origin: Map<string, string>; landed: Set<string> };
export type Prefixes = { prd: string; slice: string };

const wordsOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** MAIN's local branches and origin's as last fetched or pushed, each with its tip, TRUNK the trunk's name; null: MAIN has no `origin`. */
export function branchRefs(main: string, trunk: string): Refs | null {
  const git = (...args: string[]) =>
    spawnSync("git", ["-C", main, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: runLimit(),
      killSignal: "SIGKILL",
    });
  if (git("remote", "get-url", "origin").status !== 0) return null;
  const r = git("for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/remotes/origin");
  if (r.status !== 0) throw new Error(`git for-each-ref failed in ${main} (exit ${r.status ?? "none"})`);
  const refs: Refs = { local: new Map(), origin: new Map(), landed: new Set() };
  for (const line of r.stdout.split("\n")) {
    const [name = "", tip = ""] = line.split(" ");
    if (name.startsWith("refs/heads/")) refs.local.set(name.slice(11), tip);
    else if (name.startsWith("refs/remotes/origin/")) refs.origin.set(name.slice(20), tip);
  }
  if (!refs.origin.has(trunk)) return refs;
  const merged = `--merged=refs/remotes/origin/${trunk}`;
  const landed = git("for-each-ref", "--format=%(refname)", merged, "refs/heads");
  if (landed.status !== 0)
    throw new Error(`git for-each-ref failed in ${main} (exit ${landed.status ?? "none"})`);
  for (const name of landed.stdout.split("\n")) if (name) refs.landed.add(name.slice(11));
  return refs;
}

/** The row flag that keeps a topic's branches off origin until it is taken off. */
const HOLD_PUSHES = "hold-pushes";

type HoldRow = { topic: string; flags?: string[] };

/**
 * What to push of WORKTREES' branches (unpushed's), and what is held back, by the rows as gathered (ROWS) and, when
 * anything is left to push, by ROWSNOW. A hold set since the tick began, before the first commit it covers, counts: REFS
 * were read before ROWSNOW is. Rows that can't be read throw, and nothing is pushed.
 */
export function pushable(
  worktreeBranches: string[],
  refs: Refs,
  prefixes: Prefixes,
  rows: HoldRow[],
  rowsNow: () => HoldRow[],
): { push: string[]; held: string[] } {
  const by = (read: HoldRow[]) => {
    const holds = new Set(
      read.filter((r) => r.flags?.includes(HOLD_PUSHES)).map((r) => `${prefixes.prd}${r.topic}`),
    );
    const of = (held: boolean) =>
      unpushed(
        worktreeBranches.filter((b) => holds.has(b) === held),
        refs,
        prefixes,
      );
    return { push: of(false), held: of(true) };
  };
  const first = by(rows);
  return first.push.length ? by(rowsNow()) : first;
}

/**
 * The branches to push: each `prd/<topic>` branch a worktree here is on (WORKTREES' branches), and each local
 * `slice/<topic>/…` branch of those topics, whose local tip isn't origin's, but one a landing has, or one with nothing
 * origin's trunk lacks: a lane left empty here may run on another machine by now (RISA-6336). Pure.
 */
export function unpushed(worktreeBranches: string[], refs: Refs, { prd, slice }: Prefixes): string[] {
  const topics = worktreeBranches.filter((b) => b.startsWith(prd)).map((b) => b.slice(prd.length));
  const mine = [...refs.local.keys()].filter(
    (b) => topics.some((t) => b === `${prd}${t}`) || topics.some((t) => b.startsWith(`${slice}${t}/`)),
  );
  return mine
    .filter(
      (b) =>
        refs.origin.get(b) !== refs.local.get(b) && !refs.landed.has(b) && !refs.local.has(landingRef(b)),
    )
    .sort();
}

/**
 * Push each of BRANCHES (unpushed's) from MAIN. One origin refused as not a fast-forward is reported once
 * through DOOR and marked with its local tip in the state's `pushNotice`; while that tip stands it is neither
 * pushed nor reported again. A mark whose branch is pushed, level with origin or gone is dropped. Returns
 * the branches pushed. A mark of a branch in HELD (its topic holds its pushes) stays as it is.
 */
export function pushBranches(
  branches: string[],
  {
    main,
    machine,
    refs,
    prev,
    held = [],
    now,
    push = (m, b, tip) => pushBranch(m, b, { tip }),
  }: {
    main: string;
    machine: string;
    refs: Refs;
    prev: Notices;
    held?: string[];
    now: number;
    push?: (main: string, branch: string, tip: string) => Pushed;
  },
  door: Pick<ReportDoor, "file" | "update">,
  say: Say,
): string[] {
  const pushed: string[] = [];
  const next: Notices = {};
  for (const b of held) if (prev[b]) next[b] = prev[b];
  for (const branch of branches) {
    const tip = refs.local.get(branch) ?? "";
    const note = prev[branch];
    if (note?.tip === tip) {
      next[branch] = note;
      continue;
    }
    // The commit read, never one made since: a landing may have started from it.
    const r = push(main, branch, tip);
    if (!("why" in r)) {
      pushed.push(branch);
      say(`pushed ${branch} to origin`);
      continue;
    }
    if (!r.rejected) {
      say(`${branch} couldn't be pushed (${r.why}); the next tick tries again`);
      continue;
    }
    const text = `origin's ${branch} holds commits the checkout ${main} on ${machine} doesn't have, so its work there isn't pushed (${r.why}). Nothing is forced: fetch and merge origin's ${branch} in its worktree, or remove origin's copy if it is stale. It is tried again once the local branch moves.`;
    try {
      door.file(text, now);
      next[branch] = { tip, told: true };
      say(`${branch}: origin refused the push (it holds other commits); reported`);
    } catch (e) {
      say(
        `${branch}: origin refused the push; couldn't file the report (${wordsOf(e)}); the next tick tries again`,
      );
    }
  }
  const same =
    Object.keys(next).length === Object.keys(prev).length &&
    Object.entries(next).every(([b, n]) => prev[b]?.tip === n.tip);
  if (!same)
    door.update((s) => {
      if (Object.keys(next).length) s.pushNotice = next;
      else delete s.pushNotice;
    });
  return pushed;
}

/**
 * The tick's step: taken when paused and whoever leads, never in a dry run. Nothing where the repository has
 * no `origin`, nor while the topics' rows can't be read (the hub down): whose pushes are held isn't known then,
 * and a push can't be taken back. HUB: a test's.
 */
export const branchPushStep: Step<{ hub: HubCall | null }, string[]> = {
  name: "branches",
  runs: (mode) => !mode.dryRun,
  fails: "said",
  step({ p, g, env, handed }, { hub }, say) {
    const kinds = branchKinds(loadConfig({ env }).config);
    const refs = branchRefs(p.main, kinds.trunk);
    if (!refs) return [];
    let found: ReturnType<typeof pushable>;
    try {
      found = pushable(
        g.facts.worktrees.map((w) => w.branch),
        refs,
        kinds.prefixes,
        g.facts.rows,
        () => readBacklogOf(p.main, { open: true, fetch: true, ...handed }).rows,
      );
    } catch (e) {
      say(
        `no branch pushed: couldn't tell which topics hold theirs (${wordsOf(e)}); the next tick tries again`,
      );
      return [];
    }
    const { push: branches, held } = found;
    const prev = readState(p.state).pushNotice ?? {};
    if (!branches.length && !Object.keys(prev).length) return [];
    return pushBranches(
      branches,
      {
        main: p.main,
        machine: g.facts.machine,
        refs,
        prev,
        held,
        now: g.facts.now,
        push: (m, b, tip) => pushBranch(m, b, { env, tip }),
      },
      reportDoor(p, env, hub),
      say,
    );
  },
};
