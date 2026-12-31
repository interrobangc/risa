// The context watch from the facts it is handed (context-hook.ts, RISA-5020): which event asks for which
// fact, and that it needs no mailbox, job or plan on disk.
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadedModules } from "../test-support/loaded-modules.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { readHeartbeats } from "./heartbeat.ts";
import { hookTurn } from "./context-hook.ts";

const PID = 99_999_999;
const NOW = Date.parse("2026-12-23T12:00:00Z");

/** One turn of session NAME, a record of KIND at SIZE tokens, on INPUT: what it said and how often each fact was asked for. */
function turn(
  /** @type {string} */ name,
  /** @type {string} */ kind,
  /** @type {number} */ size,
  /** @type {Record<string, unknown>} */ input,
) {
  const root = testTempDir("context-hook-");
  const sessions = join(root, ".sessions");
  mkdirSync(sessions);
  const started = new Date(NOW).toISOString();
  writeFileSync(join(sessions, `${name}.json`), JSON.stringify({ pid: PID, kind, started }));
  const transcript = join(root, "s1.jsonl");
  const usage = { input_tokens: size, output_tokens: 1 };
  writeFileSync(transcript, JSON.stringify({ type: "assistant", message: { usage } }));
  const facts = {
    wake: vi.fn(),
    startWatch: vi.fn(),
    sliceHandoff: vi.fn(),
    storeTopic: vi.fn(() => true),
    heavyCheck: vi.fn((/** @type {string} */ command) => (command === "fictional-types" ? "Queue it." : "")),
    failedLine: vi.fn((/** @type {string} */ why) => `Fictional end: ${why}`),
  };
  const env = childEnv({
    HOME: root,
    RISA_CONFIG: process.env.RISA_CONFIG,
    RISA_MACHINE_CONFIG: "",
    RISA_ACCOUNT_STATE: "",
    RISA_RUN_LOG: join(root, "run.jsonl"),
    RISA_SESSIONS_DIR: sessions,
    RISA_SESSION_NAME: name,
    RISA_SESSION_PID: String(PID),
  });
  const raw = JSON.stringify({ session_id: "s1", cwd: root, transcript_path: transcript, ...input });
  const { output, told } = hookTurn(raw, facts, env, NOW);
  const asked = Object.fromEntries(
    Object.entries(facts)
      .map(([k, f]) => [k, f.mock.calls.length])
      .filter(([, n]) => n),
  );
  return { output, told, asked, facts, root };
}

const call = { hook_event_name: "PostToolUse", tool_name: "Glob", tool_use_id: "t1", tool_input: {} };

