// The heartbeat: what each agent of a recorded session is doing, from the
// context hook (the session settings file runs `context.mjs hook` on PreToolUse,
// PostToolUse, PostToolUseFailure, SubagentStop, Stop, UserPromptSubmit and
// Notification). Each
// tool call records its start and end, so a started, unfinished call is a running
// command; a stop records that the agent (or, on Stop, the session itself)
// finished its turn; a prompt a person typed (UserPromptSubmit), or an
// AskUserQuestion they answered (its PostToolUse), records that the user is there. Like the size watch it never blocks and never fails: any
// error is swallowed by the caller.
//
// Records, in .heartbeat beside the sessions folder (the main checkout's .loops):
//   <session>/session.json     the session itself (no agent_id): worktree from its cwd
//   <session>/<agent id>.json  one subagent of that session
// A subagent the session's TaskStop kills fires no SubagentStop (RISA-1788): the
// session's own successful PostToolUse of TaskStop (its tool_input.task_id, or
// shell_id: an agent's task id is its agent id) stops that agent's record, when one
// of the session's pid is there.
// each { session, pid, agent, agentType, worktree, seen, firstAt, lastStart,
// lastEnd, stoppedAt, running, transcript, promptAt, busyAt, waitingAt, background,
// subagents }:
//   pid        the session's pid; a record whose pid isn't the live session's is stale
//   worktree   the .loops/<name> worktree the agent works in, or null (unknown):
//              a subagent's hook input carries the session's cwd, not the agent's,
//              so it is the worktree its tool calls name most often (`seen` counts
//              them: file paths, and the paths in a Bash command)
//   running    { <tool_use_id>: { tool, at, command? } }, the calls started and
//              not yet ended (a stop clears them; at most MAX_RUNNING are kept)
//   transcript the session's transcript file (its own record only; the stuck
//              watch reads its end for an unanswered notification), or null
//   promptAt   the session's last prompt a person typed or poll they answered (its
//              own record only), or null. A prompt that is a task notification, a
//              background command's wake-up or another session's message sets none:
//              Claude Code's UserPromptSubmit input carries only the prompt's text,
//              so it goes by that (one opening with such a system tag): such a
//              prompt is a wake (it sets busyAt alone), no start and no stop.
//              lastPrompt(heartbeatDir, sessions) reads the newest of live sessions'.
//   busyAt     the start of the current turn: set by a prompt or a wake, and by a
//              start when the record is stopped (or has none yet); or null
//   waitingAt  when the agent began waiting on the user (a Notification of a
//              permission prompt or a dialog; not idle_prompt, and none while an
//              AskUserQuestion call of its own is running), or null: the next
//              start, end, stop, prompt or wake clears it. A subagent's waiting
//              Notification sets it on the session's own record too, and the
//              subagent's other events clear it there.
//   background { <tool_use_id>: { command, at, taskId } }, the Bash calls run with
//              run_in_background, or whose end's response names a backgroundTaskId (a
//              foreground call Claude Code moved to the background, RISA-2261),
//              added at the call's end (taskId: the task id its
//              response names, or null) and kept past a stop until the wake whose
//              task notification names its tool-use id or task id
//   subagents  { <tool_use_id>: { label, type, model, at, background, taskId } }, the
//              Agent calls (label: its description; type: subagent_type; model: its
//              model input, or null when it inherits), added at the call's start; a
//              foreground one ends at the call's end, a background one (its taskId
//              from the end's response) at its task notification, as background's do.
//              Background is its input's run_in_background, or its end's response
//              saying it launched async (a status naming async or a launch, or a text
//              saying "launched"; RISA-1392: a host may run every agent async).
//              Both keep at most MAX_RUNNING (the oldest go) and start empty with a
//              new pid; a failed call adds none.
//
// The hook input is read by the host layer (host.mjs claudeInput): the event, the
// agent and its type, the cwd, the tool, its input and its call's id, the prompt.
//
// Whose session a hook runs for (sessionPidFor; the heartbeat, the context watch and
// the usage reading share it): RISA_SESSION_PID when set and equal to the record's
// pid (a tab session); else, with the record marked headless (RISA-438: the daemon's
// environment carries no pid of its own), the record's pid when RISA_SESSION_ID is the
// record's launchId (the id the launcher chose; else its sessionId) and the input's
// session_id is the record's sessionId or that launchId (a copy of the conversation, or
// the daemon's other session, has another id); else none. Claude Code's --bg may not
// keep the launcher's --session-id (RISA-2577: no headless heartbeat was written).
//
// Standing, hotfix, side and recovery sessions' Claude ids (tagClaude, on every hook call
// of the live session, before its heartbeat): a backlog, inbox, coordinator, tender,
// hotfix, side or recovery record whose hook
// input carries a session_id other than the record's `claudeTagged` appends run-log
// event `session-claude` { sessionKind, name, id, transcript } (once per id) to
// RISA_RUN_LOG, else .run-log.jsonl beside the sessions folder, then stores the id
// as `claudeTagged`. A fresh start, a rotation, --continue and /clear each meet a hook
// under their new id. The event's own `kind` is the event's, so the session's kind is
// `sessionKind` (a tender or coordinator recorded as kind backlog: its name). A
// subagent's call tags nothing; a failed append leaves the record, so the next retries.
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { updateRecord } from "./context.mjs";
import { claudeInput } from "../config/host.mjs";
import { appendEvent, holds, makeEvent, runLogPath } from "../landing/run-log.mjs";
import { writeRecord } from "./sessions.mjs";

