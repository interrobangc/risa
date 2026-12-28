// What holds a topic back in the pick (pick.ts): hot files, an open question, only blocked items, nothing
// left. Pure.

import { awaitsAnswer, holdsTopic } from "../attention/door.ts";
import { NEVER_HOT, liveHot } from "../config/config.ts";
import { topicOfName } from "../roles/door.ts";
import { downIdle } from "../sessions/door.ts";
import { DISPATCH_SESSION, KEEP_SESSION } from "../shared/dispatch-names.ts";
import { worktreeKind } from "./caps.ts";
import { entryOf, planning } from "./pick-facts.ts";
import type { Ask } from "../attention/door.ts";
import type { LandedUnread, PickFacts, PickRow, PickWorktree } from "./pick-facts.ts";

/**
 * A .loops worktree's kind and topic: its branch's (worktreeKind), or a detached
 * plan-<topic> checkout's from its folder name; anything else → null.
 */
export function worktreeOf(w: PickWorktree): { kind: "prd" | "plan"; topic: string } | null {
  if (!w.detached) return worktreeKind(w.branch);
  const topic = topicOfName(w.name, "plan");
  return topic && !topic.includes("/") ? { kind: "plan" as const, topic } : null;
}

/**
 * The planner restart counts (topic → restarts, rules 2 and 6) that stay: a topic's count resets
 * once its row's `draft` clears (a finished plan), so only a row flagged `draft`, or one still
 * `to-write` or `replan`, keeps its count. Pure: the dispatcher writes what it drops.
 */
export function planRestartsKept(
  counts: Record<string, number> = {},
  rows: { topic: string; state: string; flags?: string[] }[] = [],
): Record<string, number> {
  const byTopic = new Map(rows.map((r) => [r.topic, r]));
  return Object.fromEntries(
    Object.entries(counts).filter(([t]) => {
      const r = byTopic.get(t);
      return !!r && ((r.flags ?? []).includes("draft") || planning(r.state));
    }),
  );
}

/**
 * The first pair of hot-file prefixes that collide (one starts with the other,
 * as plain text), the longer one first; null when none does. A path no topic
 * holds (liveHot, NEVER: NEVER_HOT or a project's neverHot) collides with nothing (RISA-2806, RISA-3325).
 */
export function hotCollision(
  a: string[] = [],
  b: string[] = [],
  never: readonly string[] = NEVER_HOT,
): string | null {
  for (const x of liveHot(a, never))
    for (const y of liveHot(b, never)) {
      if (!x || !y) continue;
      if (x.startsWith(y)) return x;
      if (y.startsWith(x)) return y;
    }
  return null;
}

/**
 * The running topic and the hot file that hold ROW back (RISA-3138): the first of RUNNING (in
 * order, ROW's own topic skipped) whose hot files collide with ROW's (hotCollision, on hotPaths
 * where the list has them), or null. The pick's one hot-file check: its start, its lookahead
 * and its reasons all read this.
 */
export function hotHold(row: PickRow, running: PickRow[]): { topic: string; file: string } | null {
  for (const o of running) {
    if (o.topic === row.topic) continue;
    const file = hotCollision(row.hotPaths ?? row.hot, o.hotPaths ?? o.hot);
    if (file) return { topic: o.topic, file };
  }
  return null;
}

/**
 * Whether `row` is parked (RISA-1268): nothing open or waiting, and at least one item blocked
 * (waiting on another item). It has work ahead that can't start: it is never started, planned,
 * counted toward the lookahead, or offered as done (rules 4 and 6).
 */
export function parkedRow(row: PickRow): boolean {
  return (row.open ?? row.waiting ?? 0) === 0 && (row.waiting ?? 0) === 0 && (row.blocked ?? 0) > 0;
}

/**
 * Whether `row` is spent (RISA-1040): planned, not standing, no prd/<topic>
 * worktree, and no unfinished items: none triaged and none claimed (RISA-1166:
 * a worktree removed with its items in progress leaves them to restart). Its
 * work all landed but its row stayed `planned`: it is never started and fills
 * no lookahead (rules 4 and 6).
 */
