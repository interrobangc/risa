// What a Claude Code log says of a subagent's run, and of the shell commands refused in it.
import type { AgentRun, Refused } from "../transcripts.ts";
import { textOf } from "./usage.ts";

/** TEXT's entries, unreadable lines and the API request records (`api-request…`: copies of messages sent) skipped. */
const entriesOf = (text: string): any[] =>
  text.split("\n").flatMap((line): any[] => {
    if (!line.trim()) return [];
    try {
      const v = JSON.parse(line);
      return v && typeof v === "object" && !String(v.type ?? "").startsWith("api-request") ? [v] : [];
    } catch {
      // fallback: a torn or foreign line is skipped
      return [];
    }
  });

const blocksOf = (e: any): any[] => (Array.isArray(e.message?.content) ? e.message.content : []);

/** What the agent's Reads of the paths its PROMPT names gave it, in order. */
function briefsOf(entries: any[], prompt: string): string[] {
  const reads = new Set<string>();
  const out: string[] = [];
  for (const e of entries) {
    if (e.message?.role === "assistant") {
      for (const b of blocksOf(e)) {
        const path = b?.type === "tool_use" && b.name === "Read" ? b.input?.file_path : null;
        if (typeof path === "string" && path && prompt.includes(path) && typeof b.id === "string")
          reads.add(b.id);
      }
      continue;
    }
    for (const b of blocksOf(e))
      if (b?.type === "tool_result" && reads.has(b.tool_use_id)) out.push(textOf(b.content));
  }
  return out;
}

/** The message of its SubagentHandback call when that ended the run: one followed by more work, a resumed agent's, is stale. */
function handedBackOf(assistant: any[]): string | null {
  for (let i = assistant.length - 1; i >= 0; i--) {
    const call = [...blocksOf(assistant[i])]
      .reverse()
      .find(
        (b: any) =>
          b?.type === "tool_use" && b.name === "SubagentHandback" && typeof b.input?.message === "string",
      );
    if (!call) continue;
    const after = assistant
      .slice(i + 1)
      .some(
        (e) => textOf(e.message.content).trim() !== "" || blocksOf(e).some((b) => b?.type === "tool_use"),
      );
    return after ? null : call.input.message;
  }
  return null;
}

/** The background task a tool result's text starts, or null. */
const startedTask = (t: string) =>
  /^Command running in background with ID: ([\w-]+)/.exec(t)?.[1] ??
  /^Command was moved to the background \(ID: ([\w-]+)\)/.exec(t)?.[1] ??
  /^Monitor started \(task ([\w-]+)/.exec(t)?.[1] ??
  /^Async agent launched[\s\S]*?\bagentId: ([\w-]+)/.exec(t)?.[1] ??
  null;

/**
 * The background work still out at the end (RISA-1411): the ids of each background command,
 * Monitor or async agent a tool result started with no task notification since that ends it
 * (`<task-id>…</task-id>` with a `<status>`, in a user message or a queued command's attachment)
 * and no TaskStop of it.
 */
function waitingOf(entries: any[]): string[] {
  const out = new Set<string>();
  for (const e of entries) {
    const role = e.message?.role ?? (e.type === "attachment" ? "user" : e.type);
    const content = e.message?.content;
    const blocks = blocksOf(e);
    if (role === "assistant") {
      for (const b of blocks)
        if (b?.type === "tool_use" && b.name === "TaskStop") {
          const id = b.input?.task_id ?? b.input?.shell_id;
          if (typeof id === "string") out.delete(id);
        }
      continue;
    }
    if (role !== "user") continue;
    for (const b of blocks)
      if (b?.type === "tool_result") {
        const id = startedTask(textOf(b.content));
        if (id) out.add(id);
      }
    // A notification: a user message of its own (a string or text blocks), never a tool
    // result, or a queued command's attachment.
    const said = typeof e.attachment?.prompt === "string" ? e.attachment.prompt : textOf(content);
    for (const m of said.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
      const id = /<task-id>([\w-]+)<\/task-id>/.exec(m[1])?.[1];
      const status = /<status>\s*([\w-]+)\s*<\/status>/.exec(m[1])?.[1];
      if (id && status && status !== "running") out.delete(id);
    }
  }
  return [...out];
}

/** A subagent's run from its log's TEXT. */
export function agentRunOf(text: string): AgentRun {
  const entries = entriesOf(text);
  const assistant = entries.filter((e) => e.message?.role === "assistant");
  const prompt = textOf(
    entries.find((e) => e.type === "user" || e.message?.role === "user")?.message?.content,
  );
  return {
    prompt,
    briefs: briefsOf(entries, prompt),
    handedBack: handedBackOf(assistant),
    lastText: assistant.map((e) => textOf(e.message.content)).findLast((t) => t.trim()) ?? null,
    waiting: waitingOf(entries),
  };
}

// A refused call's result, as Claude Code words it (an older log has no other mark).
const DENIAL_TEXT =
  /^(?:Error: )?(?:Permission (?:for this (?:action|command)|to use \S+) (?:was|has been) denied|The user doesn't want to proceed with this tool use|Claude requested permissions to )/;

/** Whether a tool result (its line's RECORD and its BLOCK) is a refusal: the auto mode classifier's, a permission rule's or the user's. */
function isDenial(record: any, block: any): boolean {
  if (record.toolDenialKind) return true;
  if (record.permissionDecision?.decision === "reject") return true;
  const content =
    typeof block.content === "string"
      ? block.content
      : Array.isArray(block.content)
        ? block.content
            .map((c: { text?: unknown } | null) => (typeof c?.text === "string" ? c.text : ""))
            .join("\n")
        : "";
  return block.is_error === true && DENIAL_TEXT.test(content);
}

/** The shell commands refused in TEXT that WANTED keeps, in order, each with its refusal's time (else its call's). */
export function refusedIn(
  text: string,
  { wanted, hint }: { wanted: (command: string) => boolean; hint: string },
): Refused[] {
  const calls = new Map<string, Refused>();
  const out: Refused[] = [];
  const seen = new Set<string>();
  if (!text.includes(hint)) return out;
  for (const line of text.split("\n")) {
    // Only lines that could hold such a call or its result are parsed.
    if (!line.includes('"tool_use') || (!calls.size && !line.includes(hint))) continue;
    let record: any;
    try {
      record = JSON.parse(line);
    } catch {
      // fallback: a torn line in a log still being written
      continue;
    }
    for (const block of blocksOf(record ?? {})) {
      if (block?.type === "tool_use" && block.name === "Bash") {
        const command = String(block.input?.command ?? "");
        if (wanted(command)) calls.set(block.id, { id: block.id, time: record.timestamp ?? "", command });
      } else if (
        block?.type === "tool_result" &&
        calls.has(block.tool_use_id) &&
        !seen.has(block.tool_use_id)
      ) {
        seen.add(block.tool_use_id);
        if (!isDenial(record, block)) continue;
        const call = calls.get(block.tool_use_id) as Refused;
        out.push({ ...call, time: record.timestamp || call.time });
      }
    }
  }
  return out;
}
