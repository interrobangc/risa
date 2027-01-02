// What one hook event does to a heartbeat record (heartbeat.ts keeps the files, and says what each field is).
import { dirname } from "node:path";
import { driverWrote, hookInput } from "../providers/door.ts";
import { NOTE_OPENINGS, promptMark } from "./prompt-mark.ts";

/** What a hook input stands for (heartbeatEvent). */
export type HeartbeatEvent = {
  type: "start" | "end" | "stop" | "prompt" | "wake" | "notify";
  agent: string | null;
  agentType: string | null;
  tool: string | null;
  id: string | null;
  command: string | null;
  worktrees: string[];
  cwdWorktree: string | null;
  transcript: string | null;
  prompted: boolean;
  background: boolean;
  failed: boolean;
  taskId: string | null;
  launched: boolean;
  agentCall: { label: string | null; type: string | null; model: string | null } | null;
  closes: { toolUseIds: string[]; taskIds: string[] };
  stopTask: string | null;
};

/** The most unfinished calls a record keeps (an end the hook missed must not pile up). */
const MAX_RUNNING = 20;
const COMMAND_CHARS = 200;
/** A command that waits is kept whole: only its end says whether something is chained after the wait (RISA-5333). */
const WAITS = /\s--wait\b|\bwait\s+any\b/;
const cut = (command: string): string => (WAITS.test(command) ? command : command.slice(0, COMMAND_CHARS));

/** A prompt no person typed: a task notification (a background job's or command's
 * wake-up), another session's message, tagged or plain after its opening line (RISA-6272), an agent's, or another system tag. */
const NOT_TYPED =
  /^\s*(?:Another Claude session sent a message:|<(?:task-notification|cross-session-message|agent-message|system-reminder|[a-z]+(?:-[a-z]+)+)\b)/;

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

/** The tags a task notification names, each occurrence (one wake may carry several). */
const tagsIn = (text: string, tag: string): string[] =>
  [...text.matchAll(new RegExp(`<${tag}>\\s*([^<\\s]+)\\s*</${tag}>`, "g"))].map((m) => m[1]);

/** Whether a tool input's run_in_background is set (the host may send it as a string). */
const inBackground = (toolInput: any): boolean =>
  toolInput?.run_in_background === true || toolInput?.run_in_background === "true";

/** The text of a tool response: a string, or the text of its content blocks. */
function responseText(response: unknown): string {
  if (typeof response === "string") return response;
  const blocks = Array.isArray(response) ? response : (response as any)?.content;
  if (typeof blocks === "string") return blocks;
  if (!Array.isArray(blocks)) return "";
  return blocks
    .map((b: any) => (typeof b === "string" ? b : typeof b?.text === "string" ? b.text : ""))
    .join("\n");
}

/** The task id a background launch's response names (a Bash's backgroundTaskId, an
 * Agent's agentId, or an `agentId: <id>` line in its text), or null. */
function taskIdOf(response: unknown): string | null {
  if (!response) return null;
  const r = response as any;
  const id = typeof response === "object" ? (r.backgroundTaskId ?? r.agentId ?? r.taskId) : null;
  if (typeof id === "string" && id) return id;
  return /\bagentId:\s*([\w-]+)/.exec(responseText(response))?.[1] ?? null;
}

/** Whether an Agent call's response says it launched async (RISA-1392: a host may run
 * every agent async with no run_in_background input): a status naming async, a launch
 * or the background, or a text saying it launched; never a finished one. */
function launchedAsync(response: unknown): boolean {
  if (!response) return false;
  const status = typeof response === "object" ? (response as any).status : null;
  if (typeof status === "string") {
    if (/async|launch|background/i.test(status)) return true;
    if (/complete|fail|error|done|finish/i.test(status)) return false;
  }
  return /\blaunched\b/i.test(responseText(response));
}