describe("the context watch on the facts it is handed", () => {
  it.each([
    ["a call's start", { ...call, hook_event_name: "PreToolUse" }, { startWatch: 1 }],
    ["a call's end", call, { startWatch: 1, wake: 1 }],
    ["a prompt", { hook_event_name: "UserPromptSubmit", prompt: "Go on" }, { startWatch: 1, wake: 1 }],
    ["the turn's end", { hook_event_name: "Stop" }, { startWatch: 1, wake: 1 }],
    [
      "a notification",
      { hook_event_name: "Notification", notification_type: "idle_prompt" },
      { startWatch: 1 },
    ],
    [
      "a subagent's end",
      { hook_event_name: "SubagentStop", agent_id: "ab12" },
      { startWatch: 1, sliceHandoff: 1 },
    ],
  ])("under the limit, %s asks for no more than it needs", (_, input, asked) => {
    const t = turn("prd-acme", "prd", 1000, input);
    expect(t.asked).toEqual(asked);
    expect([t.output, t.told]).toEqual(["", null]);
  });

  it("asks where a planner's plans are only once it is told of its size", () => {
    expect(turn("plan-acme", "plan", 1000, call).asked).not.toHaveProperty("storeTopic");
    const t = turn("plan-acme", "plan", 170_000, call);
    expect(t.told).toMatchObject({ kind: "soft", to: "planner" });
    expect(t.facts.storeTopic.mock.calls.map((c) => /** @type {unknown[]} */ (c)[0])).toEqual(["acme"]);
  });

  it("takes the line that fails a side job only past its hard limit, and passes it on", () => {
    expect(turn("side-j1", "side", 180_000, call).asked).not.toHaveProperty("failedLine");
    const t = turn("side-j1", "side", 310_000, call);
    expect(t.told).toMatchObject({ kind: "hard", to: "side" });
    expect(t.asked.failedLine).toBe(1);
    expect(JSON.parse(t.output).hookSpecificOutput.additionalContext).toContain("Fictional end: ");
  });

  it("goes on when a slice's hand-off fails, saying so", () => {
    const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const input = { hook_event_name: "SubagentStop", agent_id: "ab12" };
      const t = turn("prd-acme", "prd", 1000, input);
      t.facts.sliceHandoff.mockImplementation(() => {
        throw new Error("fictional fault");
      });
      const env = /** @type {NodeJS.ProcessEnv} */ (
        /** @type {unknown[]} */ (t.facts.startWatch.mock.calls[0])[2]
      );
      expect(hookTurn(JSON.stringify(input), t.facts, env, NOW).output).toBe("");
      expect(said.mock.calls.join("")).toContain("fictional fault");
    } finally {
      said.mockRestore();
    }
  });

  it("refuses a heavy check typed into the shell, asked for its command and folder (RISA-6020)", () => {
    const bash = (/** @type {string} */ command) => ({
      ...{ hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "b1", cwd: "/work" },
      tool_input: { command },
    });
    const t = turn("prd-acme", "prd", 1000, bash("fictional-types"));
    expect(t.facts.heavyCheck.mock.calls[0]?.slice(0, 2)).toEqual(["fictional-types", "/work"]);
    expect(JSON.parse(t.output).hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: "Queue it.",
    });
    // Nothing is asked of a call that has ended.
    expect(turn("prd-acme", "prd", 1000, bash("ls")).asked).toEqual({ startWatch: 1, heavyCheck: 1 });
    expect(turn("prd-acme", "prd", 1000, { ...bash("ls"), hook_event_name: "PostToolUse" }).asked).toEqual({
      startWatch: 1,
      wake: 1,
    });
  });

  it("lets the call go when the check queue's guard fails, saying so", () => {
    const said = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const input = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } };
      const t = turn("prd-acme", "prd", 1000, input);
      t.facts.heavyCheck.mockImplementation(() => {
        throw new Error("fictional fault");
      });
      expect(hookTurn(JSON.stringify(input), t.facts, childEnv({}), NOW).output).toBe("");
      expect(said.mock.calls.join("")).toContain("fictional fault");
    } finally {
      said.mockRestore();
    }
  });

  it("refuses every question dialog, and holds no call that never opened", () => {
    const ask = { hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_use_id: "q1" };
    const running = (/** @type {ReturnType<typeof turn>} */ t) =>
      readHeartbeats(join(t.root, ".heartbeat"), () => true).flatMap((h) => Object.keys(h.running ?? {}));
    const planner = turn("plan-acme", "plan", 1000, ask);
    expect(JSON.parse(planner.output).hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining("Nobody watches"),
    });
    expect(running(planner)).toEqual([]);
    const backlog = turn("backlog", "backlog", 1000, ask);
    expect(JSON.parse(backlog.output).hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining("Ask in plain text"),
    });
    expect(running(backlog)).toEqual([]);
  });

  it("refuses Claude's own push, a session's and a subagent's, naming what rings the phone", () => {
    const push = { hook_event_name: "PreToolUse", tool_name: "PushNotification", tool_use_id: "p1" };
    for (const call of [push, { ...push, agent_id: "helper-1" }]) {
      const said = JSON.parse(turn("backlog", "backlog", 1000, call).output).hookSpecificOutput;
      expect(said.permissionDecision).toBe("deny");
      expect(said.permissionDecisionReason).toMatch(/ ping (?=[^]* alarm )/);
    }
  });

  it("loads no other area's jobs, plans, backlog or slices, at once or on a call", () => {
    const loaded = Array.from(
      loadedModules(join(import.meta.dirname, "context-hook.ts"), import.meta.dirname),
    );
    expect(loaded.length).toBeGreaterThan(10);
    expect(loaded.filter((f) => /\/(?:jobs|planning|backlog|dispatch|build)\/|slice-/.test(f))).toEqual([]);
  });
});
