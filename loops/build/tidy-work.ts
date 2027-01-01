// Tidy's findings about the work itself: worktrees, sessions, branches and refs, and sessions' temp folders.
import { branchKinds, toolCmd } from "../config/config.ts";
import {
  CI_REF_SECS,
  DEAD_RECORD_SECS,
  REVIVABLE_SECS,
  SESSION_TMP_SECS,
  none,
  protectedBranches,
} from "./tidy-facts.ts";
import type { Lists, TidyFacts } from "./tidy-facts.ts";

/** Slice and plan worktrees done with: safe when nothing holds them. */
export function worktrees(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, kept } = lists;
  const live = new Map(
    (facts.sessions ?? []).filter((s) => s.live || s.rotating).map((s) => [s.worktree, s]),
  );
  for (const w of facts.worktrees ?? []) {
    const detached = !!w.detached && !w.branch;
    const slice = !detached && branchKinds().sliceOf(w.branch) && w.merged;
    const plan = detached || (branchKinds().is(w.branch, "plan") && w.landed && w.level);
    if (!slice && !plan) continue;
    const what = slice
      ? `${w.branch} is merged into ${branchKinds().parentOf(w.branch)}`
      : detached
        ? "a detached plan checkout"
        : `${w.branch} landed in dev and is level with it`;
    const s = live.get(w.name);
    if (w.dirty)
      kept.push({ kind: "worktree", target: w.name, why: `${what}, but it has uncommitted changes` });
    else if (w.busy) kept.push({ kind: "worktree", target: w.name, why: `${what}, but ${w.busy}` });
    else if (slice && w.held) kept.push({ kind: "worktree", target: w.name, why: `${what}, but ${w.held}` });
    else if (plan && s)
      kept.push({
        kind: "worktree",
        target: w.name,
        why: `${what}, but its session ${s.name} is ${s.live ? "live" : "rotating"}`,
      });
    else if (detached && w.plans !== "saved")
      kept.push({
        kind: "worktree",
        target: w.name,
        why: `${what}, but ${w.plans ? `its plans are ${w.plans}` : "its plans' state can't be read"}`,
      });
    else safe.push({ kind: "worktree", target: w.name, why: what, how: `${toolCmd.prd} rm ${w.name}` });
  }
  return lists;
}

/** Live sessions that look finished, and records of ended or dead ones. */
export function sessions(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, ask } = lists;
  for (const s of facts.sessions ?? []) {
    const gone = s.worktree != null && s.worktreeExists === false;
    if (s.live) {
      if (gone)
        ask.push({
          kind: "session",
          target: s.name,
          why: `live, but its worktree ${s.worktree} is gone: looks finished (ask it, then close it)`,
        });
      else if (s.landed)
        ask.push({
          kind: "session",
          target: s.name,
          why: `live, but its branch ${s.branch} is in dev: looks finished (ask it, then close it)`,
        });
    } else if (gone && !s.rotating)
      safe.push({
        kind: "record",
        target: s.name,
        why: `ended, and its worktree ${s.worktree} is gone`,
        how: "delete the record",
      });
    else if (s.worktreeless && !s.rotating) {
      // Not marked ended meanwhile either: an ended one that comes back is stopped (sessions' stand-down.ts).
      const revivable = s.headless && !s.ended && (s.ageSecs ?? 0) <= REVIVABLE_SECS;
      if (!revivable)
        safe.push({
          kind: "record",
          target: s.name,
          why: "ended, and it has no worktree",
          how: "delete the record",
        });
    } else if (
      s.headless &&
      !s.ended &&
      !s.rotating &&
      s.state === "dead" &&
      s.pid &&
      s.ageSecs != null &&
      s.ageSecs > DEAD_RECORD_SECS
    )
      safe.push({
        kind: "ended",
        target: s.name,
        why: `headless, pid ${s.pid} gone and no daemon row runs it, unchanged for ${Math.floor(s.ageSecs / 3600)} hours`,
        how: "mark it ended",
        pid: s.pid,
      });
  }
  return lists;
}