/** Whether a Notification of KIND waits on the user: a permission prompt or a dialog
 * (elicitation_dialog, …), never idle_prompt or auth_success. Pure. */
export const waitsOnUser = (kind: unknown): boolean =>
  typeof kind === "string" && (kind === "permission_prompt" || /(?:^|_)dialog$/.test(kind));

/** Whether RUNNING (a record's unfinished calls) holds an AskUserQuestion. Pure. */
const asking = (running: Record<string, { tool?: string }>): boolean =>
  Object.values(running).some((c) => c?.tool === "AskUserQuestion");

/**
 * Whether a UserPromptSubmit's PROMPT is one a person typed: no wake's, a driver's own among them, no mail note Risa put in while a turn ran
 * (bare then, with no opening line of the program's), nor the one the session was opened with, whose mark
 * (promptMark) is OPENED WITH. Pure.
 */
export const typedPrompt = (prompt: unknown, openedWith?: unknown): prompt is string =>
  typeof prompt === "string" &&
  prompt.trim() !== "" &&
  !NOT_TYPED.test(prompt) &&
  !driverWrote(prompt) &&
  !Object.values(NOTE_OPENINGS).some((opening) => prompt.trimStart().startsWith(opening)) &&
  !(openedWith && promptMark(prompt) === openedWith);

/** Whether N can name a session or a worktree. */
export const nameOk = (n: string): boolean => /^[\w][\w.-]*$/.test(n);
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The worktree names under LOOPS that TEXT mentions (`<loops>/<name>`), in order. */
export function worktreesIn(text: string, loops: string): string[] {
  if (typeof text !== "string" || !loops) return [];
  const re = new RegExp(`${escape(loops.replace(/\/+$/, ""))}/([^/\\s'"\`;&|)]+)`, "g");
  return [...text.matchAll(re)].map((m) => m[1]).filter(nameOk);
}

/** The worktree a cwd is in: a name under LOOPS, "main" for the main checkout, else null. */
export function worktreeOfCwd(cwd: string, loops: string): string | null {
  if (typeof cwd !== "string" || !loops) return null;
  const [name] = worktreesIn(`${cwd}/`, loops);
  if (name) return name;
  const main = dirname(loops);
  return cwd === main || cwd.startsWith(`${main}/`) ? "main" : null;
}

/** The paths a tool call names: its file and notebook paths, a search path, a Bash command. */
function pathsOf(toolInput: any): string {
  if (!toolInput || typeof toolInput !== "object") return "";
  return ["file_path", "notebook_path", "path", "command", "cwd"]
    .map((k) => toolInput[k])
    .filter((v: unknown) => typeof v === "string")
    .join("\n");
}

/**
 * The event a hook input stands for, or null for anything else. Pure. A session's own
 * UserPromptSubmit no person typed is a wake; a Notification that waits on the user
 * (waitsOnUser) is a notify, any other Notification null. INPUT: the hook's JSON
 * input; LOOPS: the main checkout's .loops; OPENED WITH: the session's record's.
 */
