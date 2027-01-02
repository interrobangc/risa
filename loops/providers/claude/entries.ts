// Reading a Claude Code log for the courier's publisher: every text of the conversation under the id the program gave
// it, what a hook added and what was typed while the agent was busy among them, and a line that can't be read as that.
// turnsAfter (turns.ts) stays beside it, as its callers count a turn by its place: neither may take on the other's rules.
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { clean, linesAfter } from "../log-lines.ts";
import { saidHash } from "../said.ts";
import type { LogEntries, LogEntry, SaidAsk, SentFiles } from "../transcripts.ts";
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

/** The entries of LINE, which VALUE was parsed from. */
function entriesOf(line: string, value: any): LogEntry[] {
  const texts = textsIn(value);
  if (!texts.length) return [];
  const at = Number.isNaN(Date.parse(value.timestamp)) ? null : value.timestamp;
  if (typeof value.uuid !== "string" || !value.uuid) return unreadable(line, at);
  return texts.map((t) => ({ id: value.uuid, ...t, text: clean(t.text), at }));
}

/** The tool whose files are the user's to see, and what its result holds, seen on Claude Code 2.1.358. */
const SEND_TOOL = "SendUserFile";
type Call = Pick<SentFiles, "entry" | "at" | "caption">;

/** The tool calls in VALUE, a line parsed, by their ids: null for another tool's. A copy of a call, on a line with no id, is none. */
function callsIn(value: any): [string, Call | null][] {
  if (value?.type !== "assistant" || value.isSidechain || typeof value.uuid !== "string" || !value.uuid)
    return [];
  const { uuid: entry, timestamp: at } = value;
  const blocks: any[] = Array.isArray(value.message?.content) ? value.message.content : [];
  return blocks.flatMap((b): [string, Call | null][] => {
    if (b?.type !== "tool_use" || typeof b.id !== "string") return [];
    if (b.name !== SEND_TOOL || Number.isNaN(Date.parse(at))) return [[b.id, null]];
    const caption = typeof b.input?.caption === "string" ? clean(b.input.caption) : "";
    return [[b.id, { entry, at, caption: caption.trim() ? caption : null }]];
  });
}

/** The files VALUE, a line parsed, says were sent, and the id of the call it answers; null: it says so of none. */
function resultIn(value: any): { call: string; files: SentFiles["files"] } | null {
  const attachments = value?.type === "user" && !value.isSidechain && value.toolUseResult?.attachments;
  if (!Array.isArray(attachments) || !Array.isArray(value.message?.content)) return null;
  const block = value.message.content.find((b: any) => b?.type === "tool_result");
  if (!block || block.is_error || typeof block.tool_use_id !== "string") return null;
  const files = attachments
    .filter((a) => typeof a?.path === "string" && a.path)
    .map((a) => ({
      path: a.path as string,
      size: Number.isSafeInteger(a.size) ? (a.size as number) : null,
      sha256: typeof a.content_sha256 === "string" ? a.content_sha256.toLowerCase() : null,
    }));
  return files.length ? { call: block.tool_use_id, files } : null;
}

/** The call ID in FILE before byte END, looked for from there back; null: it is another tool's, or isn't there. */
function callBefore(file: string, id: string, end: number): Call | null {
  for (const { lines } of linesBack(file, end, id))
    for (const value of lines) for (const [its, call] of callsIn(value)) if (its === id) return call;
  return null;
}

/** FILE's entries after byte FROM, of its whole lines alone, and with TAIL of a last one cut off. Throws when it can't be read. */
export function entriesAfter(
  file: string,
  opts: { from?: number; maxBytes?: number; tail?: boolean } = {},
): LogEntries {
  const { size } = statSync(file);
  const calls = new Map<string, Call | null>();
  const sent: SentFiles[] = [];
  const { turns, end } = linesAfter(file, opts, (line) => {
    let value: any;
    try {
      value = JSON.parse(line);
    } catch {
      // fallback: a whole line that isn't JSON is told as one that can't be read
      return unreadable(line);
    }
    for (const [id, call] of callsIn(value)) calls.set(id, call);
    const result = resultIn(value);
    if (result) {
      // A call and its result mostly come in two reads.
      const { call: id, files } = result;
      const call = calls.has(id) ? calls.get(id) : callBefore(file, id, opts.from ?? 0);
      if (call) sent.push({ ...call, files });
    }
    return entriesOf(line, value);
  });
  return { entries: turns, end, size, ...(sent.length ? { sent } : {}) };
}

/** How much of a log is read back first for what is before its end; it doubles until that is found. */
const BACK_BYTES = 256 * 1024;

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

/** The whole lines in BUFFER that hold the text HAVING, parsed, but for a subagent's; CUT: its first one may be torn. */
function linesIn(buffer: ReturnType<typeof Buffer.alloc>, cut: boolean, having: string): any[] {
  return buffer
    .subarray(cut ? buffer.indexOf(NEWLINE) + 1 : 0)
    .toString("utf8")
    .split("\n")
    .flatMap((line: string) => {
      if (!line.includes(having)) return [];
      try {
        const v = JSON.parse(line);
        return v && typeof v === "object" && !v.isSidechain ? [v] : [];
      } catch {
        // fallback: a blank or a torn line holds no message
        return [];
      }
    });
}

/** FILE's lines before byte END that hold HAVING, from ever further back, for as long as they are asked for; ALL: that is its start. */
function* linesBack(file: string, end: number, having = ""): Generator<{ lines: any[]; all: boolean }> {
  const fd = openSync(file, "r");
  try {
    const size = Math.min(fstatSync(fd).size, end);
    for (let want = BACK_BYTES, all = false; !all; want *= 2) {
      const n = Math.min(want, size);
      all = n === size;
      const buffer = Buffer.alloc(n);
      const got = readSync(fd, buffer, 0, n, size - n);
      yield { lines: linesIn(buffer.subarray(0, got), !all, having), all };
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * The first message of the turn that ended a run of work, isn't settled yet, and says what HASH does, in its last
 * text or in all of them together. A message that calls a tool ends none. Only what is before END is looked at.
 */
export function saidIn(file: string, { hash, turn, settled, end }: SaidAsk): string | null {
  for (const { lines, all } of linesBack(file, end)) {
    const { messages, begun } = turnIn(lines, turn);
    if (!begun && !all) continue;
    const found = messages.find(
      (m) =>
        !m.works &&
        m.texts.length > 0 &&
        !settled.includes(m.id) &&
        [m.texts.at(-1) as string, m.texts.join("")].some((text) => saidHash(text) === hash),
    );
    return found?.id ?? null;
  }
  return null;
}
