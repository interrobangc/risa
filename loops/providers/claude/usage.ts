// What a Claude Code log says of its use: one reply a message id, its tokens apart, and the shell
// commands it ran. Claude Code writes a reply over several lines, one a content block.
import { readFileSync } from "node:fs";
import { headOf } from "../log-lines.ts";
import type { Reply, UsageLog } from "../transcripts.ts";

const count = (v: unknown) => (typeof v === "number" && v > 0 ? v : 0);

/** One reply's usage as tokens; a cache write not split by how long it is kept counts as 5-minute, Claude Code's default. */
function tokensOf(usage: any) {
  const split = usage.cache_creation;
  const cacheWrite = count(usage.cache_creation_input_tokens);
  return {
    input: count(usage.input_tokens),
    output: count(usage.output_tokens),
    cacheRead: count(usage.cache_read_input_tokens),
    cacheWrite,
    cacheWrite5m: split ? count(split.ephemeral_5m_input_tokens) : cacheWrite,
    cacheWrite1h: count(split?.ephemeral_1h_input_tokens),
  };
}

/** A message's shell commands, as [block id, command]. */
const shellCalls = (content: unknown) =>
  Array.isArray(content)
    ? content
        .filter((b) => b?.type === "tool_use" && b.name === "Bash" && typeof b.input?.command === "string")
        .map((b, i): [string, string] => [String(b.id ?? i), b.input.command as string])
    : [];

/** The text of a message's content: a string, or its text blocks joined. */
export const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .filter((b) => b?.type === "text" && typeof b.text === "string")
          .map((b) => b.text)
          .join("\n")
      : "";

/**
 * A log's TEXT as its replies: the last line of a message wins, and they are listed by it. Claude
 * Code's own <synthetic> replies aren't billed and are left out. FILE names a reply with no id.
 */
export function usageOf(text: string, file: string): UsageLog {
  const byId = new Map<string, Omit<Reply, "commands">>();
  /** By reply, its shell commands by call. */
  const commands = new Map<string, Map<string, string>>();
  const begun = new Map<string, number>();
  let malformed = 0;
  let prompt = "";
  let start = "";
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let entry: any;
    try {
      entry = JSON.parse(line);
    } catch {
      // fallback: a torn line is counted, not read
      malformed++;
      return;
    }
    if (!entry || typeof entry !== "object") {
      malformed++;
      return;
    }
    const at = Date.parse(entry.timestamp);
    if (!start && Number.isFinite(at)) start = new Date(at).toISOString();
    if (!prompt && entry.type === "user") prompt = textOf(entry.message?.content);
    const msg = entry.message;
    if (entry.type !== "assistant" || !msg?.usage || typeof msg.model !== "string") return;
    if (msg.model.startsWith("<")) return;
    const id = String(msg.id ?? entry.requestId ?? `${file}:${i + 1}`);
    if (!begun.has(id)) begun.set(id, begun.size);
    const calls = shellCalls(msg.content);
    if (calls.length) {
      const of = commands.get(id) ?? new Map<string, string>();
      commands.set(id, of);
      for (const [callId, command] of calls) of.set(callId, command);
    }
    byId.delete(id); // re-inserted: the order is each message's last line
    byId.set(id, {
      id,
      model: msg.model,
      ...tokensOf(msg.usage),
      at: Number.isFinite(at) ? new Date(at).toISOString() : null,
      begun: begun.get(id) as number,
    });
  });
  const replies = [...byId.values()].map((r) => ({
    ...r,
    commands: [...(commands.get(r.id)?.values() ?? [])],
  }));
  return { replies, malformed, prompt, start };
}

/** A log's first prompt and start, from its head; the whole file only when its head holds no prompt. */
export function openingOf(log: string) {
  const head = headOf(log);
  let got = usageOf(head.text, log);
  if (!got.prompt && !head.whole) got = usageOf(readFileSync(log, "utf8"), log);
  return { prompt: got.prompt, start: got.start };
}
