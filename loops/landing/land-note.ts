// What landing tells the line it queues in (RISA-4798): what an entry may be, who may ask for a hot
// place, and the words of the coordinator's note when an entry overstays or drops out. Alone here, importing
// only queueing's door, since the hub's operations (loops/store/hub-ops.ts) load both on every call.
import { holderName } from "../queueing/door.ts";
import type { LineNote } from "../queueing/door.ts";

/** The longest coordinator note's text, which the hub's notes.add (loops/store/hub-ops.ts) holds every note to. */
export const NOTE_MAX = 500;

/** Who may send an entry to the front. */
export const HOT_BY = ["user", "coordinator"];
/** What an entry may be; the first when it doesn't say. */
export const LINE_KINDS = ["land", "ship"];
/** What the line is told of its entries, wherever it is kept. */
export const LINE_RULES = { hotBy: HOT_BY, kinds: LINE_KINDS };

const REASON: Record<string, string> = {
  kept:
    "is past the cap as head and has not begun its merge: it stays head until the holder " +
    "leaves, or until its lease lapses once the holder is gone",
  expired: "stopped renewing while merging and was dropped: main may be half landed",
  merging: "is past the cap as head and still merging",
};

/** A ship's entry begins at once and is held for the whole ship, so its words differ (RISA-4851). */
const SHIP_REASON: Record<string, string> = {
  expired: "stopped renewing and was dropped: its ship died, or this machine slept; see the ship's record",
  merging: "has held the line past the cap: landings wait until its ship ends",
};

/** The coordinator's note for a sweep's note, cut to MAX characters. */
export function noteText({ entry, why, next, max }: LineNote & { max: number }) {
  const line =
    `landing queue: ${entry.project}'s ${entry.branch} (${entry.kind ?? "land"}) on ${holderName(entry)} ` +
    `${(entry.kind === "ship" && SHIP_REASON[why]) || (REASON[why] ?? why)}` +
    (why === "expired" ? `; head now: ${next && next.id !== entry.id ? next.branch : "none"}` : "");
  return line.length > max ? `${line.slice(0, Math.max(0, max - 1))}…` : line;
}
