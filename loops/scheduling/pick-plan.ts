// The pick's rule 6 (pick.ts): who may be planned, and a start or a plan that failed too often. Pure.

import { toolCmd } from "../config/config.ts";
import { MAX_REOPENS, WAITING_PLANNER_MS, asTime, entryOf, planning } from "./pick-facts.ts";
import { hotHold } from "./pick-holds.ts";
import type { PickFacts, PickRow } from "./pick-facts.ts";
import type { StartRule } from "./pick-start.ts";
import type { PickView } from "./pick-view.ts";

/** The plan that goes first (null: none), why a row can't be planned, and the asks that take a start's or a plan's place. */
export function planRule(facts: PickFacts, view: PickView, start: StartRule) {
  const {
    rows,
    caps,
    now,
    byTopic,
    sessions,
    reopens,
    planRestarts,
    flags,
    holds,
    asks,
    questionOf,
    planWorktrees,
    running,
    runningRows,
    unreadWhy,
  } = view;
  const { unmet, planned, startPick } = start;

  // A worktree whose removal was cut off is no planner (RISA-4610): only its own topic waits on it.
  const leaving = (w: { session: string }): boolean => {
    const s = sessions.get(w.session);
    return !!s?.removing && !s.live && !s.unknown;
  };
  const planners = planWorktrees.filter((w) => {
    const state = byTopic.get(w.topic)?.state;
    return !running.has(w.topic) && !leaving(w) && (state === undefined || planning(state));
  });
  const activePlanners = planners.filter((w) => !questionOf(w.topic));
  // One long on a `--waits` question may wait on the user all night: it holds no slot (RISA-4634),
  // though the lookahead counts it. Answered, it is active again and fills the cap.
  const longWaiting = (topic: string): boolean =>
    asks.some(
      (a) => a.topic === topic && a.defaults === false && now - asTime(a.askedAt) >= WAITING_PLANNER_MS,
    );
  const slotPlanners = planners.filter((w) => !longWaiting(w.topic));
  const capFull = activePlanners.length >= caps.planners;
  const plannerFree = !capFull && slotPlanners.length < caps.planners + 1;
  // The lookahead: plans written ahead of the lanes, so none goes stale on a topic held meanwhile.
  // A planned row parked on a running topic's hot files can't start until that topic ends, so it
  // doesn't fill the lookahead (RISA-2735): left out, it would hold every plan behind a lane it
  // can't take.
  const onHot = (r: PickRow): boolean => hotHold(r, runningRows) !== null;
  const lookaheadRows = planned.filter((r) => !flags(r).includes("standing") && !flags(r).includes("hold"));
  const waitingPlans = lookaheadRows.filter((r) => !onHot(r));
  const leftOut = lookaheadRows.length - waitingPlans.length;
  const leftOutNote = leftOut ? ` (${leftOut} more left out: on a running topic's hot files)` : "";
  const ahead = waitingPlans.length + planners.length;
  const lookahead = caps.prds + 1;
  /** Why `r` may not be planned, or null when it may. */
  const planBlock = (r: PickRow): string | null => {
    const refused = entryOf(facts.refused, r.topic);
    if (refused) return refused;
    // Neither landed nor not: a landed one would be planned again (RISA-5617).
    const unread = unreadWhy(r.topic);
    if (unread) return `${unread}: not planned till it can`;
    if (r.state === "to-write" && !(r.waiting ?? 0)) return "nothing waiting to plan";
    const own = planWorktrees.find((w) => w.topic === r.topic);
    if (own && leaving(own)) return `the removal of its worktree ${own.name} isn't finished`;
    if (own || sessions.get(`plan-${r.topic}`)?.live) return "being planned";
    const q = questionOf(r.topic);
    if (q) return `has an open question (${q.id})`;
    const waits = unmet(r);
    if (waits.length) return `waits for ${waits.join(", ")}`;
    if (!plannerFree)
      return `a planner is running (${(capFull ? activePlanners : slotPlanners).map((w) => w.session).join(", ")})`;
    if (ahead >= lookahead)
      return `the lookahead is full: ${waitingPlans.length} planned waiting${leftOutNote}${planners.length ? ` and ${planners.length} being planned` : ""}, lane cap ${caps.prds} + 1 (plan it by hand: ${toolCmd.prd} plan)`;
    return null;
  };
  const toWrite = rows.filter((r) => planning(r.state));
  // A row flagged `hold` is never planned, whatever its state: a "hold" answer to a draft's restart
  // ask flags the row mid-tick, and its state is still `draft` until the next `prd list`.
  const planPick =
    toWrite.find((r) => !flags(r).includes("hold") && !planBlock(r) && !holds(r.topic, "plan")) ?? null;
  // Rule 6's restart of a draft past MAX_REOPENS (rule 2's count): the ask, as rule 2's. The topic
  // then waits on it as on any open question (planBlock).
  // A start or plan whose launch (Codex's or Claude's, RISA-4112) failed MAX_REOPENS times
  // (RISA-4035): the same ask, naming the failure line, and the topic waits on it; an answer to
  // reopen clears the count.
  const codexStuck = (kind: "prd" | "plan", topic: string): string | null => {
    const line = facts.codexFailed?.[`${kind}-${topic}`];
    const count = kind === "plan" ? entryOf(planRestarts, topic) : reopens[`prd-${topic}`];
    return line !== undefined && (count ?? 0) >= MAX_REOPENS ? line : null;
  };
  const codexAsk = startPick
    ? codexStuck("prd", startPick.topic) !== null
    : !!planPick && codexStuck("plan", planPick.topic) !== null;
  const restartAsk =
    codexAsk || (planPick?.state === "draft" && (entryOf(planRestarts, planPick.topic) ?? 0) >= MAX_REOPENS);

  return { leftOut, planBlock, planPick, codexStuck, codexAsk, restartAsk };
}
