// The Codex log reader: a Codex session log's id, working folder, model, size and one
// usage row per turn, and where Codex keeps its logs. Only this module knows Codex's log
// format; the cost report calls it, and the Codex driver maps app-server's rate-limit snapshots through it
// (snapshotLimits). Pure apart from the finds.
//
// The format, read from Codex 0.177.4 (the binary's embedded protocol types:
// RolloutItem, SessionMeta, TurnContext, EventMsg::TokenCount, TokenCountEvent,
// TokenUsageInfo, TokenUsage; and Codex's published source, codex-rs/protocol and
// codex-rs/rollout), never from a live run:
//
//   $CODEX_HOME (else ~/.codex)
//     sessions/YYYY/MM/DD/rollout-<YYYY-MM-DDThh-mm-ss>-<session id>.jsonl   active
//     archived_sessions/rollout-…-<session id>.jsonl                          archived
//
//   One JSON object per line, appended: { timestamp, type, payload }.
//     type "session_meta": payload { id, timestamp, cwd, originator, cli_version, …,
//       git: { commit_hash, branch, repository_url } } (SessionMetaLine; git absent
//       outside a repository)
//     type "turn_context": payload { cwd, model, approval_policy, sandbox_policy, … }
//       (one per turn; the model a turn ran on)
//     type "event_msg", payload.type "token_count": payload { info, rate_limits }
//       info null (a rate-limit update alone), or { total_token_usage,
//       last_token_usage, model_context_window }, each usage { input_tokens,
//       cached_input_tokens, output_tokens, reasoning_output_tokens, total_tokens }
//       rate_limits null, or RateLimitSnapshot { limit_id, limit_name, normal_model_slug,
//       primary, secondary, credits, individual_limit, spend_control_reached, plan_type,
//       rate_limit_reached_type }; primary and secondary each null or RateLimitWindow
//       { used_percent (0-100), window_minutes (300: the 5-hour, 10080: the weekly),
//       resets_at (Unix seconds) }. limit_id "codex" (or none, in older logs) is Codex's
//       own plan limit; another id is a separately metered one and is skipped.
//     type "response_item", payload.type "message", role "user": payload { content:
//       [{ type: "input_text", text }] }: the project's instructions, then the prompt
//     other types (compacted, …) are skipped.
//
// OpenAI counts cached input inside input_tokens and reasoning inside output_tokens; a
// row here keeps them apart: input is the uncached input, output excludes reasoning, so
// the four add up to the turn's tokens. Codex may restate the same usage in a second
// token_count (a rate-limit update): one whose total_token_usage equals the last
// counted one's is not a new turn.
import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** One turn's usage: its time (ISO), the model it ran on, and its tokens kept apart. */
export type CodexTurn = {
  at: string | null;
  model: string | null;
  input: number;
  cachedInput: number;
  output: number;
  reasoning: number;
};

/**
 * A parsed Codex log; branch is the git branch its session started on; size is the last
 * turn's input with cached input (null with no turn); prompt is the text of the user messages
 * before the first turn (the project's instructions come first among them), "" for none; start
 * is the first line's time.
 */
export type CodexLog = {
  sessionId: string | null;
  cwd: string | null;
  branch: string | null;
  model: string | null;
  size: number | null;
  prompt: string;
  start: string | null;
  turns: CodexTurn[];
};

type Usage = {
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
  reasoning_output_tokens?: number;
  total_tokens?: number;
};

const ROLLOUT = /^rollout-.*\.jsonl$/;

/** TEXT's lines as objects; a blank, torn or non-object line is skipped. */
function rows(text: string): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row === "object" && !Array.isArray(row)) out.push(row);
    } catch {
      // fallback: a torn line (a log still being written) is skipped
    }
  }
  return out;
}

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** Whether TEXT is a Codex log: its first readable row is Codex's session_meta. */
export function isCodexLog(text: string): boolean {
  const first = rows(text.slice(0, 1 << 20))[0];
  return first?.type === "session_meta" && typeof first.payload?.id === "string";
}

/** TEXT (a Codex log) as its session id, working folder, git branch, model, size, prompt, start and turns. */
export function parseCodexLog(text: string): CodexLog {
  let sessionId: string | null = null;
  let cwd: string | null = null;
  let branch: string | null = null;
  let model: string | null = null;
  let lastTotal: string | null = null;
  const turns: CodexTurn[] = [];
  let size: number | null = null;
  let start: string | null = null;
  const said: string[] = [];
  for (const row of rows(text)) {
    const p = row.payload;
    start ??= Number.isFinite(Date.parse(row.timestamp)) ? new Date(row.timestamp).toISOString() : null;
    if (!p || typeof p !== "object") continue;
    if (row.type === "session_meta") {
      sessionId ??= str(p.id);
      cwd ??= str(p.cwd);
      branch ??= str(p.git?.branch);
    } else if (row.type === "turn_context") {
      model = str(p.model) ?? model;
      cwd ??= str(p.cwd);
    } else if (row.type === "response_item" && p.type === "message" && p.role === "user") {
      if (!turns.length && Array.isArray(p.content))
        said.push(...p.content.flatMap((c: { text?: unknown } | null) => str(c?.text) ?? []));
    } else if (row.type === "event_msg" && p.type === "token_count") {
      const last: Usage | undefined = p.info?.last_token_usage;
      if (!last || typeof last !== "object") continue;
      const total = JSON.stringify(p.info.total_token_usage ?? null);
      if (p.info.total_token_usage && total === lastTotal) continue;
      lastTotal = total;
      const cachedInput = n(last.cached_input_tokens);
      const reasoning = n(last.reasoning_output_tokens);
      turns.push({
        at: str(row.timestamp),
        model,
        input: Math.max(0, n(last.input_tokens) - cachedInput),
        cachedInput,
        output: Math.max(0, n(last.output_tokens) - reasoning),
        reasoning,
      });
      size = Math.max(n(last.input_tokens), cachedInput);
    }
  }
  return { sessionId, cwd, branch, model, size, prompt: said.join("\n"), start, turns };
}

