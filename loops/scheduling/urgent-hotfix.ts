// The urgent topic's items and the urgent hotfixes' lanes. Pure: the dispatcher's facts in. One waiting item
// starts the topic in its own lane; the dispatcher never opens a hotfix for one (RISA-6003, which reversed
// RISA-1659). An urgent hotfix is one the coordinator or the user opened.
//
//   - urgentWaiting(facts): the urgent items waiting: triaged ones, and an in-progress one a
//     hotfix claimed (its note `Hotfix hotfix-<name> opened by <who>`, prd.sh hotfix --item)
//     whose worktree is gone: a stranded claim counts as waiting again.
//   - strandedClaims(facts): those stranded claims alone; the pick counts them startable for a
//     planned urgent row, whose waiting count has only triaged items (RISA-2175).
//   - hotfixLanes(facts): the live hotfix-urgent-* worktrees whose session opened: with
//     urgentItems given, only one an in-progress or done item's claim names (the claim follows
//     the open), so a failed open's worktree holds no lane (RISA-1739). A done item's hotfix keeps its lane until `risa rm` removes its worktree (the
//     checklist marks the item done first, RISA-1746); a done item never waits nor strands. The
//     pick counts each as a running urgent session, in the lanes and in the fixes share.

import { topicOfName } from "../roles/door.ts";
import { URGENT_TOPIC } from "./caps.ts";

/** What an urgent hotfix's name opens with (urgent-<n>). */
const URGENT_HOTFIX = "urgent-";

/**
 * An urgent item, triaged, in progress or done (a done one only with a hotfix's claim), with its
 * notes (backlog show).
 */
export type UrgentItem = { id: string; status: string; notes?: string };
export type UrgentFacts = {
  rows?: { topic: string; state: string; waitingIds?: string[] }[];
  worktrees?: { name: string; branch: string }[];
  /** None given, the urgent row's waitingIds stand for the waiting ones. */
  urgentItems?: UrgentItem[];
};

/** The hotfixes an item's notes say claimed it (prd.sh hotfix --item's note). */
export const claimedBy = (notes = "") =>
  [...notes.matchAll(/Hotfix hotfix-([a-z0-9-]+) opened by /g)].map((m) => m[1]);

const liveNames = (facts: UrgentFacts) => new Set((facts.worktrees ?? []).map((w) => w.name));

/** The ids of the urgent items waiting, stranded claims included. */
export function urgentWaiting(facts: UrgentFacts): string[] {
  if (!facts.urgentItems)
    return [...((facts.rows ?? []).find((r) => r.topic === URGENT_TOPIC)?.waitingIds ?? [])];
  const isStranded = strandedTest(facts);
  return facts.urgentItems.filter((i) => i.status === "triaged" || isStranded(i)).map((i) => i.id);
}

/**
 * The ids of the stranded claims (urgentWaiting's in-progress ones): none without urgentItems.
 */
export function strandedClaims(facts: UrgentFacts): string[] {
  const isStranded = strandedTest(facts);
  return (facts.urgentItems ?? []).filter(isStranded).map((i) => i.id);
}

/** Whether an item is a stranded claim: in progress, and every hotfix that claimed it gone. */
const strandedTest = (facts: UrgentFacts) => {
  const live = liveNames(facts);
  return (i: UrgentItem) => {
    if (i.status !== "in-progress") return false;
    const by = claimedBy(i.notes);
    return by.length > 0 && by.every((n) => !live.has(`hotfix-${n}`));
  };
};

/** The live hotfix-urgent-* worktrees' names, opened ones only. */
export function hotfixLanes(facts: UrgentFacts): string[] {
  const names = (facts.worktrees ?? [])
    .map((w) => w.name)
    .filter((n) => topicOfName(n, "hotfix")?.startsWith(URGENT_HOTFIX));
  if (!facts.urgentItems) return names;
  const opened = new Set(
    facts.urgentItems
      .filter((i) => i.status === "in-progress" || i.status === "done")
      .flatMap((i) => claimedBy(i.notes).map((n) => `hotfix-${n}`)),
  );
  return names.filter((n) => opened.has(n));
}
