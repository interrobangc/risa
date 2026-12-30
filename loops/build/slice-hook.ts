// A headless slice's context hook (RISA-912): the command RISA_CONTEXT_HOOK names for a
// session of kind `slice` (launch-facts.ts launchOf). Like context.ts's hook it feeds
// the heartbeat on every event and sizes the transcript on a finished call, with
// hookDecision's loop rule (soft 175k, hard 300k, one reminder per 25k between them);
// its reminder is the slice's own (sliceReminder), for a slice that rotates into a
// fresh headless session of itself rather than handing back to its orchestrator.
//
// But for a heavy check typed in its shell, it acts only for a headless slice's own event (sessions' hookSession, by its conversation). A helper's
// call (an input with `agent_id`) feeds the heartbeat and is never sized here. It never fails the call: any error exits 0 with no output, one line on stderr.
import { createRequire } from "node:module";
import { join } from "node:path";
import { toolCmd } from "../config/config.ts";
import { hookStartWatch } from "../messaging/door.ts";
import { hookInput } from "../providers/door.ts";
import {
  contextDirOf,
  denyCall,
  denyDialog,
  hookDecision,
  hookSession,
  inboxEvent,
  kilo,
  LOOP_HARD as HARD,
  LOOP_SOFT as SOFT,
  recordHeartbeat,
  recordInbox,
  reportGoneCompanion,
  sessionSize,
  sizeRecord,
} from "../sessions/door.ts";
import { updateRecord } from "../shared/update-record.ts";

const require = createRequire(import.meta.url);

/** The deny decision for a heavy check typed straight into the slice's shell (testing's shellRefusal, RISA-6117), or "": one that can't be judged runs, and is said, as `context:`, the line context-link.sh shows the session. */
function heavyDenied(input: { cwd?: unknown; tool_input?: { command?: unknown } }, env: NodeJS.ProcessEnv) {
  const command = input.tool_input?.command;
  if (typeof command !== "string") return "";
  try {
    // Loaded for a shell call alone: the hook runs on every event.
    const { shellRefusal }: typeof import("../testing/door.ts") = require("../testing/door.ts");
    const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
    const why = shellRefusal(command, cwd, env, "context");
    return why && denyCall(why);
  } catch (e) {
    console.error(
      `context: the check queue's guard failed, the call is allowed: ${e instanceof Error ? e.message : String(e)}`,
    );
    return "";
  }
}

/** The headless slice's reminder for SIZE: past hard, rotate now; else judge at the next boundary. Pure. */
export function sliceReminder(size: number) {
  const rotate = `\`${toolCmd.prd} rotate --self --brief <file>\``;
  if (size > HARD)
    return `Context watch: this slice is at ${kilo(size)} tokens of context, past the hard limit of ${kilo(HARD)}. Rotate now: commit what you have, start no check, write a brief for your fresh session (what is done, what is left, any unfinished fix, which checks did not run) to a file, then run ${rotate} with it. Your next session continues this slice from that brief.`;
  return `Context watch: this slice is at ${kilo(size)} tokens of context, past the soft limit of ${kilo(SOFT)} (the hard limit is ${kilo(HARD)}). Judge whether to go on: continue if you are mid-change or hold understanding a fresh session would pay to rebuild; otherwise, at the next natural boundary, commit, write a brief to a file and run ${rotate} with it. Say which you chose and why in your hand-off.`;
}

/** The hook: its output for this input (the JSON for claude, or ""). Throws on anything unreadable. */
export function runSliceHook(raw: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()) {
  const input = JSON.parse(raw);
  const c = hookInput(input);
  // Before the record is read: a session's first calls may come before it is written.
  if (c?.event === "PreToolUse" && c.tool === "Bash") {
    const denied = heavyDenied(input, env);
    if (denied) return denied;
  }
  const session = hookSession(input, env, "conversation");
  if (session?.kind !== "slice" || !session.headless) return "";
  const { name, sessions, pid, record } = session;
  if (!c) return "";
  // Before the heartbeat, which would hold a call that never opened, and whether or not its pid is known.
  if (c.event === "PreToolUse" && c.tool === "AskUserQuestion") {
    const denied = denyDialog({ subagent: Boolean(c.agent), env });
    if (denied) return denied;
  }
  if (!pid) return "";
  try {
    recordHeartbeat(input, env, now, { ...record, pid });
  } catch (e) {
    // The heartbeat never hurts the size watch: it says what failed and the watch goes on.
    console.error(`slice-context: the heartbeat failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (inboxEvent(input, record)) {
    try {
      recordInbox(env, input);
    } catch (e) {
      console.error(
        `slice-context: the inbox socket wasn't recorded: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  hookStartWatch(input, sessions, env, now);
  reportGoneCompanion(c.event, record, { sessions, name, env });
  if (c.event !== null && c.event !== "PostToolUse") return "";
  // A helper's call is the heartbeat's alone; only the slice's own finished call is sized.
  if (c.agent) return "";
  // A Codex slice's size is its driver's live number (context-size.ts sessionSize).
  const size = sessionSize(record, { sessions, name, pid, transcript: c.transcript });
  if (size === null) return "";
  const dir = contextDirOf(sessions);
  let message: string | null = null;
  updateRecord(join(dir, `${name}.json`), () => {
    const d = hookDecision(sizeRecord(dir, name, pid), {
      pid,
      size,
      now,
      limit: SOFT,
      remindMs: 0,
      loop: true,
    });
    message = d.message;
    return d.record;
  });
  if (!message) return "";
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: sliceReminder(size) },
  });
}