/**
 * What holds a merged slice's worktree, or nothing: RUNS, its topic's CI runs with no verdict as said (null when
 * GitHub can't be read), and whether its wave LANDED.
 */
export function sliceHeld({ runs, landed }: { runs: string[] | null; landed: boolean }): string | undefined {
  if (runs === null) return "GitHub can't be read, so its wave's run is unknown";
  if (runs.length) return `its topic's run has no verdict: ${runs.join(", ")}`;
  return landed ? undefined : "its wave hasn't landed";
}

/** Local branches with no worktree: only a slice's already in the trunk is safe. */
export function branches(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, ask } = lists;
  for (const b of facts.branches ?? []) {
    if (b.worktree || protectedBranches().includes(b.name)) continue;
    // Landed: its wave is in the trunk, so nothing holds it for a fix.
    if (b.inTrunk && branchKinds().sliceOf(b.name)) {
      safe.push({
        kind: "branch",
        target: b.name,
        why: "no worktree, its tip is in the trunk",
        how: `git branch -d ${b.name}`,
      });
      continue;
    }
    ask.push(
      b.merged
        ? {
            kind: "branch",
            target: b.name,
            why: `no worktree, merged into ${b.parent}: can be deleted (git branch -d ${b.name})`,
          }
        : {
            kind: "branch",
            target: b.name,
            why: `no worktree, not merged into ${b.parent}: kept, never deleted`,
          },
    );
  }
  return lists;
}

/** Remote-tracking refs the remote no longer has. */
export function remotes(facts: TidyFacts): Lists {
  const lists = none();
  const { safe } = lists;
  for (const r of facts.staleRemotes ?? [])
    safe.push({ kind: "remote", target: r, why: "gone from the remote", how: "git fetch --prune" });
  return lists;
}

/** CI's refs on origin, a day old with no run going. */
export function ciRefs(facts: TidyFacts): Lists {
  const lists = none();
  const { safe } = lists;
  for (const c of facts.ciRefs ?? []) {
    if (c.running || c.ageSecs === null || c.ageSecs <= CI_REF_SECS) continue;
    safe.push({
      kind: "ci-ref",
      target: c.ref,
      why: `${Math.floor(c.ageSecs / 3600)} hours old, no run going`,
      how: "git push --delete",
      sha: c.sha,
    });
  }
  return lists;
}

/** Topics with more than one live claude. */
export function straySessions(facts: TidyFacts): Lists {
  const lists = none();
  const { ask } = lists;
  const byTopic: Map<string, { pid: number; worktree: string }[]> = new Map();
  for (const c of facts.claudes ?? []) {
    const seen = byTopic.get(c.topic) ?? [];
    if (!seen.some((s) => s.pid === c.pid)) byTopic.set(c.topic, [...seen, c]);
  }
  for (const [topic, cs] of byTopic)
    if (cs.length > 1)
      ask.push({
        kind: "sessions",
        target: topic,
        why: `${cs.length} live claudes across its worktrees (${cs.map((c) => `pid ${c.pid} in ${c.worktree}`).join(", ")}): one is enough, end the others`,
      });
  return lists;
}

/** The sessions' temp folders. */
export function sessionFolders(facts: TidyFacts): Lists {
  const lists = none();
  const { safe, kept } = lists;
  const tmp = facts.sessionTmp;
  if (tmp?.skipped && tmp.dirs.length)
    kept.push({
      kind: "session-tmp",
      target: `${tmp.dirs.length} folder${tmp.dirs.length === 1 ? "" : "s"} in ${tmp.root}`,
      why: `not checked: ${tmp.skipped}`,
    });
  else
    for (const d of tmp?.dirs ?? [])
      if (!d.live && d.ageSecs > SESSION_TMP_SECS)
        safe.push({
          kind: "session-tmp",
          target: d.name,
          why: `no live session of that name; unchanged for ${Math.floor(d.ageSecs / 86400)} days${d.shallow ? " at its top level (too big to read whole: --yes reads it all first)" : ""}`,
          how: "delete the folder",
          path: d.path,
        });
  return lists;
}
