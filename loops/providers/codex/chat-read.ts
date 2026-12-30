// Reading a launch's conversation file (chat-file.ts) for the courier's publisher: `entries` and `said` of what is
// asked of a program's files (../transcripts.ts). An entry's id is its turn's and its item's together.
import { createHash } from "node:crypto";
import { rmSync, statSync } from "node:fs";
import { HEAD_BYTES, clean, linesAfter } from "../log-lines.ts";
import { saidHash } from "../said.ts";
import type { LaunchLog, LogEntries, LogEntry, SaidAsk } from "../transcripts.ts";
import { dropLost, lostBeside } from "./chat-lost.ts";
import { LATE_LINE, codexChatFile, isCodexChatFile, messageIdOf, type ChatLine } from "./files.ts";

/** LINE's message, or null where it can't be read as one. */
function messageIn(line: string): ChatLine | null {
  let v: Partial<ChatLine> | null;
  try {
    v = JSON.parse(line);
  } catch {
    // fallback: the caller tells it as unreadable, or passes it over
    return null;
  }
  const words = [v?.thread, v?.turn, v?.item, v?.text].every((w) => typeof w === "string");
  return words && (v?.role === "user" || v?.role === "assistant") ? (v as ChatLine) : null;
}

/** Whether LINE is no message but says that the conversation began before its file (chat-file.ts LATE_LINE). */
const isLate = (line: string) => line.trim() === LATE_LINE;

/** Whether FILE has its conversation from the start: its first line says where it doesn't, and one cut off tells nothing. */
export function isWhole(file: string): boolean {
  const { turns } = linesAfter(file, { maxBytes: 1, tail: true }, (line) => [
    !isLate(line) && !!messageIn(line),
  ]);
  return turns[0] ?? true;
}

const idOf = ({ turn, item }: ChatLine) => `${turn}/${item}`;

function entriesOf(line: string): LogEntry[] {
  if (isLate(line)) return [];
  const m = messageIn(line);
  if (!m) {
    const id = createHash("sha256").update(line).digest("hex");
    return [{ id, block: 0, role: "unreadable", text: "", at: null }];
  }
  const text = clean(m.text);
  if (!text.trim()) return [];
  // What Risa handed over is no word of the user's: phone mail is told by its mark, the rest is passed over.
  const role = m.role === "user" && m.client ? "hook" : m.role;
  return [{ id: idOf(m), block: 0, role, text, at: Number.isNaN(Date.parse(m.at)) ? null : m.at }];
}

/** A file's size; one that isn't there, as none of it could be written, has nothing in it. */
const sizeOf = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? 0;

/** FILE's entries after byte FROM, of its whole lines, and with TAIL of a last one cut off. Throws when it can't be read. */
export function entriesAfter(
  file: string,
  opts: { from?: number; maxBytes?: number; tail?: boolean } = {},
): LogEntries {
  const size = sizeOf(file);
  const { turns, end } = linesAfter(file, opts, entriesOf);
  return { entries: turns, end, size };
}

/**
 * The last agent message of the turn asked for (null: the file's last) before END that has the hash and isn't settled;
 * where the ask's STOP names one message, that one alone.
 */
export function saidIn(file: string, { hash, turn, settled, end, stop }: SaidAsk): string | null {
  const size = sizeOf(file);
  if (!end || !size) return null;
  const read = linesAfter(file, { maxBytes: Math.min(end, size), tail: true }, (line) => {
    const m = messageIn(line);
    return m ? [m] : [];
  });
  // It reads on to a first line's end: that line is past END.
  if (read.end > end) return null;
  const messages = read.turns;
  const wanted = turn ?? messages.at(-1)?.turn;
  const found = messages.findLast(
    (m) =>
      m.role === "assistant" &&
      m.turn === wanted &&
      (stop === undefined || stop === messageIdOf(m.thread, m.turn, m.item)) &&
      saidHash(m.text) === hash &&
      !settled.includes(idOf(m)),
  );
  return found ? idOf(found) : null;
}

/** Removes the conversation file FILE, with what was left beside it; nothing for any other file, or for one that is gone. */
export function discard(file: string): void {
  if (!isCodexChatFile(file)) return;
  dropLost(file);
  rmSync(file, { force: true });
}

/** The conversation file of NAME's launch LAUNCHID in FILES and the thread it is of, by what it holds or was left beside it; null: nothing yet. */
export function launchLog(files: string, name: string, launchId: string): LaunchLog | null {
  const transcript = codexChatFile(files, name, launchId);
  const { turns } = linesAfter(transcript, { maxBytes: HEAD_BYTES }, (line): string[] => {
    const m = messageIn(line);
    return m ? [m.thread] : [];
  });
  const conversation = turns[0] ?? lostBeside(transcript)[0]?.conversation;
  return conversation ? { conversation, transcript } : null;
}
