// The context watch on a Codex run (context.ts readSize, slice-context.ts): a fictional
// Codex log is sized like a transcript, and a headless slice past soft is reminded.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSize } from "./context.ts";
import { runSliceHook, sliceReminder } from "./slice-context.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const SID = "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0003";
// Past any pid the OS hands out.
const PID = 99_999_999;

/** A Codex log whose last turn read SIZE input tokens. */
const codexLog = (size) =>
  [
    { type: "session_meta", payload: { id: SID, cwd: "/work/sample/.loops/demo-1" } },
    { type: "turn_context", payload: { model: "gpt-5.2" } },
    {
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: size * 2, output_tokens: 20 },
          last_token_usage: { input_tokens: size, cached_input_tokens: size - 1000, output_tokens: 10 },
        },
      },
    },
  ]
    .map((r) => JSON.stringify(r))
    .join("\n") + "\n";

const file = (dir, name, text) => {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
};

/** The hook's output for a slice whose Codex log is SIZE. */
function hookAt(size) {
  const root = testTempDir("context-codex-");
  const sessions = join(root, ".sessions");
  mkdirSync(sessions);
  const record = { pid: PID, kind: "slice", headless: true, sessionId: SID, launchId: "launch-1" };
  writeFileSync(join(sessions, "slice-demo-1.json"), JSON.stringify(record));
  const input = {
    hook_event_name: "PostToolUse",
    session_id: SID,
    transcript_path: file(root, "rollout.jsonl", codexLog(size)),
    cwd: root,
    tool_name: "Bash",
    tool_input: { command: "ls" },
    tool_response: "",
  };
  return runSliceHook(JSON.stringify(input), {
    HOME: root,
    RISA_SESSION_NAME: "slice-demo-1",
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_ID: "launch-1",
  });
}

describe("the context watch on Codex", () => {
  it("sizes a Codex log by its last turn, and a Claude transcript as before", () => {
    const dir = testTempDir("context-codex-");
    // Longer than one read of the file's end, so its first line isn't in the tail.
    const long = codexLog(12_000) + `${JSON.stringify({ type: "response_item" })}\n`.repeat(20_000);
    expect(readSize(file(dir, "codex.jsonl", long))).toBe(12_000);
    const usage = { input_tokens: 10, cache_read_input_tokens: 200, cache_creation_input_tokens: 3 };
    const claude = `${JSON.stringify({ type: "assistant", message: { usage } })}\n`;
    expect(readSize(file(dir, "claude.jsonl", claude))).toBe(213);
  });

  it("reminds a slice past its soft limit, and is silent under it", () => {
    expect(JSON.parse(hookAt(180_000)).hookSpecificOutput).toEqual({
      hookEventName: "PostToolUse",
      additionalContext: sliceReminder(180_000),
    });
    expect(hookAt(170_000)).toBe("");
  });
});
