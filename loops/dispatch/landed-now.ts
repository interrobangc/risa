// The topics that landed whole, as the tick judges them (cut from facts.ts, RISA-5225): the pick's landed guard, and
// a session that ends itself while its topic waits on another. It loads on any config, a broken one too.
import { branchKinds } from "../config/config.ts";
import {
  blockedOf,
  inProgressOf,
  itemsLeft,
  itemsOf,
  landedTopics,
  triagedOf,
  workItemsLeft,
} from "../landing/door.ts";
import type { LandedUnread } from "../scheduling/door.ts";
import type { TopicItems } from "./topic-items.ts";

type Row = { topic: string; state: string; flags?: string[] };
type Tree = { branch: string };

/** The topic a worktree is the PRD worktree of, or null. */
export const topicOn = (w: Tree) => branchKinds().nameOf(w.branch, "prd");

/** The landed guard's candidates (scheduling/pick.ts, rule 8): a planned row, or a prd/ worktree's topic. */
const landable = (rows: Row[], worktrees: Tree[]) => [
  ...new Set([
    ...rows.filter((r) => r.state === "planned" && !r.flags?.includes("standing")).map((r) => r.topic),
    ...worktrees.flatMap((w) => {
      const t = topicOn(w);
      return t && !t.includes("/") ? [t] : [];
    }),
  ]),
];

/**
 * The landed topics (rule 8's guard) less any with an item truly left (RISA-1248): merged is
 * not finished, so such a topic's orchestrator is reopened, not left for finish to remove.
 * Finish's rule (landing/landed-items.ts workItemsLeft, RISA-1308): a landed topic has no slice left
 * (landedTopics), so its in-progress items are rm's close-out sweep's, not left, and its blocked
 * ones wait with the topic closed (RISA-1268): its dead orchestrator isn't reopened. Its triaged
 * ones too, as rm's work-left reads them (RISA-2504): rm parks such a topic, and a guard that
 * counted them left started it again on every tick (RISA-4080). Only planned, non-standing rows
 * are candidates (a standing row's triaged items are its work).
 * An unreadable item list keeps the topic landed, as before. ITEMS reads a topic's items.
 */
export function withItemsLanded(
  main: string,
  landed: Record<string, { sha: string }>,
  items: (topic: string) => { id: string; status: string }[] | null = (t) => itemsOf(main, t),
) {
  return Object.fromEntries(
    Object.entries(landed).filter(([t]) => {
      const list = items(t);
      return (
        !list ||
        !workItemsLeft(itemsLeft(list), inProgressOf(list), [], blockedOf(list), triagedOf(list)).length
      );
    }),
  );
}

/**
 * The topics of MAIN that landed whole; only those of ONLY where it is given. ITEMS reads a topic's items. With BOUNDS
 * a topic git gives no answer on is told as unread, every topic asked about where it is what they all rest on.
 */
export function landedNow(
  main: string,
  {
    rows,
    worktrees,
    items,
    only,
    bounds,
  }: {
    rows: Row[];
    worktrees: Tree[];
    items?: TopicItems;
    only?: string[];
    bounds?: {
      ms: number;
      topicMs: number;
      asks: (topics: string[]) => void;
      unread: (why: string, topics: string[], all: boolean) => void;
    };
  },
): Record<string, { sha: string }> {
  const topics = landable(rows, worktrees).filter((t) => !only || only.includes(t));
  bounds?.asks(topics);
  const each = bounds && {
    ...bounds,
    unread: (why: string, topic?: string) => bounds.unread(why, topic ? [topic] : topics, !topic),
  };
  return withItemsLanded(main, landedTopics(main, topics, undefined, { rows, items, bounds: each }), items);
}

/**
 * Notes in SEEN that git gave no answer on TOPICS, and WHY: ALL where a read they all rest on failed, else each for a
 * cause of its own, which it then keeps this tick (RISA-5695).
 */
export function noteUnread(seen: LandedUnread, why: string, topics: string[], all: boolean) {
  const own = (seen.own ??= []);
  if (all) seen.all = why;
  for (const t of topics) {
    if (all && own.includes(t)) continue;
    if (!all) own.push(t);
    seen.topics[t] = why;
  }
}
