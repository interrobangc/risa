// A background session's conversation resumed behind Risa's back stands down (RISA-4382,
// RISA-4367, RISA-4340).
//
// Claude Code's job host (`--bg-pty-host`) resumes a `claude --bg` session whose process exits
// without its job being stopped (`claude --resume <transcript>`): a rotated orchestrator's old
// conversation reopened beside its fresh successor, and a coordinator's after its bye. Risa ends a
// background session through its job (headless.ts stop: `claude stop <bgId>`, under every config
// folder of the machine), never by a signal; this guard catches what still slips through. The
// context hook (context.ts) asks it first on every call of a session with a record:
//
//   - a headless Claude record (not Codex) and the hook input's session_id;
//   - no start of NAME in flight (sessions.ts pendingPid: session.sh's start claim, which a reopen
//     of Risa's own holds until it writes the record);
//   - the conversation is the record's (its sessionId, launchId or claudeTagged), the record is
//     retired (ended, or signed off by bye) and its pid isn't this hook's claude: retired; or
//   - the conversation isn't the record's, and the record's pid is a live session that isn't this
//     hook's claude: its role has a live successor.
//
// Either way it stands down: the call is refused (a PreToolUse's deny, a UserPromptSubmit's
// block), its own job is stopped (`claude stop <id>`: CLAUDE_JOB_DIR's name, only when
// CLAUDE_PID, if set, is the claude the walk found: never a process found by a pattern) and one
// report is filed per conversation (`risa report`, its mark in <sessions>/<name>.stood-down).
// The walk to this hook's claude (sessions.ts ancestorClaude, a background session's versioned
// binary counted) runs only once the record already says retired or another's: a session's own
// hooks pay one record read. With no claude found, it stays: never a guess.
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeBin } from "../config/host.ts";
import { processOf, processTable } from "../shared/processes.ts";
import { ancestorClaude, claudeName, isLive, pendingPid } from "./sessions.ts";
import type { SessionRecord } from "./sessions.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

/** What standDownWhy reads: the record, the conversation's id and the live facts it asks for. */
export type StandDownFacts = {
  record: SessionRecord | null;
  /** The hook input's session_id. */
  sessionId: string;
  /** This hook's claude (the ancestor walk), or null when none was found. */
  ownPid: () => number | null;
  /** Whether the record's pid is its live session. */
  recordLive: () => boolean;
  /** Whether a start of the record's name is in flight (session.sh's claim). */
  pending: () => boolean;
};

const truthy = (v: unknown) => v === true || v === "true";

/** Why this conversation stands down, or null when it carries on. */
export function standDownWhy({
  record,
  sessionId,
  ownPid,
  recordLive,
  pending,
}: StandDownFacts): string | null {
  if (!record || !truthy(record.headless) || record.cli === "codex" || !sessionId) return null;
  const ids = [record.sessionId, record.launchId, record.claudeTagged].filter(Boolean);
  const same = ids.includes(sessionId);
  const retired = Boolean(record.ended || record.bye);
  // Cheap first: a record that is this conversation's and not retired is the session's own.
  if (same && !retired) return null;
  if (pending()) return null;
  const own = ownPid();
  if (!own || Number(record.pid) === own) return null;
  if (same)
    return `its record was ${record.bye ? "signed off (bye)" : "ended"}: this is a resume of a retired session`;
  if (recordLive())
    return `its role has a live successor (pid ${record.pid}, conversation ${record.sessionId})`;
  return null;
}

/** The job id to stop for this hook's claude OWNPID: CLAUDE_JOB_DIR's name, when CLAUDE_PID (if set) is OWNPID. */
export function ownJob(env: NodeJS.ProcessEnv, ownPid: number | null): string | null {
  const dir = (env.CLAUDE_JOB_DIR ?? "").replace(/\/+$/, "");
  if (!dir || !ownPid) return null;
  if (env.CLAUDE_PID && Number(env.CLAUDE_PID) !== ownPid) return null;
  return basename(dir) || null;
}

/** The hook's answer refusing EVENT's call for WHY: a PreToolUse's deny, a prompt's block, else nothing. */
export function standDownOutput(event: unknown, why: string): string {
  const reason = `Risa: this session stands down (${why}). Do nothing more; it is being stopped.`;
  if (event === "PreToolUse")
    return JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    });
  if (event === "UserPromptSubmit") return JSON.stringify({ decision: "block", reason });
  return "";
}

/** Whether NAME's stand-down of conversation ID is already marked in DIR; marks it when not. */
export function markOnce(dir: string, name: string, id: string): boolean {
  const file = join(dir, `${name}.stood-down`);
  let seen = "";
  try {
    seen = readFileSync(file, "utf8");
  } catch {
    // fallback: no mark yet
  }
  if (seen.split("\n").includes(id)) return true;
  try {
    appendFileSync(file, `${id}\n`);
  } catch {
    // fallback: unmarked, a later call reports again; the stand-down itself goes on
  }
  return false;
}

/** The acts a stand-down takes, injected by tests. */
export type StandDownActs = {
  ownPid: () => number | null;
  recordLive: (record: SessionRecord) => boolean;
  pending: (dir: string, name: string) => boolean;
  stop: (job: string, env: NodeJS.ProcessEnv) => void;
  report: (what: string, evidence: string, env: NodeJS.ProcessEnv) => void;
};

/** Runs DETACHED: it outlives the claude it stops, and this hook with it. */
const detached = (cmd: string, args: string[], env: NodeJS.ProcessEnv) => {
  try {
    spawn(cmd, args, { env, detached: true, stdio: "ignore" }).unref();
  } catch {
    // fallback: the refusal still holds the session
  }
};

export const liveActs = (): StandDownActs => ({
  ownPid: () => ancestorClaude(process.pid, processTable(), claudeName(), { background: true }),
  recordLive: (record) => isLive(record, processOf(Number(record.pid))),
  pending: (dir, name) => pendingPid(dir, name) !== null,
  stop: (job, e) => detached(claudeBin(e), ["stop", job], e),
  report: (what, evidence, e) =>
    detached(
      process.execPath,
      [
        join(HERE, "../asks/report.ts"),
        what,
        "--evidence",
        evidence,
        "--workaround",
        "the session stood down by itself",
        ...(e.RISA_MAIN ? ["--main", e.RISA_MAIN] : []),
      ],
      e,
    ),
});

/**
 * The hook's stand-down for INPUT (parsed) of NAME's RECORD in DIR: the hook's output (maybe "")
 * once it stands down, after stopping its job and reporting once; null when it carries on.
 */
export function standDown(
  input: { hook_event_name?: unknown; session_id?: unknown } | null,
  record: SessionRecord | null,
  name: string,
  dir: string,
  env: NodeJS.ProcessEnv,
  acts: StandDownActs = liveActs(),
): string | null {
  const sessionId = typeof input?.session_id === "string" ? input.session_id : "";
  let own: number | null | undefined;
  const ownPid = () => (own === undefined ? (own = acts.ownPid()) : own);
  const why = standDownWhy({
    record,
    sessionId,
    ownPid,
    recordLive: () => (record ? acts.recordLive(record) : false),
    pending: () => acts.pending(dir, name),
  });
  if (!why) return null;
  const job = ownJob(env, ownPid());
  if (!markOnce(dir, name, sessionId))
    acts.report(
      `A resumed ${name} conversation stood down: ${why}`,
      `conversation ${sessionId}, pid ${ownPid()}, job ${job ?? "unknown"}; record pid ${record?.pid}`,
      env,
    );
  if (job) acts.stop(job, env);
  return standDownOutput(input?.hook_event_name, why);
}
