// The conversation file of a launch (realtime-chat-codex, RISA-5633): each finished message of the thread, one JSON
// line (files.ts ChatLine) with what tells one from another: its turn, its item's id, and the id a text was handed
// over with. chat-read.ts reads it for the courier's publisher. The turns file beside it stays as it is: an older
// scan reads that one.
//
// A line that can't be written is kept and tried again each second, in order, for KEEP_MS, then given up for good:
// written later, it might come after it was told as missing. An agent's message is told (UNSAVED) at its first failed
// write, not once given up: the driver may be killed before then. A note of it is left beside the file as well
// (chat-lost.ts), as no companion may be up to hear it. Whoever hears it or reads that looks for the message in the file
// first, after longer than it is tried here (the publisher's SETTLE_MS). Of a text handed over it is told whether its
// line got in the file (SAVED), which is where the hub learns that it was seen.
import { appendFileSync, closeSync, existsSync, openSync } from "node:fs";
import { saidHash } from "../said.ts";
import { noteLost } from "./chat-lost.ts";
import { LATE_LINE, messageIdOf, tornEnd, type ChatLine } from "./files.ts";
import type { ItemCompletedNotification } from "./rpc.ts";
import { messageOf } from "./turns.ts";

/** How long a line that can't be written is tried again: less than the publisher waits for an answer (SETTLE_MS). */
export const KEEP_MS = 5_000;
const RETRY_MS = 1_000;
/** How long before a line's time is up its last try is made. */
const LAST_MS = 100;

/** An agent's message the file may never get: its turn, its id (files.ts messageIdOf), the hash of what it said (said.ts). */
export type Unsaved = { turnId: string; id: string; said: string; at: number };

export interface ChatFile {
  /** Keeps P's message; any other item is none. */
  completed(p: ItemCompletedNotification): void;
  /** Tries what is kept once more. */
  close(): void;
}

/**
 * The writer of FILE, which it makes at once: a reader never meets a missing one. RESUMED: its thread had begun before,
 * so a file that isn't there any more is begun with the word that it lacks the start (LATE_LINE).
 */
export function chatFileOf({
  file,
  resumed,
  log,
  unsaved,
  saved,
}: {
  file: string;
  resumed: boolean;
  log: (event: string, data?: Record<string, unknown>) => void;
  unsaved: (u: Unsaved) => void;
  /** The text handed over under CLIENT is IN the file, or never will be. */
  saved: (client: string, isIn: boolean) => void;
}): ChatFile {
  type Kept = { line: ChatLine; since: number; told?: true };
  const kept: Kept[] = [];
  let timer: NodeJS.Timeout | null = null;
  let failed = false;
  let head = resumed && !existsSync(file) ? `${LATE_LINE}\n` : "";

  const late = (k: Kept) => Date.now() - k.since >= KEEP_MS;
  /** Appends K's line, unless its time is up by then: false. A last line a former write left torn is ended first: it costs itself alone. */
  const append = (k?: Kept): boolean => {
    const fd = openSync(file, "a+");
    try {
      const text = `${tornEnd(fd)}${k ? `${JSON.stringify(k.line)}\n` : ""}`;
      // Asked last: whatever came before may have taken long.
      if (k && late(k)) return false;
      if (head || text) appendFileSync(fd, head + text);
      head = "";
      return true;
    } finally {
      closeSync(fd);
    }
  };
  const settled = ({ role, client }: ChatLine, isIn: boolean) => {
    if (role === "user" && client) saved(client, isIn);
  };
  const giveUp = (k: Kept) => {
    const { line } = k;
    tell(k);
    log("message not saved", { turnId: line.turn, item: line.item, role: line.role });
    settled(line, false);
  };
  /** The notes of lost answers that couldn't be left either: tried until they are, as they come too late at no time. */
  let notes: { conversation: string; lost: Unsaved }[] = [];
  let noting: NodeJS.Timeout | null = null;
  const leaveNotes = () => {
    notes = notes.filter(({ conversation, lost }) => {
      try {
        noteLost(file, conversation, lost);
        return false;
      } catch (e) {
        // fallback: tried again; a companion that is up has its word
        if (!noting) log("lost answer not noted", { id: lost.id, error: (e as Error).message });
        return true;
      }
    });
    if (noting) clearTimeout(noting);
    noting = notes.length ? setTimeout(leaveNotes, RETRY_MS) : null;
  };
  /** Tells the answer K, once. */
  const tell = (k: Kept) => {
    const { line, since } = k;
    if (k.told || line.role !== "assistant" || !line.text.trim()) return;
    k.told = true;
    const id = messageIdOf(line.thread, line.turn, line.item);
    const lost: Unsaved = { turnId: line.turn, id, said: saidHash(line.text), at: since };
    notes.push({ conversation: line.thread, lost });
    unsaved(lost);
  };
  /** Writes what is kept, oldest first, as far as it goes; a line whose time is up is given up, never written. */
  const write = () => {
    try {
      for (let k = kept[0]; k; k = kept[0]) {
        const written = !late(k) && append(k);
        kept.shift();
        if (written) settled(k.line, true);
        else giveUp(k);
      }
      failed = false;
    } catch (e) {
      // fallback: tried again, and given up past KEEP_MS
      if (!failed) log("conversation file not written", { file, error: (e as Error).message });
      failed = true;
    }
  };
  const later = () => {
    if (timer || !kept[0]) return;
    // Tried a last time just before the oldest line's time is up, then given up as it is.
    const left = kept[0].since + KEEP_MS - Date.now();
    const wait = left > LAST_MS ? Math.min(RETRY_MS, left - LAST_MS) : Math.max(left, 0);
    timer = setTimeout(() => {
      timer = null;
      write();
      later();
    }, wait);
  };

  try {
    append();
  } catch (e) {
    // fallback: the first message's write makes it, or it is told as unsaved
    log("conversation file not made", { file, error: (e as Error).message });
  }
  return {
    completed({ threadId, turnId, item }) {
      const message = messageOf(item);
      if (!message) return;
      const { clientId = null } = item as { clientId?: string | null };
      const line = { thread: threadId, turn: turnId, item: item.id, client: clientId, ...message };
      kept.push({ line: { ...line, at: new Date().toISOString() }, since: Date.now() });
      // One waits: this one comes after it.
      if (!timer) write();
      kept.forEach(tell);
      if (notes.length && !noting) leaveNotes();
      later();
    },
    close() {
      if (timer) clearTimeout(timer);
      timer = null;
      write();
      for (const k of kept.splice(0)) giveUp(k);
      if (notes.length) leaveNotes();
      if (noting) clearTimeout(noting);
    },
  };
}