export function heartbeatEvent(input: any, loops: string, openedWith?: unknown): HeartbeatEvent | null {
  if (!input || typeof input !== "object") return null;
  const c = hookInput(input);
  if (!c) return null;
  let type = (
    {
      PreToolUse: "start",
      PostToolUse: "end",
      PostToolUseFailure: "end",
      SubagentStop: "stop",
      Stop: "stop",
      UserPromptSubmit: "prompt",
      Notification: "notify",
    } as Record<string, HeartbeatEvent["type"]>
  )[String(c.event)];
  if (!type) return null;
  const rawAgent = c.agent;
  if (rawAgent && !/^[\w-]+$/.test(rawAgent)) return null;
  // A prompt is the session's own: one a person typed, else (any other text) a wake.
  if (type === "prompt" && (rawAgent || typeof c.prompt !== "string" || c.prompt.trim() === "")) return null;
  if (type === "prompt" && !typedPrompt(c.prompt, openedWith)) type = "wake";
  if (type === "notify" && !waitsOnUser(c.notificationType)) return null;
  // A session's own Stop has no agent; a SubagentStop always names one.
  if (c.event === "SubagentStop" && !rawAgent) return null;
  const toolInput: any = c.toolInput;
  const command =
    c.tool === "Bash" && typeof toolInput?.command === "string"
      ? // A line's end stays: what follows it is another command (RISA-5240).
        cut(
          toolInput.command
            .replace(/\\\n/g, " ")
            .replace(/[^\S\n]+/g, " ")
            .replace(/ ?\n\s*/g, "\n")
            .trim(),
        )
      : null;
  return {
    type,
    agent: rawAgent || null,
    agentType: c.agentType,
    tool: c.tool,
    id: c.toolUseId,
    command,
    worktrees: type === "start" || type === "end" ? worktreesIn(pathsOf(toolInput), loops) : [],
    cwdWorktree: worktreeOfCwd(c.cwd as string, loops),
    transcript: rawAgent ? null : (c.transcript ?? null),
    // The user was there: a typed prompt, or a poll the session's own call put to them answered.
    prompted: type === "prompt" || (!rawAgent && c.event === "PostToolUse" && c.tool === "AskUserQuestion"),
    // A Bash end whose response names a backgroundTaskId ran in the background too: a
    // foreground call Claude Code moved there past its timeout (RISA-2261).
    background:
      inBackground(toolInput) ||
      (type === "end" && c.tool === "Bash" && !!str(input.tool_response?.backgroundTaskId)),
    failed: c.event === "PostToolUseFailure",
    taskId: type === "end" ? taskIdOf(input.tool_response) : null,
    // An Agent call's end that says it launched async: background whatever its input said.
    launched: type === "end" && c.tool === "Agent" && launchedAsync(input.tool_response),
    agentCall:
      c.tool === "Agent"
        ? {
            label: str(toolInput?.description),
            type: str(toolInput?.subagent_type),
            model: str(toolInput?.model),
          }
        : null,
    // The background work a task notification reports done.
    closes:
      type === "wake" && /<task-notification>/.test(c.prompt as string)
        ? {
            toolUseIds: tagsIn(c.prompt as string, "tool-use-id"),
            taskIds: tagsIn(c.prompt as string, "task-id"),
          }
        : { toolUseIds: [], taskIds: [] },
    // The session's own TaskStop: the agent (or task) it stopped, by id.
    stopTask: stopTaskOf(c, rawAgent, toolInput),
  };
}

/** The id a session's own successful TaskStop names (task_id, else shell_id), or null. */
function stopTaskOf(c: any, rawAgent: string, toolInput: any): string | null {
  if (rawAgent || c.tool !== "TaskStop" || c.event !== "PostToolUse") return null;
  const id = toolInput?.task_id ?? toolInput?.shell_id;
  return typeof id === "string" && /^[\w-]+$/.test(id) ? id : null;
}

/** MAP with only its newest MAX_RUNNING entries (by `at`). Mutates and returns it. */
function capped<T extends { at: string }>(map: Record<string, T>): Record<string, T> {
  const keys = Object.keys(map).sort((a, b) => String(map[a].at).localeCompare(String(map[b].at)));
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_RUNNING))) delete map[k];
  return map;
}

/** The name SEEN counts most (the first to reach it on a tie), or null. */
const mostSeen = (seen: Record<string, number>): string | null =>
  Object.entries(seen).reduce(
    (best: [string, number] | null, e) => (!best || e[1] > best[1] ? e : best),
    null,
  )?.[0] ?? null;

/**
 * The record after EVENT. Pure. CURRENT: the record, or null.
 */
