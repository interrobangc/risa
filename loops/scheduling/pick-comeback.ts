// When a topic comes back whose session was ended idle (RISA-5240, RISA-5242; the mark is sessions'
// idle-end.ts) or, on a topic that isn't standing, ended itself (RISA-5225): on what it waited for, or on
// work it didn't have. Never at once: ended with nothing it waited on, it would start, sit idle and be
// ended again for as long as nobody looks. Pure.
import type { IdleEnd } from "../sessions/door.ts";
import { entryOf } from "./pick-facts.ts";
import { stillAsked } from "./pick-holds.ts";
import type { PickFacts } from "./pick-facts.ts";
import type { PickView } from "./pick-view.ts";

/**
 * Why TOPIC, ended idle or by itself as END says, comes back now, or null. Its question's answer and its
 * wait's end bring it back whatever it has waiting, and so does a message sent to it since; a wait past its hold that never ended doesn't, nor does one that can't be read. A new
 * item does, one the topic can start: under the wave minimum only with claimed or unlanded work beside it.
 */
export function comeback(
  topic: string,
  end: IdleEnd & { questions?: string[] },
  facts: PickFacts,
  { byTopic, asks, short, inFlight }: Pick<PickView, "byTopic" | "asks" | "short" | "inFlight">,
): string | null {
  if (end.question && facts.asks && !asks.some((a) => a.id === end.question))
    return `${end.question} is answered`;
  const answered = end.questions?.find((id) => facts.asks && !stillAsked(facts.asks, id));
  if (answered) return `${answered} is answered`;
  const ended = (end.waits ?? []).find((id) => {
    const wait = facts.laneWaits?.find((w) => w.id === id);
    return facts.laneWaits && (!wait || wait.timed);
  });
  if (ended) return `its wait ${ended} ended`;
  const word = entryOf(facts.words, topic);
  if (word) return `it was sent ${word}`;
  const go = entryOf(facts.waveGo, topic);
  if (go && Date.parse(go.at) > Date.parse(end.at)) return "a wave go since";
  const row = byTopic.get(topic);
  const had = new Set(end.items);
  const fresh = (row?.waitingIds ?? []).filter((id) => !had.has(id) && !facts.waited?.[id]);
  if (!row || !fresh.length) return null;
  const claimed = (row.open ?? 0) > (row.waiting ?? 0);
  return !short(row) || claimed || inFlight(topic) ? `new work (${fresh.join(", ")})` : null;
}
