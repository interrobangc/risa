// What landing tells the line it queues in (RISA-4798): who may ask for a hot place, and the words
// of the coordinator's note when an entry overstays or drops out. Alone here, with no import but
// types, since the hub's operations (loops/store/hub-ops.ts) load it on every call.
import type { LineNote, QueueEntry } from "../queueing/door.ts";

/** Who may send an entry to the front. */
export const HOT_BY = ["user", "coordinator"];

const holderName = (e: QueueEntry) => `${e.machine}${e.session ? ` (${e.session})` : ""}`;

const REASON: Record<string, string> = {
  kept:
    "is past the cap as head and has not begun its merge: it stays head until the holder " +
    "leaves, or until its lease lapses once the holder is gone",
  expired: "stopped renewing while merging and was dropped: main may be half landed",
  merging: "is past the cap as head and still merging",
};

/** The coordinator's note for a sweep's note, cut to MAX characters. */
export function noteText({ entry, why, next, max }: LineNote & { max: number }) {
  const line =
    `landing queue: ${entry.project}'s ${entry.branch} (${entry.kind ?? "land"}) on ${holderName(entry)} ` +
    `${REASON[why] ?? why}` +
    (why === "expired" ? `; head now: ${next && next.id !== entry.id ? next.branch : "none"}` : "");
  return line.length > max ? `${line.slice(0, Math.max(0, max - 1))}…` : line;
}
