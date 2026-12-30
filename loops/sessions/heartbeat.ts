// The heartbeat: what each agent of a recorded session is doing, from the
// context hook (the session settings file runs `context.ts hook` on PreToolUse,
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
// lastEnd, stoppedAt, running, transcript, promptAt, typedAt, busyAt, waitingAt, background,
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
//   typedAt    the last prompt a person typed in the session's own tab: promptAt but for an answered poll and the
//              run's first prompt, which is what it was started with; or null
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
// The hook input is read by the host layer (providers/door.ts hookInput): the event, the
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
import { updateRecord } from "../shared/update-record.ts";
import { hookInput } from "../providers/door.ts";
import { appendEvent, holds, makeEvent, runLogPath } from "../landing/run-log.ts";
import { applyHeartbeat, heartbeatEvent, nameOk } from "./heartbeat-event.ts";
import { writeRecord } from "./record.ts";
import { kindOfName } from "../roles/door.ts";

/** The heartbeats' folder, beside the records'. */
export const HEARTBEAT_FOLDER = ".heartbeat";

export const heartbeatDirOf = (sessionsDir: string): string => join(dirname(sessionsDir), HEARTBEAT_FOLDER);

/**
 * The session's pid for a hook INPUT, by the rule above, or null when the hook isn't
 * the recorded session's. Pure. RECORD: the session's record, or null; INPUT: the hook's
 * input, raw or parsed.
 */
export function sessionPidFor(env: NodeJS.ProcessEnv, record: any, input: unknown): number | null {
  if (!record || typeof record !== "object") return null;
  const pid = Number(record.pid);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (env.RISA_SESSION_PID) return Number(env.RISA_SESSION_PID) === pid ? pid : null;
  if (record.headless !== true && record.headless !== "true") return null;
  const id = hookInput(input)?.sessionId;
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
 */
export function claudeTag(
  record: any,
  name: string,
  input: unknown,
): { sessionKind: string; name: string; id: string; transcript: string } | null {
  if (!record || typeof record !== "object" || !TAGGED.has(record.kind)) return null;
  const c = hookInput(input);
  if (!c || c.agent || !c.sessionId || !c.transcript) return null;
  if (c.sessionId === record.claudeTagged) return null;
  const sessionKind = record.kind === "backlog" ? (kindOfName(name) ?? record.kind) : record.kind;
  return { sessionKind, name, id: c.sessionId, transcript: c.transcript };
}

/**
 * Tags the live session's Claude id (claudeTag), for a hook whose pid sessionPidFor
 * gave: appends the event, then stores `claudeTagged` while the record is still PID's.
 * Returns whether it stored. Never throws.
 */
export function tagClaude(input: unknown, env: NodeJS.ProcessEnv, record: any, pid: number): boolean {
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
        const err = e as any;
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
 * anything unreadable (the caller swallows it). SESSION: the live session's record.
 */
export function recordHeartbeat(
  input: any,
  env: NodeJS.ProcessEnv,
  now: number,
  session: { pid: number } | null,
): boolean {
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
  updateRecord(file, (current: any) => {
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
 */
function stopAgent(file: string, pid: number, now: number): void {
  let peek: any;
  try {
    peek = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    const err = e as any;
    if (err?.code !== "ENOENT") console.error(`heartbeat: reading ${file} failed: ${err?.message}`);
    return;
  }
  if (peek?.pid !== pid) return;
  updateRecord(file, (current: any) =>
    current?.pid === pid
      ? { ...current, stoppedAt: new Date(now).toISOString(), running: {}, waitingAt: null }
      : current,
  );
}

/**
 * A subagent's event on its session's own record (FILE, while it is PID's): a waiting
 * notify sets waitingAt, anything else clears it. Writes only when that changes it.
 */
function sessionWaiting(file: string, pid: number, waiting: boolean, now: number): void {
  let peek: any;
  try {
    peek = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    const err = e as any;
    if (err?.code !== "ENOENT") console.error(`heartbeat: reading ${file} failed: ${err?.message}`);
    return;
  }
  if (peek?.pid !== pid || (!waiting && !peek.waitingAt)) return;
  updateRecord(file, (current: any) =>
    current?.pid === pid ? { ...current, waitingAt: waiting ? new Date(now).toISOString() : null } : current,
  );
}

/**
 * The newest promptAt among SESSIONS' own records whose pid is that session's (the
 * caller names the live ones: liveness.ts isLive), or null.
 */
export function lastPrompt(heartbeatDir: string, sessions: { name: string; pid: number }[]): string | null {
  const pids = new Map(sessions.map((s) => [s.name, Number(s.pid)]));
  let best: string | null = null;
  let bestMs = -Infinity;
  for (const r of readHeartbeats(heartbeatDir, (s, pid) => pids.get(s) === pid, {
    sessions: (s) => pids.has(s),
  })) {
    if (r.agent || typeof r.promptAt !== "string") continue;
    const ms = Date.parse(r.promptAt);
    if (!Number.isNaN(ms) && ms > bestMs) [best, bestMs] = [r.promptAt, ms];
  }
  return best;
}

/**
 * Every heartbeat record of every session (each with `session` and `agent`), the
 * stale ones too; `live(session, pid)` filters. `sessions(name)`, when given, picks the
 * session folders read at all: a folder it refuses is never opened (a reader that needs
 * only a few sessions skips the thousands of records of ended ones, RISA-4066).
 */
export function readHeartbeats(
  heartbeatDir: string,
  live: (session: string, pid: number) => boolean = () => true,
  { sessions: only }: { sessions?: (name: string) => boolean } = {},
): any[] {
  const out: any[] = [];
  let sessions: { name: string }[];
  try {
    sessions = readdirSync(heartbeatDir, { withFileTypes: true }).filter((d: any) => d.isDirectory());
  } catch (e) {
    const err = e as any;
    if (err?.code !== "ENOENT") console.error(`heartbeat: listing ${heartbeatDir} failed: ${err?.message}`);
    return out;
  }
  for (const s of sessions) {
    if (only && !only(s.name)) continue;
    let files: string[];
    try {
      files = readdirSync(join(heartbeatDir, s.name)).filter((f: string) => f.endsWith(".json"));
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