/** The most unfinished calls a record keeps (an end the hook missed must not pile up). */
const MAX_RUNNING = 20;
const COMMAND_CHARS = 200;

export const heartbeatDirOf = (/** @type {string} */ sessionsDir) => join(dirname(sessionsDir), ".heartbeat");

/** A prompt no person typed: a task notification (a background job's or command's
 * wake-up), another session's or an agent's message, or another system tag. */
const NOT_TYPED =
  /^\s*(?:Another Claude session sent a message:\s*)?<(?:task-notification|cross-session-message|agent-message|system-reminder|[a-z]+(?:-[a-z]+)+)\b/;

const str = (/** @type {unknown} */ v) => (typeof v === "string" && v.trim() !== "" ? v : null);

/** The tags a task notification names, each occurrence (one wake may carry several). */
const tagsIn = (/** @type {string} */ text, /** @type {string} */ tag) =>
  [...text.matchAll(new RegExp(`<${tag}>\\s*([^<\\s]+)\\s*</${tag}>`, "g"))].map((m) => m[1]);

/** Whether a tool input's run_in_background is set (the host may send it as a string). */
const inBackground = (/** @type {any} */ toolInput) =>
  toolInput?.run_in_background === true || toolInput?.run_in_background === "true";

/** The text of a tool response: a string, or the text of its content blocks. */
function responseText(/** @type {unknown} */ response) {
  if (typeof response === "string") return response;
  const blocks = Array.isArray(response) ? response : /** @type {any} */ (response)?.content;
  if (typeof blocks === "string") return blocks;
  if (!Array.isArray(blocks)) return "";
  return blocks
    .map((b) => (typeof b === "string" ? b : typeof b?.text === "string" ? b.text : ""))
    .join("\n");
}

/** The task id a background launch's response names (a Bash's backgroundTaskId, an
 * Agent's agentId, or an `agentId: <id>` line in its text), or null. */
function taskIdOf(/** @type {unknown} */ response) {
  if (!response) return null;
  const r = /** @type {any} */ (response);
  const id = typeof response === "object" ? (r.backgroundTaskId ?? r.agentId ?? r.taskId) : null;
  if (typeof id === "string" && id) return id;
  return /\bagentId:\s*([\w-]+)/.exec(responseText(response))?.[1] ?? null;
}

/** Whether an Agent call's response says it launched async (RISA-1392: a host may run
 * every agent async with no run_in_background input): a status naming async, a launch
 * or the background, or a text saying it launched; never a finished one. */
function launchedAsync(/** @type {unknown} */ response) {
  if (!response) return false;
  const status = typeof response === "object" ? /** @type {any} */ (response).status : null;
  if (typeof status === "string") {
    if (/async|launch|background/i.test(status)) return true;
    if (/complete|fail|error|done|finish/i.test(status)) return false;
  }
  return /\blaunched\b/i.test(responseText(response));
}

