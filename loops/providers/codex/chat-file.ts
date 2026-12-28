// The conversation file of a launch (realtime-chat-codex, RISA-5633): each finished message of the thread, one JSON
// line (files.ts ChatLine) with what tells one from another: its turn, its item's id, and the id a text was handed
// over with. chat-read.ts reads it for the courier's publisher. The turns file beside it stays as it is: an older
// scan reads that one.
//
// A line that can't be written is kept and tried again each second, in order, for KEEP_MS, then given up for good:
// written later, it might come after it was told as missing. An agent's message given up is told (UNSAVED), so its
// loss is recorded without another write here.
import { appendFileSync, closeSync, fstatSync, openSync, readSync } from "node:fs";
import { saidHash } from "../said.ts";
import { messageIdOf, type ChatLine } from "./files.ts";
import type { ItemCompletedNotification } from "./rpc.ts";
import { messageOf } from "./turns.ts";

/** How long a line that can't be written is tried again: less than the publisher waits for an answer (SETTLE_MS). */
export const KEEP_MS = 5_000;
const RETRY_MS = 1_000;
const NEWLINE = 0x0a;

/** An agent's message the file never got: its turn, its id (files.ts messageIdOf), the hash of what it said (said.ts). */
export type Unsaved = { turnId: string; id: string; said: string; at: number };

export interface ChatFile {
  /** Keeps P's message; any other item is none. */
  completed(p: ItemCompletedNotification): void;
  /** Tries what is kept once more, and tells what is left. */
  close(): void;
}

/** The writer of FILE, which it makes at once: a reader never meets a missing one. */
export function chatFileOf({
  file,
  log,
  unsaved,
}: {
  file: string;
  log: (event: string, data?: Record<string, unknown>) => void;
  unsaved: (u: Unsaved) => void;
}): ChatFile {
  const kept: { line: ChatLine; since: number }[] = [];
  let timer: NodeJS.Timeout | null = null;
  let failed = false;

  /** Appends TEXT. A last line a former write left torn is ended first: it costs itself alone. */
  const append = (text: string) => {
    const fd = openSync(file, "a+");
    try {
      const { size } = fstatSync(fd);
      const last = Buffer.alloc(1);
      const torn = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== NEWLINE;
      if (torn || text) appendFileSync(fd, `${torn ? "\n" : ""}${text}`);
    } finally {
      closeSync(fd);
    }
  };
  const giveUp = ({ line, since }: { line: ChatLine; since: number }) => {
    log("message not saved", { turnId: line.turn, item: line.item, role: line.role });
    if (line.role === "assistant" && line.text.trim())
      unsaved({
        turnId: line.turn,
        id: messageIdOf(line.thread, line.turn, line.item),
        said: saidHash(line.text),
        at: since,
      });
  };
  /** Writes what is kept, oldest first, as far as it goes. */
  const write = () => {
    try {
      while (kept[0]) {
        append(`${JSON.stringify(kept[0].line)}\n`);
        kept.shift();
      }
      failed = false;
    } catch (e) {
      // fallback: tried again, and given up past KEEP_MS
      if (!failed) log("conversation file not written", { file, error: (e as Error).message });
      failed = true;
    }
  };
  const later = () => {
    if (timer || !kept.length) return;
    timer = setTimeout(() => {
      timer = null;
      while (kept[0] && Date.now() - kept[0].since >= KEEP_MS) giveUp(kept.shift()!);
      write();
      later();
    }, RETRY_MS);
  };

  try {
    append("");
  } catch (e) {
    // fallback: the first message's write makes it, or is told as unsaved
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
      later();
    },
    close() {
      if (timer) clearTimeout(timer);
      timer = null;
      write();
      for (const k of kept.splice(0)) giveUp(k);
    },
  };
}
