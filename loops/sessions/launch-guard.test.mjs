// The guards' answers (launch-guard.sh), as Claude Code reads them: a hook's JSON for its own event.
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { runGroup } from "../test-support/test-temp.mjs";

const GUARD = fileURLToPath(new URL("./launch-guard.sh", import.meta.url));
const run = (/** @type {string[]} */ ...words) => {
  const r = runGroup("sh", [GUARD, ...words], { encoding: "utf8", input: "{}" });
  expect(r.status).toBe(0);
  expect(r.stderr).toBe("");
  return r.stdout;
};

it("adds context to the session after a compaction", () => {
  const { hookSpecificOutput: out } = JSON.parse(run("compacted"));
  expect(out.hookEventName).toBe("SessionStart");
  expect(out.additionalContext.trim()).not.toBe("");
});

it("denies a worktree of the session's own, with a reason", () => {
  const { hookSpecificOutput: out } = JSON.parse(run("worktree"));
  expect(out.hookEventName).toBe("PreToolUse");
  expect(out.permissionDecision).toBe("deny");
  expect(out.permissionDecisionReason.trim()).not.toBe("");
});

it("prints nothing for a word it doesn't know", () => {
  expect(run("later")).toBe("");
  expect(run()).toBe("");
});