/** Whether a Notification of KIND waits on the user: a permission prompt or a dialog
 * (elicitation_dialog, …), never idle_prompt or auth_success. Pure. */
export const waitsOnUser = (/** @type {unknown} */ kind) =>
  typeof kind === "string" && (kind === "permission_prompt" || /(?:^|_)dialog$/.test(kind));

/** Whether RUNNING (a record's unfinished calls) holds an AskUserQuestion. Pure. */
const asking = (/** @type {Record<string, { tool?: string }>} */ running) =>
  Object.values(running).some((c) => c?.tool === "AskUserQuestion");

/** Whether a UserPromptSubmit's PROMPT is one a person typed. Pure. */
export const typedPrompt = (/** @type {unknown} */ prompt) =>
  typeof prompt === "string" && prompt.trim() !== "" && !NOT_TYPED.test(prompt);

const nameOk = (/** @type {string} */ n) => /^[\w][\w.-]*$/.test(n);
const escape = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The worktree names under LOOPS that TEXT mentions (`<loops>/<name>`), in order. */
export function worktreesIn(/** @type {string} */ text, /** @type {string} */ loops) {
  if (typeof text !== "string" || !loops) return [];
  const re = new RegExp(`${escape(loops.replace(/\/+$/, ""))}/([^/\\s'"\`;&|)]+)`, "g");
  return [...text.matchAll(re)].map((m) => m[1]).filter(nameOk);
}

/** The worktree a cwd is in: a name under LOOPS, "main" for the main checkout, else null. */
export function worktreeOfCwd(/** @type {string} */ cwd, /** @type {string} */ loops) {
  if (typeof cwd !== "string" || !loops) return null;
  const [name] = worktreesIn(`${cwd}/`, loops);
  if (name) return name;
  const main = dirname(loops);
  return cwd === main || cwd.startsWith(`${main}/`) ? "main" : null;
}

/** The paths a tool call names: its file and notebook paths, a search path, a Bash command. */
function pathsOf(/** @type {any} */ toolInput) {
  if (!toolInput || typeof toolInput !== "object") return "";
  return ["file_path", "notebook_path", "path", "command", "cwd"]
    .map((k) => toolInput[k])
    .filter((v) => typeof v === "string")
    .join("\n");
}

/**
 * The event a hook input stands for, or null for anything else. Pure. A session's own
 * UserPromptSubmit no person typed is a wake; a Notification that waits on the user
 * (waitsOnUser) is a notify, any other Notification null.
 * @param {any} input the hook's JSON input
 * @param {string} loops the main checkout's .loops
 * @returns {{ type: "start" | "end" | "stop" | "prompt" | "wake" | "notify", agent: string | null, agentType: string | null,
 *   tool: string | null, id: string | null, command: string | null, worktrees: string[],
 *   cwdWorktree: string | null, transcript: string | null, prompted: boolean, background: boolean,
 *   failed: boolean, taskId: string | null, launched: boolean, agentCall: { label: string | null, type: string | null, model: string | null } | null,
 *   closes: { toolUseIds: string[], taskIds: string[] }, stopTask: string | null } | null}
 */
