// When a topic whose session was ended idle (RISA-5240, RISA-5242), or ended itself at rest (RISA-5225, RISA-5570),
// comes back (the mark is sessions' idle-end.ts): on what it waited for, or on work it didn't have. Never at once: ended with nothing it waited
// on, it would start, sit idle and be ended again for as long as nobody looks. Pure.
import type { IdleEnd } from "../sessions/door.ts";
import { entryOf } from "./pick-facts.ts";
import { awaited, stillAsked } from "./pick-holds.ts";
import type { PickFacts } from "./pick-facts.ts";
import type { PickView } from "./pick-view.ts";

/**
 * Why TOPIC, ended as END says, comes back now, or null. Its question's answer and its wait's end bring it back
 * whatever it has waiting, and so does a message sent to it since; a wait past its hold that never ended doesn't, nor does one that can't be read. A new
 * item does, one the topic can start: under the wave minimum only with claimed or unlanded work beside it.
 * One that ended itself comes back too on the last topic it waited on, and on a slice worktree that wasn't there,
 * its work finished, at that end (RISA-6259).
 */
export function comeback(
  topic: string,
  end: IdleEnd,
  facts: PickFacts,
  {
    rows,
    byTopic,
    asks,
    short,
    slicesOf,
    inFlight,
  }: Pick<PickView, "rows" | "byTopic" | "asks" | "short" | "slicesOf" | "inFlight">,
): string | null {
  if (end.question && facts.asks && !asks.some((a) => a.id === end.question))
    return `${end.question} is answered`;
  // Read from every ask, not the ones that hold the topic: one marked `blocks: no` is waited on as well.
  const { asks: all } = facts;
  const answered = all && end.questions?.find((id) => !stillAsked(all, id));
  if (answered) return `${answered} is answered`;
  const ended = (end.waits ?? []).find((id) => {
    const wait = facts.laneWaits?.find((w) => w.id === id);
    // A record that is there and can't be read is no end of its wait.
    return facts.laneWaits && !facts.unreadWaits?.includes(id) && (!wait || wait.timed);
  });
  if (ended) return `its wait ${ended} ended`;
  const word = entryOf(facts.words, topic);
  if (word) return `it was sent ${word}`;
  const go = entryOf(facts.waveGo, topic);
  // A go is written to the second, and so is a `self` mark: one in the mark's own second came after its look.
  const since = go ? Date.parse(go.at) - Date.parse(end.at) : Number.NaN;
  if (since > 0 || (end.self && since === 0)) return "a wave go since";
  const begun = slicesOf(topic).some((name) => !end.slices?.includes(name));
  if (end.self && (begun || facts.unlanded?.includes(topic))) return "a slice of it is in flight";
  const row = byTopic.get(topic);
  // No row of its own: the backlog wasn't read, and nothing it waits on is known to have ended.
  if (row && end.after?.length) {
    const left = awaited(row, rows, facts.landed, facts.landedUnread?.topics);
    if (!end.after.some((t) => left.includes(t))) return `it waits on ${end.after.join(" and ")} no longer`;
  }
  const had = new Set(end.items);
  const fresh = (row?.waitingIds ?? []).filter((id) => !had.has(id) && !facts.waited?.[id]);
  if (!row || !fresh.length) return null;
  const claimed = (row.open ?? 0) > (row.waiting ?? 0);
  return !short(row) || claimed || inFlight(topic) ? `new work (${fresh.join(", ")})` : null;
}