export function spentRow(row: PickRow, worktrees: PickWorktree[] = []): boolean {
  if (row.state !== "planned" || (row.flags ?? []).includes("standing")) return false;
  if (parkedRow(row)) return false;
  if ((row.open ?? row.waiting ?? 0) !== 0) return false;
  return !worktrees.some((w) => {
    const k = worktreeKind(w.branch);
    return k?.kind === "prd" && k.topic === row.topic;
  });
}

/**
 * The asks that hold a topic (the pick's questionOf; land-idle.ts's too): questions that
 * await an answer (a defaulted one has its answer), less one marked `blocks: no`, a card filed
 * unwaited (asks.ts holdsTopic) and the keep-alive's own. The dispatcher's own holds whatever its
 * mark: let through, the pick would file it again each tick.
 */
export const openQuestions = <A extends { kind?: string; session?: string | null }>(asks: A[]): A[] =>
  asks.filter((a) => {
    const ask = a as unknown as Ask;
    return a.session === DISPATCH_SESSION ? awaitsAnswer(ask) : a.session !== KEEP_SESSION && holdsTopic(ask);
  });

/** Whether question ID still awaits its answer in ASKS, whatever its mark. */
export const stillAsked = (asks: { id?: string }[], id: string): boolean =>
  asks.some((a) => a.id === id && awaitsAnswer(a as Ask));

/** The topics running in FACTS: a prd/ worktree's, or a row whose state is `running`. */
export function runningTopics(facts: PickFacts): Set<string> {
  return new Set([
    ...(facts.worktrees ?? []).flatMap((w) => {
      const k = worktreeKind(w.branch);
      return k?.kind === "prd" ? [k.topic] : [];
    }),
    ...(facts.rows ?? []).filter((r) => r.state === "running").map((r) => r.topic),
  ]);
}

/**
 * The topics of a prd/ worktree in FACTS whose session was ended idle (RISA-5240): down, holding no lane. Their
 * hot files stay theirs: the worktree still has the edits.
 */
export function downTopics(facts: Pick<PickFacts, "worktrees" | "sessions">): Set<string> {
  const down = new Set((facts.sessions ?? []).filter(downIdle).map((s) => s.name));
  return new Set(
    (facts.worktrees ?? []).flatMap((w) => {
      const k = worktreeKind(w.branch);
      return k?.kind === "prd" && down.has(`prd-${k.topic}`) ? [k.topic] : [];
    }),
  );
}

/**
 * The topics ROW waits on (its `after`) that can still land: each with a row in ROWS, not standing, held, done or
 * LANDED (rule 8's guard). The end of a session and the pick both ask it (RISA-5570), so what one rests on the other
 * brings back. One UNREAD, landed or not (RISA-5617), is still waited on. A start's own rule is stricter (pick-start.ts unmet): a topic waited on that never lands holds it.
 */
export function awaited(
  row: Pick<PickRow, "after">,
  rows: Pick<PickRow, "topic" | "state" | "flags">[],
  landed: PickFacts["landed"],
  unread?: LandedUnread["topics"],
): string[] {
  return (row.after ?? []).filter((topic) => {
    const other = rows.find((r) => r.topic === topic);
    if (!other || other.state === "hold") return false;
    if (entryOf(unread, topic)) return !(other.flags ?? []).some((f) => f === "standing" || f === "hold");
    if (other.state === "done" || entryOf(landed, topic)) return false;
    return !(other.flags ?? []).some((f) => f === "standing" || f === "hold" || f === "done");
  });
}

/**
 * The running topics other than TOPIC holding a live hot file (RISA-2150): a waiting item of
 * TOPIC that touches one is left, and a run of it with nothing else parks (parkedBlock).
 */
export function hotKeepers(facts: PickFacts, topic: string): string[] {
  const running = runningTopics(facts);
  return (facts.rows ?? [])
    .filter((r) => r.topic !== topic && running.has(r.topic) && liveHot(r.hotPaths ?? r.hot).some(Boolean))
    .map((r) => r.topic);
}
