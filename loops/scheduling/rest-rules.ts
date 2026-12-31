// Whether a topic whose session ends itself is at rest (RISA-5225, RISA-5570): what it waits for by name, or that
// nothing is in hand. Asked once, by the end itself (commands/rest-facts.ts gathers the facts); the pick reads only
// the mark it leaves (pick-comeback.ts). Pure.

/** What one end found of its topic, each fact read once. */
export type RestFacts = {
  /** what couldn't be read, in words: any of it, and the topic isn't at rest */
  unread: string[];
  /** the session's undone messages, by id */
  words: string[];
  /** a go given since the session started */
  go: boolean;
  /** its slices still being worked on */
  slices: string[];
  /** its slices handed off and at rest, not merged yet */
  handed: string[];
  /** its slices merged, their worktrees still there */
  merged: string[];
  /** its open questions, by id */
  questions: string[];
  /** its live declared waits: `named` with the two names, `over` past its time */
  waits: { id: string; named?: boolean; over?: boolean }[];
  /** the topics it waits on that can still land (pick-holds.ts awaited) */
  after: string[];
  /** a file not committed, a plan not saved, a commit not landed */
  edits: boolean;
  unsaved: boolean;
  unlanded: boolean;
};

/** At rest, with what it waits for by name (none: nothing is in hand) and the slices finished there; or why not. */
export type Rest =
  { questions?: string[]; waits?: string[]; after?: string[]; slices?: string[] } | { why: string };

/**
 * Whether the topic of FACTS is at rest. What needs a session now comes first, then what it waits for by name,
 * whatever is in hand (that stays in its worktree), then what is in hand. A claimed item is nothing in hand: its work
 * may have landed. A bare wait is no reason, and isn't named, so the coordinator still hears of a topic that waits
 * on nothing else.
 */
export function restOf(facts: RestFacts): Rest {
  if (facts.unread.length) return { why: `${facts.unread.join("; ")} can't be read` };
  if (facts.words.length) return { why: `it has a message to answer (${facts.words.join(", ")})` };
  if (facts.go) return { why: "it was given a go since it started" };
  if (facts.slices.length) return { why: `a slice is in flight (${facts.slices.join(", ")})` };
  const waits = facts.waits.filter((w) => w.named && !w.over).map((w) => w.id);
  const { questions, after } = facts;
  // The pick counts any other slice's worktree as work begun since (pick-comeback.ts).
  const finished = [...facts.handed, ...facts.merged];
  const slices = finished.length ? { slices: finished } : {};
  if (questions.length || waits.length || after.length)
    return {
      ...(questions.length ? { questions } : {}),
      ...(waits.length ? { waits } : {}),
      ...(after.length ? { after } : {}),
      ...slices,
    };
  if (facts.handed.length) return { why: `a slice's work isn't merged (${facts.handed.join(", ")})` };
  if (facts.edits) return { why: "a file isn't committed" };
  if (facts.unsaved) return { why: "its plan isn't saved" };
  if (facts.unlanded) return { why: "a commit isn't landed" };
  return slices;
}
