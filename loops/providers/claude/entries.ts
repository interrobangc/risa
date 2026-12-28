// Reading a Claude Code log for the courier's publisher: every text of the conversation under the id the program gave
// it, what a hook added and what was typed while the agent was busy among them, and a line that can't be read as that.
// turnsAfter (turns.ts) stays beside it, as its callers count a turn by its place: neither may take on the other's rules.
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { clean, linesAfter } from "../log-lines.ts";
import { saidHash } from "../said.ts";
import type { LogEntries, LogEntry, SaidAsk } from "../transcripts.ts";
import { keptText, keptValue, textBlocksOf } from "./turns.ts";

const NEWLINE = 0x0a;
/** The events whose added text is saved in the form read here, seen on Claude Code 2.1.358. */
const HOOK_EVENTS = ["UserPromptSubmit", "PostToolUse", "PostToolUseFailure", "Stop"];

type Text = Pick<LogEntry, "block" | "role" | "text">;

/** The texts of an attachment line that belong to the conversation: a prompt typed while busy, and a hook's. */
function attached(a: any): Text[] {
  if (a?.type === "queued_command" && a.commandMode === "prompt" && a.origin?.kind === "human")
    return textBlocksOf(a.prompt, true).map((b) => ({ ...b, role: "user" as const }));
  if (a?.type === "hook_additional_context" && HOOK_EVENTS.includes(a.hookEvent) && Array.isArray(a.content))
    return a.content.flatMap((text: unknown, block: number) =>
      typeof text === "string" ? [{ block, role: "hook" as const, text }] : [],
    );
  return [];
}

/** The texts of VALUE, a line parsed, that are kept. */
function textsIn(value: any): Text[] {
  if (value?.type === "attachment")
    return value.isSidechain ? [] : attached(value.attachment).filter(({ text }) => text.trim());
  const kept = keptValue(value);
  // Claude's own summary of a conversation it compacted is saved as the user's.
  if (!kept || kept.isCompactSummary) return [];
  return textBlocksOf(kept.message?.content, kept.type === "user")
    .map((b) => ({ ...b, role: kept.type, text: clean(b.text).trim() }))
    .filter(({ text }) => keptText(kept, text));
}

const unreadable = (line: string, at: string | null = null): LogEntry[] => [
  { id: createHash("sha256").update(line).digest("hex"), block: 0, role: "unreadable", text: "", at },
];

function entriesOf(line: string): LogEntry[] {
  let value: any;
  try {
    value = JSON.parse(line);
  } catch {
    // fallback: a whole line that isn't JSON is told as one that can't be read
    return unreadable(line);
  }
  const texts = textsIn(value);
  if (!texts.length) return [];
  const at = Number.isNaN(Date.parse(value.timestamp)) ? null : value.timestamp;
  if (typeof value.uuid !== "string" || !value.uuid) return unreadable(line, at);
  return texts.map((t) => ({ id: value.uuid, ...t, text: clean(t.text), at }));
}

/** FILE's entries after byte FROM, of its whole lines alone, and with TAIL of a last one cut off. Throws when it can't be read. */
export function entriesAfter(
  file: string,
  opts: { from?: number; maxBytes?: number; tail?: boolean } = {},
): LogEntries {
  const { size } = statSync(file);
  const { turns, end } = linesAfter(file, opts, entriesOf);
  return { entries: turns, end, size };
}

/** How much of a log's end is read first for an answer; it doubles until its turn's first line is in it. */
const SAID_BYTES = 256 * 1024;

/** One message of a turn: its texts, and whether it calls a tool. */
type Message = { id: string; texts: string[]; works: boolean };

/** What LINES hold of turn TURN: its messages, and whether its first line is surely among them. */
function turnIn(lines: any[], turn: string | null): { messages: Message[]; begun: boolean } {
  const promptOf = (v: any) =>
    v.type === "user" && typeof v.promptId === "string" ? (v.promptId as string) : null;
  const wanted = turn ?? lines.map(promptOf).findLast((p) => p !== null) ?? null;
  const first = lines.findIndex((v) => promptOf(v) !== null && promptOf(v) === wanted);
  if (first < 0) return { messages: [], begun: false };
  const begun = lines.slice(0, first).some((v) => promptOf(v) !== null);
  const messages: Message[] = [];
  for (const v of lines.slice(first)) {
    const prompt = promptOf(v);
    if (prompt !== null && prompt !== wanted) break;
    if (v.type !== "assistant" || typeof v.message?.id !== "string") continue;
    let message = messages.find((m) => m.id === v.message.id);
    if (!message) messages.push((message = { id: v.message.id, texts: [], works: false }));
    message.texts.push(...textBlocksOf(v.message.content, false).map(({ text }) => text));
    if (Array.isArray(v.message.content))
      message.works ||= v.message.content.some((b: any) => b?.type === "tool_use");
  }
  return { messages, begun };
}

/** The whole lines in BUFFER, parsed, but for a subagent's; CUT: its first one may be torn. */
function linesIn(buffer: ReturnType<typeof Buffer.alloc>, cut: boolean): any[] {
  return buffer
    .subarray(cut ? buffer.indexOf(NEWLINE) + 1 : 0)
    .toString("utf8")
    .split("\n")
    .flatMap((line: string) => {
      try {
        const v = JSON.parse(line);
        return v && typeof v === "object" && !v.isSidechain ? [v] : [];
      } catch {
        // fallback: a blank or a torn line holds no message
        return [];
      }
    });
}

/**
 * The first message of the turn that ended a run of work, isn't settled yet, and says what HASH does, in its last
 * text or in all of them together. A message that calls a tool ends none. Only what is before END is looked at.
 */
export function saidIn(file: string, { hash, turn, settled, end }: SaidAsk): string | null {
  const fd = openSync(file, "r");
  try {
    const size = Math.min(fstatSync(fd).size, end);
    for (let want = SAID_BYTES; ; want *= 2) {
      const n = Math.min(want, size);
      const buffer = Buffer.alloc(n);
      const got = readSync(fd, buffer, 0, n, size - n);
      const { messages, begun } = turnIn(linesIn(buffer.subarray(0, got), n < size), turn);
      if (!begun && n < size) continue;
      const found = messages.find(
        (m) =>
          !m.works &&
          m.texts.length > 0 &&
          !settled.includes(m.id) &&
          [m.texts.at(-1) as string, m.texts.join("")].some((text) => saidHash(text) === hash),
      );
      return found?.id ?? null;
    }
  } finally {
    closeSync(fd);
  }
}