export function heartbeatEvent(input, loops) {
  if (!input || typeof input !== "object") return null;
  const c = claudeInput(input);
  if (!c) return null;
  /** @type {"start" | "end" | "stop" | "prompt" | "wake" | "notify" | undefined} */
  let type = /** @type {any} */ (
    {
      PreToolUse: "start",
      PostToolUse: "end",
      PostToolUseFailure: "end",
      SubagentStop: "stop",
      Stop: "stop",
      UserPromptSubmit: "prompt",
      Notification: "notify",
    }[String(c.event)]
  );
  if (!type) return null;
  const rawAgent = c.agent;
  if (rawAgent && !/^[\w-]+$/.test(rawAgent)) return null;
  // A prompt is the session's own: one a person typed, else (any other text) a wake.
  if (type === "prompt" && (rawAgent || typeof c.prompt !== "string" || c.prompt.trim() === "")) return null;
  if (type === "prompt" && !typedPrompt(c.prompt)) type = "wake";
  if (type === "notify" && !waitsOnUser(c.notificationType)) return null;
  // A session's own Stop has no agent; a SubagentStop always names one.
  if (c.event === "SubagentStop" && !rawAgent) return null;
  const toolInput = /** @type {any} */ (c.toolInput);
  const command =
    c.tool === "Bash" && typeof toolInput?.command === "string"
      ? toolInput.command.replace(/\s+/g, " ").trim().slice(0, COMMAND_CHARS)
      : null;
  return {
    type,
    agent: rawAgent || null,
    agentType: c.agentType,
    tool: c.tool,
    id: c.toolUseId,
    command,
    worktrees: type === "start" || type === "end" ? worktreesIn(pathsOf(toolInput), loops) : [],
    cwdWorktree: worktreeOfCwd(/** @type {string} */ (c.cwd), loops),
    transcript: rawAgent ? null : (c.transcript ?? null),
    // The user was there: a typed prompt, or a poll the session's own call put to them answered.
    prompted: type === "prompt" || (!rawAgent && c.event === "PostToolUse" && c.tool === "AskUserQuestion"),
    // A Bash end whose response names a backgroundTaskId ran in the background too: a
    // foreground call Claude Code moved there past its timeout (RISA-2261).
    background:
      inBackground(toolInput) ||
      (type === "end" &&
        c.tool === "Bash" &&
        !!str(/** @type {any} */ (input.tool_response)?.backgroundTaskId)),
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
      type === "wake" && /<task-notification>/.test(/** @type {string} */ (c.prompt))
        ? {
            toolUseIds: tagsIn(/** @type {string} */ (c.prompt), "tool-use-id"),
            taskIds: tagsIn(/** @type {string} */ (c.prompt), "task-id"),
          }
        : { toolUseIds: [], taskIds: [] },
    // The session's own TaskStop: the agent (or task) it stopped, by id.
    stopTask: stopTaskOf(c, rawAgent, toolInput),
  };
}

/** The id a session's own successful TaskStop names (task_id, else shell_id), or null. */
function stopTaskOf(/** @type {any} */ c, /** @type {string} */ rawAgent, /** @type {any} */ toolInput) {
  if (rawAgent || c.tool !== "TaskStop" || c.event !== "PostToolUse") return null;
  const id = toolInput?.task_id ?? toolInput?.shell_id;
  return typeof id === "string" && /^[\w-]+$/.test(id) ? id : null;
}

/** MAP with only its newest MAX_RUNNING entries (by `at`). Mutates and returns it. */
function capped(/** @type {Record<string, { at: string }>} */ map) {
  const keys = Object.keys(map).sort((a, b) => String(map[a].at).localeCompare(String(map[b].at)));
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_RUNNING))) delete map[k];
  return map;
}

/** The name SEEN counts most (the first to reach it on a tie), or null. */
const mostSeen = (/** @type {Record<string, number>} */ seen) =>
  Object.entries(seen).reduce(
    (/** @type {[string, number] | null} */ best, e) => (!best || e[1] > best[1] ? e : best),
    null,
  )?.[0] ?? null;

/**
 * The record after EVENT. Pure.
 * @param {any} current the record, or null
 * @param {NonNullable<ReturnType<typeof heartbeatEvent>>} event
 * @param {{ session: string, pid: number, now: number }} facts
 */