/** One limit window as of the newest log line that carried it: percent used, reset (ISO or null). */
export type CodexWindow = { percent: number; resetsAt: string | null };

/** A run's latest limits: the 5-hour and the weekly window, each absent when no line carried it. */
export type CodexLimits = { fiveHour?: CodexWindow; sevenDay?: CodexWindow };

const WINDOW_MINUTES: Record<number, keyof CodexLimits> = { 300: "fiveHour", 10080: "sevenDay" };

/** A resets_at (Unix seconds; ms past 1e12) as ISO, else null. */
const resetIso = (v: unknown) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
  return new Date(v > 1e12 ? v : v * 1000).toISOString();
};

/**
 * TEXT's (a Codex log's) latest limits: each window from the newest token_count whose
 * rate_limits carries it (a 300-minute window is fiveHour, a 10080-minute one sevenDay,
 * any other skipped); {} when none does. Pure.
 */
export function limitsOf(text: string): CodexLimits {
  const out: CodexLimits = {};
  for (const row of rows(text)) {
    const p = row.payload;
    if (row.type !== "event_msg" || p?.type !== "token_count") continue;
    const limits = p.rate_limits;
    if (!limits || typeof limits !== "object") continue;
    if (limits.limit_id != null && limits.limit_id !== "codex") continue;
    for (const w of [limits.primary, limits.secondary]) {
      if (!w || typeof w !== "object") continue;
      const name = WINDOW_MINUTES[w.window_minutes];
      const percent = w.used_percent;
      if (!name || typeof percent !== "number" || !Number.isFinite(percent)) continue;
      out[name] = { percent: Math.max(0, percent), resetsAt: resetIso(w.resets_at) };
    }
  }
  return out;
}

/** The fields snapshotLimits reads of app-server's RateLimitSnapshot (codex-rpc.ts types it whole). */
type Snapshot = {
  limitId?: string | null;
  primary?: { usedPercent?: unknown; windowDurationMins?: unknown; resetsAt?: unknown } | null;
  secondary?: { usedPercent?: unknown; windowDurationMins?: unknown; resetsAt?: unknown } | null;
};

/**
 * App-server's rate-limit SNAPSHOT (`account/rateLimits/updated`, `account/rateLimits/read`) as
 * limits, by limitsOf's rules: a snapshot whose limitId is neither null nor "codex" is another
 * meter and gives {}; each window by its windowDurationMins (300 fiveHour, 10080 sevenDay,
 * others skipped), usedPercent its percent, resetsAt (Unix seconds) as ISO. Pure.
 */
export function snapshotLimits(snapshot: Snapshot | null | undefined): CodexLimits {
  const out: CodexLimits = {};
  if (!snapshot || typeof snapshot !== "object") return out;
  if (snapshot.limitId != null && snapshot.limitId !== "codex") return out;
  for (const w of [snapshot.primary, snapshot.secondary]) {
    if (!w || typeof w !== "object") continue;
    const name = WINDOW_MINUTES[w.windowDurationMins as number];
    const percent = w.usedPercent;
    if (!name || typeof percent !== "number" || !Number.isFinite(percent)) continue;
    out[name] = { percent: Math.max(0, percent), resetsAt: resetIso(w.resetsAt) };
  }
  return out;
}

/** Codex's home folder: CODEX_HOME, else ~/.codex. */
export function codexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME || join(env.HOME || homedir(), ".codex");
}

const gone = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";

type Entry = { name: string; isFile(): boolean; isDirectory(): boolean };

function list(dir: string): Entry[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    if (gone(e)) return []; // fallback: a missing folder (no logs yet) lists nothing
    throw e;
  }
}

/** Every Codex log file under HOME: sessions/YYYY/MM/DD and archived_sessions. */
function logFiles(home: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    for (const entry of list(dir)) {
      const path = join(dir, entry.name);
      if (depth === 0) {
        if (entry.isFile() && ROLLOUT.test(entry.name)) out.push(path);
      } else if (entry.isDirectory()) walk(path, depth - 1);
    }
  };
  walk(join(home, "sessions"), 3);
  walk(join(home, "archived_sessions"), 0);
  return out;
}

/** The log file of Codex session SESSIONID under HOME (codexHome()), or null. */
export function findCodexLog({
  sessionId,
  home = codexHome(),
}: {
  sessionId: string;
  home?: string;
}): string | null {
  if (!sessionId) return null;
  const suffix = `-${sessionId}.jsonl`;
  return logFiles(home).find((path) => path.endsWith(suffix)) ?? null;
}

/** The log files under HOME (codexHome()), each last written at or after SINCE when given. */
export function codexLogs({
  home = codexHome(),
  since,
}: { home?: string; since?: Date | number | string } = {}): string[] {
  const from =
    since === undefined ? null : since instanceof Date ? since.getTime() : new Date(since).getTime();
  if (from !== null && Number.isNaN(from)) throw new Error(`codexLogs: not a date: ${String(since)}`);
  return logFiles(home).filter((path) => {
    if (from === null) return true;
    try {
      return statSync(path).mtimeMs >= from;
    } catch (e) {
      if (gone(e)) return false; // fallback: a log removed while listing is not listed
      throw e;
    }
  });
}
