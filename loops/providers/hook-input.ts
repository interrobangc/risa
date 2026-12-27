// What a program hands a hook or a status line, in our words. One shape for every program: the
// programs here hand the same fields, and an adapter whose program hands others has its hooks'
// command put them so.
import { finite } from "../shared/finite.ts";
import { timeOf } from "../shared/time-of.ts";

/** The status line's windows: the program's key, and ours. */
const RATE_WINDOWS = [
  ["five_hour", "fiveHour"],
  ["seven_day", "sevenDay"],
  ["spend_limit", "spend"],
] as const;

export type LimitWindow = (typeof RATE_WINDOWS)[number][1];

/** One limit window: percent used, and its reset in ms (null: none said). */
export type InputWindow = {
  percent: number;
  resetsAt: number | null;
  usedUsd?: number;
  limitUsd?: number;
  period?: string;
};

/** Claude's model families, each an alias too: the one list of them (adapters/claude.ts reads it). */
export const CLAUDE_FAMILIES = ["opus", "sonnet", "haiku", "fable"];
const FAMILY = `\\b(${CLAUDE_FAMILIES.join("|")})\\b`;
/**
 * A weekly limit of one model family's alone (code.claude.com/docs/en/errors): "You've hit your Fable limit ·
 * resets 4am …", or "Fable limit reached · continuing on … uses usage credits …".
 */
const MODEL_LIMIT = new RegExp(`\\bhit your ${FAMILY} limit\\b|${FAMILY} limit reached\\b`, "i");

/** What a limit's message says after "resets", to the end of that part: "4am (America/New_York)". */
const RESETS = /\bresets\s+([^.·\n]+)/i;

/** The model family RE finds in TEXT, in lower case; null for none known here. */
const familyIn = (re: RegExp, text: string | null) => {
  const m = re.exec(text ?? "");
  return (m?.[1] ?? m?.[2])?.toLowerCase() ?? null;
};

/** The family MODEL (an alias or an id) is of, in lower case; null for one not known here. */
export const modelFamily = (model: string | null | undefined) =>
  familyIn(new RegExp(FAMILY, "i"), model ?? null);

/** One window as the input has it, or null without a percent. */
function windowOf(w: any, name: LimitWindow): InputWindow | null {
  if (!w || typeof w !== "object") return null;
  const percent = finite(w.used_percentage);
  if (percent === null) return null;
  const out: InputWindow = { percent: Math.max(0, percent), resetsAt: timeOf(w.resets_at) };
  if (name === "spend") {
    const used = finite(w.used_usd);
    const limit = finite(w.limit_usd);
    if (used !== null) out.usedUsd = used;
    if (limit !== null) out.limitUsd = limit;
    if (typeof w.period === "string") out.period = w.period;
  }
  return out;
}

/**
 * A hook's or status line's input as Claude Code hands it, in our words; null for
 * anything that isn't a JSON object. Fields it lacks are null (windows: those it has with a
 * percent, resets in ms). Pure. The shapes, confirmed against Claude Code 2.1.331:
 *   every hook   session_id, transcript_path, cwd, hook_event_name, prompt_id?; a subagent's call
 *                agent_id, agent_type, agent_transcript_path?
 *   tool hooks   tool_name, tool_input, tool_use_id
 *   UserPromptSubmit  prompt (its text only: nothing marks a task notification or
 *                another session's message apart from a typed prompt), permission_mode
 *   Notification  notification_type (permission_prompt, idle_prompt, auth_success,
 *                elicitation_dialog, …), message
 *   StopFailure  error (authentication_failed, billing_error, rate_limit, overloaded,
 *                server_error, unknown, …), error_details?: no reset time of its own,
 *                last_assistant_message?: the error's text as shown (seen on 2.1.358)
 *   status line  session_id, transcript_path, cwd, model, …, rate_limits?: { five_hour?:
 *                { used_percentage, resets_at }, seven_day?, spend_limit?: { …, used_usd?,
 *                limit_usd?, period? } }, resets_at in Unix seconds; only for a subscriber
 *                (or a gateway with a spend limit), after the first API response
 * Codex's hook input (Codex 0.177.4: its embedded *.command.input schemas and its source,
 * codex-rs/core/src/tools/hook_names.rs) has the same field names, plus turn_id and model;
 * its shell tool is already `Bash`, its command one string in tool_input.command, so a
 * Codex run's kill guard and heartbeat read it here as Claude's (codex/hooks.ts).
 * INPUT: the raw text or the parsed value.
 */
export function hookInput(input: unknown) {
  let v = input;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      // fallback: what isn't JSON is no input
      return null;
    }
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as any;
  const str = (x: unknown) => (typeof x === "string" ? x : null);
  const rl = o.rate_limits && typeof o.rate_limits === "object" ? o.rate_limits : null;
  const windows: Partial<Record<LimitWindow, InputWindow>> = {};
  for (const [key, name] of RATE_WINDOWS) {
    const w = windowOf(rl?.[key], name);
    if (w) windows[name] = w;
  }
  return {
    event: str(o.hook_event_name),
    sessionId: str(o.session_id),
    cwd: str(o.cwd),
    transcript: str(o.transcript_path),
    /** The subagent's id, its `agent-` cut off; "" for the session itself. */
    agent: o.agent_id == null ? "" : String(o.agent_id).replace(/^agent-/, ""),
    agentType: str(o.agent_type) || null,
    agentTranscript: str(o.agent_transcript_path),
    tool: str(o.tool_name),
    toolInput: o.tool_input,
    toolUseId: str(o.tool_use_id) || null,
    /** The prompt being worked on: every event of a turn has its prompt's. */
    promptId: str(o.prompt_id) || null,
    /** A UserPromptSubmit's prompt text. */
    prompt: str(o.prompt),
    /** A Notification's kind (`notification_type`) and its message. */
    notificationType: str(o.notification_type),
    message: str(o.message),
    error: str(o.error),
    errorDetails: str(o.error_details),
    /** The model family whose own limit a StopFailure names, in lower case; null for the account's, or one not known here. */
    limitModel: familyIn(MODEL_LIMIT, str(o.last_assistant_message)),
    /** When that text says the limit resets, in its own words; null without one. */
    limitResets: RESETS.exec(str(o.last_assistant_message) ?? "")?.[1]?.trim() ?? null,
    /** The family of the model a status line says the session runs on; null for one not known here. */
    modelFamily: modelFamily(str(o.model?.id)),
    /** Reset times a StopFailure may carry, as given (no documented one). */
    resets: [o.resets_at, rl?.resets_at],
    windows,
  };
}
