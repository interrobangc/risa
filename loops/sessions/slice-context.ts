#!/usr/bin/env node
// A headless slice's context hook (RISA-912): the command RISA_CONTEXT_HOOK names for a
// session of kind `slice` (headless.ts settingsFor). Like context.ts's hook it feeds
// the heartbeat on every event and sizes the transcript on a finished call, with
// hookDecision's loop rule (soft 175k, hard 300k, one reminder per 25k between them);
// its reminder is the slice's own (sliceReminder), for a slice that rotates into a
// fresh headless session of itself rather than handing back to its orchestrator.
//
// It acts only for the record of RISA_SESSION_NAME when that is a headless slice whose
// `sessionId` is the input's `session_id` (heartbeat.ts sessionPidFor's rule for the
// pid). A helper's call (an input with `agent_id`) feeds the heartbeat and is never
// sized here. It never fails the call: any error exits 0 with no output, one line on stderr.
//
//   node slice-context.ts hook         the hook (stdin: the hook input)
//   node slice-context.ts <args...>    any other subcommand: context.ts <args...>
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import {
  contextDirOf,
  hookDecision,
  inboxEvent,
  kilo,
  recordInbox,
  sessionSize,
  sizeRecord,
  updateRecord,
} from "./context.ts";
import { recordHeartbeat, sessionPidFor } from "./heartbeat.ts";
import { claudeInput } from "../config/host.ts";
import { isHeadless } from "./headless.ts";
import { reportGoneCompanion } from "./companion-gone.ts";
import { readRecord, type SessionRecord } from "./sessions.ts";
import { toolCmd } from "../config/config.ts";
import { hookStartWatch } from "../asks/watch-start.ts";

// hookDecision's loop limits (context.ts LOOP_SOFT, LOOP_HARD), for the reminder's words.
const SOFT = 175_000;
const HARD = 300_000;

/** The headless slice's reminder for SIZE: past hard, rotate now; else judge at the next boundary. Pure. */
export function sliceReminder(size: number) {
  const rotate = `\`${toolCmd.prd} rotate --self --brief <file>\``;
  if (size > HARD)
    return `Context watch: this slice is at ${kilo(size)} tokens of context, past the hard limit of ${kilo(HARD)}. Rotate now: commit what you have, start no check, write a brief for your fresh session (what is done, what is left, any unfinished fix, which checks did not run) to a file, then run ${rotate} with it. Your next session continues this slice from that brief.`;
  return `Context watch: this slice is at ${kilo(size)} tokens of context, past the soft limit of ${kilo(SOFT)} (the hard limit is ${kilo(HARD)}). Judge whether to go on: continue if you are mid-change or hold understanding a fresh session would pay to rebuild; otherwise, at the next natural boundary, commit, write a brief to a file and run ${rotate} with it. Say which you chose and why in your hand-off.`;
}

/** True for a headless slice's session record. Pure. */
export const isHeadlessSlice = (record: any) =>
  Boolean(record) && record.kind === "slice" && isHeadless(record);

/** The hook: its output for this input (the JSON for claude, or ""). Throws on anything unreadable. */
export function runSliceHook(raw: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()) {
  const name = env.RISA_SESSION_NAME;
  const sessions = env.RISA_SESSIONS_DIR;
  if (!name || !sessions) return "";
  const session = readRecord(sessions, name);
  if (!isHeadlessSlice(session)) return "";
  const input = JSON.parse(raw);
  const c = claudeInput(input);
  if (!c || !c.sessionId || c.sessionId !== (session as any).sessionId) return "";
  const pid = sessionPidFor(env, session, input);
  if (!pid) return "";
  try {
    recordHeartbeat(input, env, now, session as any);
  } catch (e) {
    // The heartbeat never hurts the size watch: it says what failed and the watch goes on.
    console.error(`slice-context: the heartbeat failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (inboxEvent(input)) {
    try {
      recordInbox(env, input);
    } catch (e) {
      console.error(
        `slice-context: the inbox socket wasn't recorded: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  hookStartWatch(input, sessions, env, now);
  reportGoneCompanion(c.event, session as SessionRecord, { sessions, name, env });
  if (c.event !== null && c.event !== "PostToolUse") return "";
  // A helper's call is the heartbeat's alone; only the slice's own finished call is sized.
  if (c.agent) return "";
  // A Codex slice's size is its driver's live number (context.ts sessionSize).
  const size = sessionSize(session as { cli?: unknown }, { sessions, name, pid, transcript: c.transcript });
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

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === "hook") {
    // The hook can never hurt a session: no output and exit 0 on any error, said on stderr.
    try {
      const out = runSliceHook(readFileSync(0, "utf8"));
      if (out) process.stdout.write(out);
    } catch (e) {
      console.error(`slice-context: the hook failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    process.exit(0);
  }
  const r = spawnSync(process.execPath, [new URL("./context.ts", import.meta.url).pathname, ...args], {
    stdio: "inherit",
  });
  process.exit(r.status ?? 1);
}
