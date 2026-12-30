// A headless slice's hook on a question dialog (slice-hook.ts, RISA-5788): refused, day or night, and never held in
// the heartbeat as a call under way. The slice is fictional.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readHeartbeats } from "../sessions/door.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { runSliceHook } from "./slice-hook.ts";

const PID = 99_999_999;

it("refuses a question dialog and holds no call for it, where any other call is held", () => {
  const root = testTempDir("slice-hook-");
  const sessions = join(root, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  const now = Date.now();
  const record = { pid: PID, kind: "slice", topic: "tarts", headless: true, sessionId: "s1" };
  writeFileSync(
    join(sessions, "slice-tarts-1.json"),
    JSON.stringify({ ...record, started: new Date(now).toISOString() }),
  );
  const env = childEnv({
    HOME: root,
    RISA_HUB_URL: "",
    RISA_MACHINE_CONFIG: "",
    RISA_RUN_LOG: join(root, "run.jsonl"),
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: "slice-tarts-1",
    RISA_SESSION_PID: String(PID),
  });
  const start = (/** @type {string} */ tool_name, /** @type {string} */ tool_use_id) =>
    runSliceHook(
      JSON.stringify({ session_id: "s1", cwd: root, hook_event_name: "PreToolUse", tool_name, tool_use_id }),
      env,
      now,
    );
  expect(JSON.parse(start("AskUserQuestion", "q1")).hookSpecificOutput).toMatchObject({
    permissionDecision: "deny",
    // Not a guard that couldn't check, which refuses too.
    permissionDecisionReason: expect.stringContaining("Nobody watches"),
  });
  expect(start("Glob", "g1")).toBe("");
  const held = readHeartbeats(join(root, ".loops", ".heartbeat"), () => true);
  expect(held.flatMap((h) => Object.keys(h.running ?? {}))).toEqual(["g1"]);
});