export function applyHeartbeat(current, event, { session, pid, now }) {
  const at = new Date(now).toISOString();
  const base = current?.pid === pid ? current : null;
  /** @type {any} */
  const r = {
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
        .filter((k) => r.running[k].tool === event.tool)
        .sort((a, b) => String(r.running[a].at).localeCompare(String(r.running[b].at)))[0];
      if (k) delete r.running[k];
    }
    const sub = event.id ? r.subagents[event.id] : undefined;
    if (sub && (event.failed || !(sub.background || event.launched)))
      delete r.subagents[/** @type {string} */ (event.id)];
    else if (sub)
      r.subagents[/** @type {string} */ (event.id)] = {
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

/**
 * The session's pid for a hook INPUT, by the rule above, or null when the hook isn't
 * the recorded session's. Pure.
 * @param {NodeJS.ProcessEnv} env @param {any} record the session's record, or null
 * @param {unknown} input the hook's input, raw or parsed
 */
export function sessionPidFor(env, record, input) {
  if (!record || typeof record !== "object") return null;
  const pid = Number(record.pid);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (env.RISA_SESSION_PID) return Number(env.RISA_SESSION_PID) === pid ? pid : null;
  if (record.headless !== true && record.headless !== "true") return null;
  const id = claudeInput(input)?.sessionId;
  // The launcher's id (launchId) is the env's; Claude Code's --bg may give the session
  // another (the record's sessionId, RISA-2577). Either names it; the env must be its own.
  const own = record.launchId || record.sessionId;
  return id && env.RISA_SESSION_ID === own && (id === record.sessionId || id === own) ? pid : null;
}

/** The record kinds whose Claude ids are tagged: the standing sessions. */
const STANDING = new Set(["backlog", "inbox", "coordinator", "tender"]);

/** The record kinds claudeTag tags: the standing kinds, hotfix, side and recovery (cost-measure-4). */
const TAGGED = new Set([...STANDING, "hotfix", "side", "recovery"]);

/**
 * The `session-claude` event's fields for a hook INPUT of RECORD (named NAME), or
 * null when it tags nothing: not a tagged kind (TAGGED), a subagent's call, no session id or
 * transcript, or the id the record has already tagged. Pure.
 * @param {any} record @param {string} name @param {unknown} input
 * @returns {{ sessionKind: string, name: string, id: string, transcript: string } | null}
 */
export function claudeTag(record, name, input) {
  if (!record || typeof record !== "object" || !TAGGED.has(record.kind)) return null;
  const c = claudeInput(input);
  if (!c || c.agent || !c.sessionId || !c.transcript) return null;
  if (c.sessionId === record.claudeTagged) return null;
  const sessionKind =
    record.kind === "backlog" && (name === "tender" || name === "coordinator") ? name : record.kind;
  return { sessionKind, name, id: c.sessionId, transcript: c.transcript };
}

/**
 * Tags the live session's Claude id (claudeTag), for a hook whose pid sessionPidFor
 * gave: appends the event, then stores `claudeTagged` while the record is still PID's.
 * Returns whether it stored. Never throws.
 * @param {unknown} input @param {NodeJS.ProcessEnv} env @param {any} record @param {number} pid
 */
export function tagClaude(input, env, record, pid) {
  try {
    const name = env.RISA_SESSION_NAME;
    const sessions = env.RISA_SESSIONS_DIR;
    if (!name || !sessions) return false;
    const fields = claudeTag(record, name, input);
    if (!fields) return false;
    const log = runLogPath(env);
    if (!appendEvent(log, "session-claude", fields, { once: ["id"] })) {
      // Not written: already there (another hook's), else a failed write that stores nothing.
      let text = "";
      try {
        text = readFileSync(log, "utf8");
      } catch (e) {
        const err = /** @type {any} */ (e);
        // No log there (the write failed): nothing was stored, and a later call tries again.
        if (err?.code !== "ENOENT" && err?.code !== "ENOTDIR")
          console.error(`heartbeat: reading the run log for ${name}'s claude id failed: ${err?.message}`);
        return false;
      }
      if (!holds(text, makeEvent("session-claude", fields), ["id"])) return false;
    }
    return !!writeRecord(sessions, name, { claudeTagged: fields.id }, { ifPid: pid });
  } catch (e) {
    console.error(`heartbeat: tagging the session's claude id failed: ${String(e)}`);
    return false;
  }
}

/**
 * The hook's heartbeat write for one input. Returns whether it wrote. Throws on
 * anything unreadable (the caller swallows it).
 * @param {any} input @param {NodeJS.ProcessEnv} env @param {number} now
 * @param {{ pid: number } | null} session the live session's record
 */
export function recordHeartbeat(input, env, now, session) {
  const name = env.RISA_SESSION_NAME;
  const pid = sessionPidFor(env, session, input);
  const sessions = env.RISA_SESSIONS_DIR;
  if (!name || !pid || !sessions || !nameOk(name)) return false;
  tagClaude(input, env, session, pid);
  const event = heartbeatEvent(input, dirname(sessions));
  if (!event) return false;
  const dir = join(heartbeatDirOf(sessions), name);
  const file = join(dir, `${event.agent ?? "session"}.json`);
  mkdirSync(dir, { recursive: true });
  updateRecord(file, (current) => {
    // A new session under this name: its old agents' records go.
    if (!event.agent && current && current.pid !== pid) {
      for (const f of readdirSync(dir))
        if (f.endsWith(".json") && f !== "session.json") rmSync(join(dir, f), { force: true });
    }
    return applyHeartbeat(current, event, { session: name, pid, now });
  });
  if (event.agent) sessionWaiting(join(dir, "session.json"), pid, event.type === "notify", now);
  if (event.stopTask && event.stopTask !== "session")
    stopAgent(join(dir, `${event.stopTask}.json`), pid, now);
  return true;
}

/**
 * A TaskStop's agent (FILE, while it is PID's) stopped: stoppedAt now, nothing running,
 * not waiting. A missing or unreadable record writes nothing.
 * @param {string} file @param {number} pid @param {number} now
 */
function stopAgent(file, pid, now) {
  /** @type {any} */
  let peek;
  try {
    peek = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (err?.code !== "ENOENT") console.error(`heartbeat: reading ${file} failed: ${err?.message}`);
    return;
  }
  if (peek?.pid !== pid) return;
  updateRecord(file, (current) =>
    current?.pid === pid
      ? { ...current, stoppedAt: new Date(now).toISOString(), running: {}, waitingAt: null }
      : current,
  );
}

/**
 * A subagent's event on its session's own record (FILE, while it is PID's): a waiting
 * notify sets waitingAt, anything else clears it. Writes only when that changes it.
 * @param {string} file @param {number} pid @param {boolean} waiting @param {number} now
 */
function sessionWaiting(file, pid, waiting, now) {
  /** @type {any} */
  let peek;
  try {
    peek = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (err?.code !== "ENOENT") console.error(`heartbeat: reading ${file} failed: ${err?.message}`);
    return;
  }
  if (peek?.pid !== pid || (!waiting && !peek.waitingAt)) return;
  updateRecord(file, (current) =>
    current?.pid === pid ? { ...current, waitingAt: waiting ? new Date(now).toISOString() : null } : current,
  );
}

/**
 * The newest promptAt among SESSIONS' own records whose pid is that session's (the
 * caller names the live ones: sessions.mjs isLive), or null.
 * @param {string} heartbeatDir
 * @param {{ name: string, pid: number }[]} sessions
 * @returns {string | null}
 */
export function lastPrompt(heartbeatDir, sessions) {
  const pids = new Map(sessions.map((s) => [s.name, Number(s.pid)]));
  let best = null;
  let bestMs = -Infinity;
  for (const r of readHeartbeats(heartbeatDir, (s, pid) => pids.has(s) && pids.get(s) === pid)) {
    if (r.agent || typeof r.promptAt !== "string") continue;
    const ms = Date.parse(r.promptAt);
    if (!Number.isNaN(ms) && ms > bestMs) [best, bestMs] = [r.promptAt, ms];
  }
  return best;
}

/**
 * Every heartbeat record of every session (each with `session` and `agent`), the
 * stale ones too; `live(session, pid)` filters.
 * @param {string} heartbeatDir
 * @param {(session: string, pid: number) => boolean} [live]
 */
export function readHeartbeats(heartbeatDir, live = () => true) {
  /** @type {any[]} */
  const out = [];
  /** @type {import("node:fs").Dirent[]} */
  let sessions;
  try {
    sessions = readdirSync(heartbeatDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (err?.code !== "ENOENT") console.error(`heartbeat: listing ${heartbeatDir} failed: ${err?.message}`);
    return out;
  }
  for (const s of sessions) {
    /** @type {string[]} */
    let files;
    try {
      files = readdirSync(join(heartbeatDir, s.name)).filter((f) => f.endsWith(".json"));
    } catch {
      // fallback: the session's folder went since the listing
      continue;
    }
    for (const f of files) {
      try {
        const r = JSON.parse(readFileSync(join(heartbeatDir, s.name, f), "utf8"));
        if (r && typeof r === "object" && live(s.name, r.pid)) out.push({ ...r, session: s.name });
      } catch {
        // fallback: a record being written, or not one: skipped
      }
    }
  }
  return out;
}
