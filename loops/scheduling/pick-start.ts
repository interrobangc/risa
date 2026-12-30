// The pick's rules 4 and 5 (pick.ts): who may start, and the first reason each other planned topic may not. Pure.

import { toolCmd } from "../config/config.ts";
import { SHARE_WHY, entryOf, fixesShare, planning } from "./pick-facts.ts";
import { hotCollision, hotHold, parkedRow, spentRow } from "./pick-holds.ts";
import { outsideWaits, parkedBlock } from "./pick-standing.ts";
import { closedParked } from "./pick-words.ts";
import { hotfixLanes } from "./urgent-hotfix.ts";
import type { Ask } from "../attention/door.ts";
import type { PickFacts, PickRow } from "./pick-facts.ts";
import type { PickView } from "./pick-view.ts";

/** The start that goes first (null: none), the planned rows, and what tells why one waits. */
export function startRule(facts: PickFacts, view: PickView) {
  const {
    rows,
    caps,
    byTopic,
    sessions,
    flags,
    landedWhy,
    unreadWhy,
    holds,
    lateOf,
    questionOf,
    planWorktrees,
    running,
    lanes,
    runningRows,
    standing,
    urgent,
    redirected,
    startKind,
    startable,
    short,
  } = view;

  // Those that hold a lane: every running row holds its hot files, a topic down idle no lane (RISA-5240).
  const laneRows = runningRows.filter((r) => lanes.has(r.topic));
  const aloneRunning = laneRows.find((r) => flags(r).includes("alone"));
  // Each live hotfix-urgent-* worktree is a running urgent session: a lane, and in the share.
  const urgentHotfixNames = hotfixLanes(facts);
  const urgentHotfixes = urgentHotfixNames.length;
  const lanesHeld = lanes.size + urgentHotfixes;
  const slotFree = lanesHeld < caps.prds;
  const share = fixesShare(caps.prds);
  const fixesHeld = laneRows.filter(standing).length + urgentHotfixes;
  // An `After` topic is met once done, or once landed with its row left planned (RISA-4334: its
  // close-out never marked it, and its dependents waited on a topic that would never run again). One git gives no
  // answer on isn't, whatever its row says.
  const unmet = (r: PickRow): string[] =>
    (r.after ?? []).filter((t) => unreadWhy(t) || (byTopic.get(t)?.state !== "done" && !landedWhy(t)));

  const sharesText = (h: { topic: string; file: string }): string => `shares ${h.file} with ${h.topic}`;
  /**
   * Why `r` may not start, or null when it may. A hot-file hold behind another block is named
   * too (RISA-3138): a free slot or a met wait still leaves it held, and the dry run says so.
   */
  const startBlock = (r: PickRow): string | null => {
    const refused = entryOf(facts.refused, r.topic);
    if (refused) return refused;
    const why = firstBlock(r);
    const hot = why ? hotHold(r, runningRows) : null;
    if (hot) return why !== sharesText(hot) ? `${why}; and it ${sharesText(hot)}` : why;
    const kept = why ? reservedHold(r) : null;
    return kept && why !== reservedText(kept) ? `${why}; and ${reservedText(kept)}` : why;
  };
  /**
   * Why `r` waits on its planner, or null: a plan/<topic> branch worktree blocks (a repo topic's,
   * or one from before the draft flag); a detached checkout alone doesn't: only its live planner
   * does. A planner still ending after its folder went (rm, tidy) blocks nothing, as before.
   * firstBlock and reserving both read it (RISA-3859).
   */
  const plannerBlock = (r: PickRow): string | null => {
    const plan = planWorktrees.find((w) => w.topic === r.topic && !w.detached);
    if (plan)
      return planning(byTopic.get(r.topic)?.state)
        ? "being planned"
        : `its plan worktree ${plan.name} is still there (rm or tidy removes it)`;
    const checkout = planWorktrees.find((w) => w.topic === r.topic && w.detached);
    return checkout && sessions.get(checkout.session)?.live
      ? `its planner ${checkout.session} is live`
      : null;
  };
  /**
   * The running topic whose hot files hold back `o`, when `o` would start but for them: planned,
   * not held, no open question, no late answer, no unmet `After` (as firstBlock's head), no plan
   * worktree or live planner, not under the wave minimum. Such a row reserves its hot files against rows after it (RISA-2041); a row
   * held for any other reason may never start, so it reserves nothing. A missing slot or the
   * fixes share doesn't stop it.
   */
  const reserving = (o: PickRow): { topic: string; file: string } | null =>
    planned.includes(o) &&
    !holds(o.topic, startKind(o)) &&
    !unreadWhy(o.topic) &&
    !flags(o).includes("hold") &&
    !questionOf(o.topic) &&
    !lateOf(o.topic) &&
    !unmet(o).length &&
    !plannerBlock(o) &&
    !short(o)
      ? hotHold(o, runningRows)
      : null;
  /**
   * The earlier reserving row (urgent topic first, then row order, as startPick) whose hot files
   * collide with `r`'s, or null: `r` would start ahead of it and keep it waiting longer. Never
   * reaches back: a row is held only by one before it.
   */
  const reservedHold = (r: PickRow): { topic: string; file: string; by: string } | null => {
    for (const o of planOrder) {
      if (o === r || o.topic === r.topic) return null;
      const by = reserving(o);
      const file = by && hotCollision(r.hotPaths ?? r.hot, o.hotPaths ?? o.hot);
      if (by && file) return { topic: o.topic, file, by: by.topic };
    }
    return null;
  };
  const reservedText = (h: { topic: string; file: string; by: string }): string =>
    `its hot file ${h.file} is reserved by ${h.topic}, which waits on ${h.by}`;
  /** The first reason `r` may not start, or null when it may. */
  const firstBlock = (r: PickRow): string | null => {
    const unread = unreadWhy(r.topic);
    if (unread) return `${unread}: not started till it can`;
    const q = questionOf(r.topic);
    if (q) return `has an open question (${q.id})`;
    const late = lateOf(r.topic);
    if (late)
      return `its card ${late.id} was answered late: "${(late as Ask).answer}" (\`${toolCmd.backlog} prd set ${r.topic} flags+=replan\` for a new card, or \`${toolCmd.prd} asks --done ${late.id}\` on the user's word that the plan stands)`;
    const waits = unmet(r);
    if (waits.length)
      return `waits for ${waits.map((t) => (unreadWhy(t) ? `${t} (${unreadWhy(t)})` : t)).join(", ")}`;
    const planner = plannerBlock(r);
    if (planner) return planner;
    if (!slotFree)
      return `no free slot (${lanesHeld} of ${caps.prds} running)${urgent(r) ? ": the next fixes hand-over gives it a lane" : ""}`;
    if (standing(r) && !urgent(r) && fixesHeld >= share)
      return `${SHARE_WHY} ${fixesHeld} of the ${share} lane${share === 1 ? "" : "s"} they may (lane cap ${caps.prds}${caps.prds > 1 ? " - 1" : ""})`;
    if (aloneRunning) return `${aloneRunning.topic} runs alone`;
    // A live urgent hotfix is a running session too (RISA-1741).
    const others = [...laneRows.map((x) => x.topic), ...urgentHotfixNames];
    if (flags(r).includes("alone") && others.length)
      return `runs alone, and ${others.join(", ")} ${others.length > 1 ? "are" : "is"} running`;
    const hot = hotHold(r, runningRows);
    if (hot) return sharesText(hot);
    const kept = reservedHold(r);
    if (kept) return reservedText(kept);
    const elsewhere = redirected(r);
    if (elsewhere)
      return `nothing of its own: the project files its ${elsewhere} waiting item${elsewhere === 1 ? "" : "s"} in ${r.redirect} (backlog.redirects): move ${elsewhere === 1 ? "it" : "them"} (\`${toolCmd.backlog} set ${r.waitingIds?.join(" ") || "<ids>"} prd=${r.redirect}\`), or start it with \`${toolCmd.prd} dispatch --wave-go ${r.topic}\``;
    // A standing topic whose waiting items all wait outside it (a CI run, a declared wait) has
    // nothing an orchestrator could start now (RISA-1972): no start, only a restart and a close.
    const outside = standing(r) ? outsideWaits(r, facts.waited) : [];
    if (outside.length && startable(r) <= 0)
      return `nothing startable: its waiting item${outside.length === 1 ? "" : "s"} wait${outside.length === 1 ? "s" : ""} outside it (${outside.join("; ")}); the wait's end or a new item starts it`;
    // A held `by` topic runs only because its prd/ worktree is there (RISA-2227): rm frees it.
    const heldNote = (by: string[]): string =>
      by
        .filter((t) => flags(byTopic.get(t)).includes("hold"))
        .map((t) => ` (held: \`risa rm ${t}\` frees its hot files, its hold kept)`)
        .join("");
    const run = entryOf(facts.parked, r.topic);
    const by = parkedBlock(r, run, running, entryOf(facts.waveGo, r.topic));
    if (by && !by.length) return closedParked(r, r.waiting ?? run?.items.length ?? 0);
    if (by) {
      const n = r.waiting ?? 0;
      return `parked: its ${n} waiting item${n === 1 ? "" : "s"} wait${n === 1 ? "s" : ""} on ${by.join(", ")}'s hot files (it closed with nothing runnable; a new item or ${by.length === 1 ? `${by[0]} ending` : "one of them ending"} starts it)${heldNote(by)}`;
    }
    return null;
  };

  const spent = (r: PickRow): boolean => spentRow(r, facts.worktrees);
  const planned = rows.filter(
    (r) =>
      r.state === "planned" && !running.has(r.topic) && !landedWhy(r.topic) && !spent(r) && !parkedRow(r),
  );
  // The start order: the urgent topic first, then row order (startPick's).
  const planOrder = [...planned.filter(urgent), ...planned.filter((r) => !urgent(r))];
  const mayStart = planned.filter((r) => !startBlock(r) && !holds(r.topic, startKind(r)));
  const strong = mayStart.filter((r) => !short(r));
  // The urgent topic first, whatever its row; then row order.
  const startPick = (strong.find(urgent) ?? strong[0] ?? null) as PickRow | null;

  return { unmet, startBlock, spent, planned, startPick };
}
export type StartRule = ReturnType<typeof startRule>;