export function applyHeartbeat(
  current: any,
  event: HeartbeatEvent,
  { session, pid, now }: { session: string; pid: number; now: number },
): any {
  const at = new Date(now).toISOString();
  const base = current?.pid === pid ? current : null;
  const r: any = {
    session,
    pid,
    agent: event.agent,
    agentType: event.agentType ?? base?.agentType ?? null,
    worktree: base?.worktree ?? null,
    seen: { ...(base?.seen ?? {}) },
    firstAt: base?.firstAt ?? at,
    lastStart: base?.lastStart ?? null,
    lastEnd: base?.lastEnd ?? null,
    stoppedAt: base?.stoppedAt ?? null,
    running: { ...(base?.running ?? {}) },
    transcript: base?.transcript ?? null,
    promptAt: base?.promptAt ?? null,
    busyAt: base?.busyAt ?? null,
    waitingAt: base?.waitingAt ?? null,
    background: { ...(base?.background ?? {}) },
    subagents: { ...(base?.subagents ?? {}) },
  };
  if (event.agent) {
    for (const w of event.worktrees) r.seen[w] = (r.seen[w] ?? 0) + 1;
    r.worktree = mostSeen(r.seen);
  } else {
    r.worktree = event.cwdWorktree ?? r.worktree;
    r.transcript = event.transcript ?? r.transcript;
  }
  if (event.prompted && !event.agent) r.promptAt = at;
  // Waiting on the user until the next event of any other kind; the session's own open
  // AskUserQuestion fires a Notification too, and is a question, not a stuck prompt (RISA-2621).
  r.waitingAt = event.type === "notify" && !asking(r.running) ? at : null;
  if (event.type === "prompt" || event.type === "wake") {
    // A new turn: promptAt (a typed prompt's, above) and busyAt; no start, no stop.
    r.busyAt = at;
    const { toolUseIds, taskIds } = event.closes;
    for (const map of [r.background, r.subagents])
      for (const k of Object.keys(map))
        if (toolUseIds.includes(k) || (map[k].taskId && taskIds.includes(map[k].taskId))) delete map[k];
  } else if (event.type === "notify") {
    /* waitingAt alone */
  } else if (event.type === "start") {
    if (r.stoppedAt || !r.busyAt) r.busyAt = at;
    r.lastStart = at;
    r.stoppedAt = null;
    const key = event.id ?? `${event.tool ?? "?"}@${at}`;
    r.running[key] = { tool: event.tool, at, ...(event.command ? { command: event.command } : {}) };
    capped(r.running);
    if (event.agentCall) {
      const { label, type, model } = event.agentCall;
      r.subagents[key] = { label, type, model, at, background: event.background, taskId: null };
      capped(r.subagents);
    }
  } else if (event.type === "end") {
    r.lastEnd = at;
    // A background command started when its call did (else, its start missed, now).
    const startedAt = (event.id && r.running[event.id]?.at) || at;
    if (event.id && r.running[event.id]) delete r.running[event.id];
    else {
      // No id to match: the oldest unfinished call of the same tool ends.
      const k = Object.keys(r.running)
        .filter((k: string) => r.running[k].tool === event.tool)
        .sort((a: string, b: string) => String(r.running[a].at).localeCompare(String(r.running[b].at)))[0];
      if (k) delete r.running[k];
    }
    const sub = event.id ? r.subagents[event.id] : undefined;
    if (sub && (event.failed || !(sub.background || event.launched))) delete r.subagents[event.id as string];
    else if (sub)
      r.subagents[event.id as string] = {
        ...sub,
        background: true,
        taskId: event.taskId ?? sub.taskId ?? null,
      };
    if (event.tool === "Bash" && event.background && !event.failed && event.command) {
      r.background[event.id ?? `Bash@${at}`] = {
        command: event.command,
        at: startedAt,
        taskId: event.taskId,
      };
      capped(r.background);
    }
  } else {
    // A stop ends the turn's calls; background work outlives it.
    r.stoppedAt = at;
    r.running = {};
  }
  return r;
}
