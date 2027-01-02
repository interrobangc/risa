// The heartbeat (heartbeat.ts) and the hook that writes it (context.ts hook),
// from fixture hook input in temporary folders: no real session, transcript or .loops.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { activityOf } from "./activity.ts";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { applyHeartbeat, heartbeatEvent, worktreeOfCwd, worktreesIn } from "./heartbeat-event.ts";
import { claudeTag, lastPrompt, readHeartbeats } from "./heartbeat.ts";
import { inboxText } from "./inbox-post.ts";
import { promptMark } from "./prompt-mark.ts";
import { owedTexts } from "../providers/codex/owed-texts.ts";
import { CARRY_ON_TEXT } from "../providers/codex/wake.ts";
import { toolChildEnv } from "../test-support/test-env.mjs";

const CONTEXT = new URL("./context.ts", import.meta.url).pathname;
const LOOPS = "/fixture/main/.loops";
const NOW = Date.parse("2026-11-24T12:00:00Z");
const PID = 99_999_999;

describe("worktreesIn and worktreeOfCwd", () => {
  it("names each .loops worktree a text mentions, whole names only", () => {
    const cmd = `cd ${LOOPS}/topic-3 && git -C '${LOOPS}/topic' status; cat "${LOOPS}/topic-3/a.md"`;
    expect(worktreesIn(cmd, LOOPS)).toEqual(["topic-3", "topic", "topic-3"]);
    expect(worktreesIn(`${LOOPS}/.sessions/x.json`, LOOPS)).toEqual([]);
    expect(worktreesIn("/elsewhere/.loops/topic-3", LOOPS)).toEqual([]);
  });

  it("finds a cwd's worktree, the main checkout as main, anything else as null", () => {
    expect(worktreeOfCwd(`${LOOPS}/topic`, LOOPS)).toBe("topic");
    expect(worktreeOfCwd(`${LOOPS}/topic/web/app`, LOOPS)).toBe("topic");
    expect(worktreeOfCwd("/fixture/main", LOOPS)).toBe("main");
    expect(worktreeOfCwd("/somewhere", LOOPS)).toBeNull();
  });
});

describe("heartbeatEvent and applyHeartbeat", () => {
  const input = (event, extra = {}) => ({ hook_event_name: event, cwd: `${LOOPS}/topic`, ...extra });
  const bash = (event, id, command, extra = {}) =>
    input(event, { tool_name: "Bash", tool_use_id: id, tool_input: { command }, ...extra });

  it("reads start, end, failure and stop; ignores other events and bad agent ids", () => {
    expect(heartbeatEvent(bash("PreToolUse", "t1", "ls"), LOOPS)).toMatchObject({
      type: "start",
      agent: null,
      tool: "Bash",
      id: "t1",
      command: "ls",
      cwdWorktree: "topic",
    });
    expect(heartbeatEvent(bash("PostToolUseFailure", "t1", "ls"), LOOPS)?.type).toBe("end");
    expect(heartbeatEvent(input("SubagentStop", { agent_id: "agent-ab12" }), LOOPS)).toMatchObject({
      type: "stop",
      agent: "ab12",
    });
    expect(heartbeatEvent(input("SubagentStop"), LOOPS)).toBeNull();
    expect(heartbeatEvent(input("Notification"), LOOPS)).toBeNull();
    expect(heartbeatEvent(input("PreToolUse", { agent_id: "../x" }), LOOPS)).toBeNull();
    expect(heartbeatEvent(null, LOOPS)).toBeNull();
  });

  it("keeps a wait's command whole, any other's start (RISA-5333)", () => {
    const recorded = (command) => heartbeatEvent(bash("PreToolUse", "t1", command), LOOPS)?.command;
    const text = "which one; ".repeat(40);
    const ask = `risa ask x --wait <<EOF\n${text}\nEOF`;
    expect(recorded(ask)).toBe(ask.replace(" \n", "\n"));
    const last = `risa ask x --question "${text}" --wait`;
    expect(recorded(last)).toBe(last);
    expect(recorded(`risa ask x --question "${text}"`)).toHaveLength(200);
  });

  it("a start is a running call until its end; a stop clears what's left", () => {
    const at = (min) => ({ session: "prd-topic", pid: PID, now: NOW + min * 60_000 });
    const agent = { agent_id: "ab12", agent_type: "general-purpose" };
    const cmd = `cd ${LOOPS}/topic-3 && pnpm prd check --quick "slice hand-off"`;
    let r = applyHeartbeat(null, heartbeatEvent(bash("PreToolUse", "t1", cmd, agent), LOOPS), at(0));
    expect(r).toMatchObject({ agent: "ab12", agentType: "general-purpose", worktree: "topic-3" });
    expect(r.running.t1).toMatchObject({ tool: "Bash", command: cmd });
    r = applyHeartbeat(r, heartbeatEvent(bash("PreToolUse", "t2", "ls", agent), LOOPS), at(1));
    r = applyHeartbeat(r, heartbeatEvent(bash("PostToolUse", "t2", "ls", agent), LOOPS), at(2));
    expect(Object.keys(r.running)).toEqual(["t1"]);
    expect(r).toMatchObject({ lastStart: new Date(NOW + 60_000).toISOString(), stoppedAt: null });
    r = applyHeartbeat(r, heartbeatEvent(input("SubagentStop", agent), LOOPS), at(3));
    expect(r.running).toEqual({});
    expect(r.stoppedAt).toBe(new Date(NOW + 3 * 60_000).toISOString());
    // A new call after the stop: no longer stopped.
    r = applyHeartbeat(r, heartbeatEvent(bash("PreToolUse", "t3", "ls", agent), LOOPS), at(4));
    expect(r.stoppedAt).toBeNull();
  });

  it("a subagent's worktree is the one its calls name most; the session's is its cwd", () => {
    const facts = { session: "prd-topic", pid: PID, now: NOW };
    const agent = { agent_id: "ab12" };
    const read = (path) =>
      input("PreToolUse", {
        tool_name: "Read",
        tool_use_id: path,
        tool_input: { file_path: path },
        ...agent,
      });
    let r = null;
    for (const p of [`${LOOPS}/topic/plan.md`, `${LOOPS}/topic-3/a.mjs`, `${LOOPS}/topic-3/b.mjs`])
      r = applyHeartbeat(r, heartbeatEvent(read(p), LOOPS), facts);
    expect(r.worktree).toBe("topic-3");
    // No path at all: unknown.
    const blind = applyHeartbeat(null, heartbeatEvent(input("PreToolUse", agent), LOOPS), facts);
    expect(blind.worktree).toBeNull();
    // The session's own call naming another worktree: still its cwd's.
    const session = { ...read(`${LOOPS}/topic-3/a.mjs`), agent_id: undefined };
    const own = applyHeartbeat(null, heartbeatEvent(session, LOOPS), facts);
    expect(own.worktree).toBe("topic");
  });

  it("a record of another pid starts over", () => {
    const old = { pid: 1, firstAt: "2026-01-01T00:00:00Z", running: { x: { tool: "Bash" } }, seen: {} };
    const r = applyHeartbeat(old, heartbeatEvent(input("PreToolUse"), LOOPS), {
      session: "s",
      pid: PID,
      now: NOW,
    });
    expect(r.firstAt).toBe(new Date(NOW).toISOString());
    expect(Object.keys(r.running)).toHaveLength(1);
  });
});

describe("background commands and subagents", () => {
  const facts = (min = 0) => ({ session: "prd-topic", pid: PID, now: NOW + min * 60_000 });
  const at = (min) => new Date(NOW + min * 60_000).toISOString();
  const ev = (input) => heartbeatEvent({ cwd: `${LOOPS}/topic`, ...input }, LOOPS);
  const bash = (event, id, extra = {}) =>
    ev({
      hook_event_name: event,
      tool_name: "Bash",
      tool_use_id: id,
      tool_input: { command: "risa job run --label check -- risa check", run_in_background: true },
      ...extra,
    });
  const agent = (event, id, input = {}, extra = {}) =>
    ev({
      hook_event_name: event,
      tool_name: "Agent",
      tool_use_id: id,
      tool_input: { description: "Find the readers", prompt: "…", subagent_type: "Explore", ...input },
      ...extra,
    });
  // A task notification in the shape the host delivers it.
  const notification = ({ taskId, toolUseId, summary = "Background command finished" }) =>
    ev({
      hook_event_name: "UserPromptSubmit",
      prompt: [
        "<task-notification>",
        `<task-id>${taskId}</task-id>`,
        ...(toolUseId ? [`<tool-use-id>${toolUseId}</tool-use-id>`] : []),
        `<output-file>/tmp/fixture/tasks/${taskId}.output</output-file>`,
        "<status>completed</status>",
        `<summary>${summary}</summary>`,
        "</task-notification>",
      ].join("\n"),
    });
  const launched = () => {
    let r = applyHeartbeat(null, bash("PreToolUse", "toolu_b1"), facts(0));
    r = applyHeartbeat(
      r,
      bash("PostToolUse", "toolu_b1", { tool_response: { stdout: "", backgroundTaskId: "bk1" } }),
      facts(1),
    );
    return r;
  };

  it("a background Bash stays past its end and a Stop, with its command, until its notification names its tool-use id", () => {
    let r = launched();
    expect(r.running).toEqual({});
    expect(r.background).toEqual({
      toolu_b1: { command: "risa job run --label check -- risa check", at: at(0), taskId: "bk1" },
    });
    r = applyHeartbeat(r, ev({ hook_event_name: "Stop" }), facts(2));
    expect(Object.keys(r.background)).toEqual(["toolu_b1"]);
    // Another task's notification leaves it.
    r = applyHeartbeat(r, notification({ taskId: "bk9", toolUseId: "toolu_b9" }), facts(3));
    expect(Object.keys(r.background)).toEqual(["toolu_b1"]);
    r = applyHeartbeat(r, notification({ taskId: "bk1", toolUseId: "toolu_b1" }), facts(4));
    expect(r.background).toEqual({});
    expect(r.busyAt).toBe(at(4));
  });

  it("a notification naming only the task id ends it too; a foreground or failed Bash adds none", () => {
    let r = applyHeartbeat(launched(), notification({ taskId: "bk1" }), facts(2));
    expect(r.background).toEqual({});
    r = applyHeartbeat(
      r,
      ev({
        hook_event_name: "PostToolUse",
        tool_name: "Bash",
        tool_use_id: "t2",
        tool_input: { command: "ls" },
      }),
      facts(3),
    );
    r = applyHeartbeat(r, bash("PostToolUseFailure", "t3"), facts(4));
    expect(r.background).toEqual({});
  });

  it("a foreground Bash Claude Code moved to the background (its response names a backgroundTaskId) stays; a plain one doesn't (RISA-2261)", () => {
    const fg = (event, id, extra = {}) =>
      ev({
        hook_event_name: event,
        tool_name: "Bash",
        tool_use_id: id,
        tool_input: { command: "for n in 1 2 3; do risa slice x $n; done" },
        ...extra,
      });
    let r = applyHeartbeat(null, fg("PreToolUse", "toolu_f1"), facts(0));
    r = applyHeartbeat(
      r,
      fg("PostToolUse", "toolu_f1", { tool_response: { stdout: "", backgroundTaskId: "bk7" } }),
      facts(2),
    );
    expect(r.background).toEqual({
      toolu_f1: { command: "for n in 1 2 3; do risa slice x $n; done", at: at(0), taskId: "bk7" },
    });
    r = applyHeartbeat(r, fg("PreToolUse", "toolu_f2"), facts(3));
    r = applyHeartbeat(r, fg("PostToolUse", "toolu_f2", { tool_response: { stdout: "done" } }), facts(4));
    expect(Object.keys(r.background)).toEqual(["toolu_f1"]);
  });

  it("a foreground Agent is a subagent from its start to its end", () => {
    let r = applyHeartbeat(null, agent("PreToolUse", "toolu_a1"), facts(0));
    expect(r.subagents).toEqual({
      toolu_a1: {
        label: "Find the readers",
        type: "Explore",
        model: null,
        at: at(0),
        background: false,
        taskId: null,
      },
    });
    const sonnet = applyHeartbeat(null, agent("PreToolUse", "toolu_a2", { model: "sonnet" }), facts(0));
    expect(sonnet.subagents.toolu_a2.model).toBe("sonnet");
    r = applyHeartbeat(r, agent("PostToolUse", "toolu_a1"), facts(1));
    expect(r.subagents).toEqual({});
  });

  it("a background Agent stays past its end and a Stop until its notification", () => {
    const bg = { run_in_background: "true" };
    let r = applyHeartbeat(null, agent("PreToolUse", "toolu_a1", bg), facts(0));
    expect(r.subagents.toolu_a1).toMatchObject({ background: true });
    r = applyHeartbeat(
      r,
      agent("PostToolUse", "toolu_a1", bg, { tool_response: { status: "async_launched", agentId: "a5f1" } }),
      facts(1),
    );
    r = applyHeartbeat(r, ev({ hook_event_name: "Stop" }), facts(2));
    expect(r.subagents.toolu_a1).toMatchObject({ background: true, taskId: "a5f1", at: at(0) });
    expect(r.running).toEqual({});
    const byTask = applyHeartbeat(
      r,
      notification({ taskId: "a5f1", summary: 'Agent "x" finished' }),
      facts(3),
    );
    expect(byTask.subagents).toEqual({});
    r = applyHeartbeat(r, notification({ taskId: "a5f1", toolUseId: "toolu_a1" }), facts(3));
    expect(r.subagents).toEqual({});
  });

  it("an Agent with no run_in_background whose end says it launched async stays until its notification; activity lists it", () => {
    // The host runs it async with no such input (RISA-1392): its response, an object or text, says so.
    const responses = [
      { status: "async_launched", agentId: "a7c2" },
      [{ type: "text", text: "Async agent launched successfully.\nagentId: a7c2 (internal ID)" }],
    ];
    for (const tool_response of responses) {
      let r = applyHeartbeat(null, agent("PreToolUse", "toolu_a1"), facts(0));
      expect(r.subagents.toolu_a1).toMatchObject({ background: false });
      r = applyHeartbeat(r, agent("PostToolUse", "toolu_a1", {}, { tool_response }), facts(1));
      r = applyHeartbeat(r, ev({ hook_event_name: "Stop" }), facts(2));
      expect(r.subagents.toolu_a1).toEqual({
        label: "Find the readers",
        type: "Explore",
        model: null,
        at: at(0),
        background: true,
        taskId: "a7c2",
      });
      expect(activityOf(r).subagents).toEqual([
        { label: "Find the readers", type: "Explore", model: null, startedAt: at(0), background: true },
      ]);
      r = applyHeartbeat(r, notification({ taskId: "a7c2", summary: 'Agent "x" finished' }), facts(3));
      expect(r.subagents).toEqual({});
    }
    // A finished one, naming its agent id too, ends at its end.
    let r = applyHeartbeat(null, agent("PreToolUse", "toolu_a2"), facts(0));
    r = applyHeartbeat(
      r,
      agent(
        "PostToolUse",
        "toolu_a2",
        {},
        { tool_response: { status: "completed", agentId: "a9", content: [] } },
      ),
      facts(1),
    );
    expect(r.subagents).toEqual({});
  });

  it("each keeps at most 20, the oldest going; a new pid starts both empty", () => {
    let r = null;
    for (let i = 1; i <= 21; i++) {
      r = applyHeartbeat(r, agent("PreToolUse", `toolu_a${i}`, { run_in_background: true }), facts(i));
      r = applyHeartbeat(r, bash("PreToolUse", `toolu_b${i}`), facts(i));
      r = applyHeartbeat(r, bash("PostToolUse", `toolu_b${i}`), facts(i));
    }
    expect(Object.keys(r.subagents)).toHaveLength(20);
    expect(r.subagents).not.toHaveProperty("toolu_a1");
    expect(r.subagents).toHaveProperty("toolu_a21");
    expect(Object.keys(r.background)).toHaveLength(20);
    expect(r.background).not.toHaveProperty("toolu_b1");
    expect(r.background).toHaveProperty("toolu_b21");
    const fresh = applyHeartbeat(r, ev({ hook_event_name: "PreToolUse", tool_name: "Read" }), {
      ...facts(30),
      pid: PID + 1,
    });
    expect([fresh.background, fresh.subagents]).toEqual([{}, {}]);
  });
});

describe("the user's prompts", () => {
  const facts = (min = 0) => ({ session: "backlog", pid: PID, now: NOW + min * 60_000 });
  const at = (min) => new Date(NOW + min * 60_000).toISOString();
  const prompt = (text, extra = {}) =>
    heartbeatEvent(
      { hook_event_name: "UserPromptSubmit", cwd: "/fixture/main", prompt: text, ...extra },
      LOOPS,
    );
  const stopped = {
    session: "backlog",
    pid: PID,
    agent: null,
    lastStart: at(-5),
    lastEnd: at(-4),
    stoppedAt: at(-3),
    running: { t1: { tool: "Bash", at: at(-5) } },
    seen: {},
  };

  it("a typed prompt sets promptAt on the session's record and changes nothing else", () => {
    const r = applyHeartbeat(stopped, prompt("land the fix"), facts());
    expect(r.promptAt).toBe(at(0));
    expect(r).toMatchObject({
      lastStart: stopped.lastStart,
      lastEnd: stopped.lastEnd,
      stoppedAt: stopped.stoppedAt,
      running: stopped.running,
    });
  });

  it("a notification and another session's or an agent's message are a wake; a subagent's input and an empty prompt are none", () => {
    expect(prompt("hi", { agent_id: "ab12" })).toBeNull();
    for (const text of [
      "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>",
      'Another Claude session sent a message:\n<cross-session-message from="prd-x">done</cross-session-message>',
      "Another Claude session sent a message:\nThe wave has landed.\n\nThis came from another Claude session",
      '<agent-message from="a2f84c3da">report</agent-message>',
      "  <system-reminder>wake</system-reminder>",
    ])
      expect(prompt(text)).toMatchObject({ type: "wake", prompted: false });
    expect(prompt("")).toBeNull();
    expect(prompt(undefined)).toBeNull();
    // A typed prompt that merely mentions a tag is still typed.
    expect(prompt("what is a <task-notification>?")?.type).toBe("prompt");
    expect(prompt("why does it say Another Claude session sent a message: ?")?.type).toBe("prompt");
  });

  it("mail Risa put in while a turn ran is a wake, whoever sent it; the user's own word is typed (RISA-6286)", () => {
    const peer = { id: "m1", from: { project: "lamp", session: "coordinator", machine: "tern" }, text: "hi" };
    const claim = { id: "m2", via: "console", from: { project: "lamp", machine: "tern" }, text: "hi" };
    for (const [m, box] of [
      [peer, "session"],
      [claim, "session"],
      [peer, "project"],
    ])
      expect(prompt(inboxText([m], {}, NOW, { box })), box).toMatchObject({ type: "wake", prompted: false });
    expect(prompt("Messages from other people: where are they?")?.type).toBe("prompt");
  });

  it("what a driver puts in by itself is a wake: its carry-on turn, and what an earlier turn still owes (RISA-6383)", () => {
    const owed = owedTexts();
    owed.give("t1", { own: "land the fix", opens: true, named: true });
    owed.inTurn("t1", "turn-1");
    owed.ended("turn-1", "refused");
    for (const text of [CARRY_ON_TEXT, owed.opening()])
      expect(prompt(text), text).toMatchObject({ type: "wake", prompted: false });
    expect(prompt("No new messages arrived? Look again.")?.type).toBe("prompt");
  });

  it("the prompt the session was opened with is a wake, words before it or not; the next one is typed (RISA-6286)", () => {
    const opening = `You are the builder for "jar".\n\n${"- Keep the rules.\n".repeat(60)}Start by reading the plan.`;
    const openedWith = promptMark(opening);
    const event = (text) =>
      heartbeatEvent(
        { hook_event_name: "UserPromptSubmit", cwd: "/fixture/main", prompt: text },
        LOOPS,
        openedWith,
      );
    for (const text of [opening, `${opening}\n`, `Another program's preface.\n\n${opening}`])
      expect(applyHeartbeat(null, event(text), facts())).toMatchObject({ busyAt: at(0), promptAt: null });
    expect(event("Start by reading the plan.")?.type).toBe("prompt");
    expect(prompt(opening)?.type).toBe("prompt");
    expect(promptMark(" \n")).toBe("");
  });

  it("a wake sets busyAt but never promptAt; a typed prompt sets both", () => {
    for (const text of [
      "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>",
      'Another Claude session sent a message:\n<cross-session-message from="prd-x">done</cross-session-message>',
    ]) {
      const r = applyHeartbeat({ ...stopped, promptAt: at(-10) }, prompt(text), facts());
      expect(r).toMatchObject({ busyAt: at(0), promptAt: at(-10), stoppedAt: stopped.stoppedAt });
      expect(r.running).toEqual(stopped.running);
    }
    const typed = applyHeartbeat(stopped, prompt("go"), facts(1));
    expect(typed).toMatchObject({ busyAt: at(1), promptAt: at(1) });
  });

  it("a start after a stop sets busyAt and clears stoppedAt; a start mid-turn keeps busyAt", () => {
    const start = (id) =>
      heartbeatEvent({ hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: id }, LOOPS);
    let r = applyHeartbeat({ ...stopped, busyAt: at(-6) }, start("t2"), facts(1));
    expect(r).toMatchObject({ busyAt: at(1), stoppedAt: null, lastStart: at(1) });
    r = applyHeartbeat(r, start("t3"), facts(2));
    expect(r).toMatchObject({ busyAt: at(1), lastStart: at(2) });
  });

  it("a permission Notification sets waitingAt, idle_prompt is none, and the next start clears it", () => {
    const note = (kind, extra = {}) =>
      heartbeatEvent(
        {
          hook_event_name: "Notification",
          notification_type: kind,
          message: "Claude needs your permission",
          ...extra,
        },
        LOOPS,
      );
    expect(note("idle_prompt")).toBeNull();
    expect(note("auth_success")).toBeNull();
    expect(note(undefined)).toBeNull();
    expect(note("elicitation_dialog")?.type).toBe("notify");
    const busy = { ...stopped, stoppedAt: null, busyAt: at(-2) };
    let r = applyHeartbeat(busy, note("permission_prompt"), facts());
    expect(r).toMatchObject({ waitingAt: at(0), stoppedAt: null, busyAt: at(-2), running: busy.running });
    const start = heartbeatEvent(
      { hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "t2" },
      LOOPS,
    );
    r = applyHeartbeat(r, start, facts(1));
    expect(r).toMatchObject({ waitingAt: null, busyAt: at(-2) });
    // A stop, a prompt or a wake clears it too.
    for (const e of [
      heartbeatEvent({ hook_event_name: "Stop" }, LOOPS),
      prompt("go"),
      prompt("<agent-message>x"),
    ])
      expect(applyHeartbeat({ ...busy, waitingAt: at(0) }, e, facts(1)).waitingAt).toBeNull();
  });

  it("later events keep promptAt; an answered AskUserQuestion sets it", () => {
    let r = applyHeartbeat(stopped, prompt("go"), facts());
    const start = heartbeatEvent(
      { hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "t2" },
      LOOPS,
    );
    r = applyHeartbeat(r, start, facts(1));
    expect(r).toMatchObject({ promptAt: at(0), stoppedAt: null, lastStart: at(1) });
    r = applyHeartbeat(r, heartbeatEvent({ hook_event_name: "Stop" }, LOOPS), facts(2));
    expect(r).toMatchObject({ promptAt: at(0), stoppedAt: at(2) });
    const ask = { hook_event_name: "PostToolUse", tool_name: "AskUserQuestion", tool_use_id: "t3" };
    r = applyHeartbeat(r, heartbeatEvent(ask, LOOPS), facts(3));
    expect(r.promptAt).toBe(at(3));
    // A subagent's poll is not the user at the session.
    const sub = applyHeartbeat(null, heartbeatEvent({ ...ask, agent_id: "ab12" }, LOOPS), facts(4));
    expect(sub.promptAt).toBeNull();
  });

  it("lastPrompt: the newest live session's promptAt, a stale pid skipped, else null", () => {
    const dir = realpathSync(tempDir("heartbeat-prompt-"));
    try {
      expect(lastPrompt(dir, [{ name: "backlog", pid: PID }])).toBeNull();
      const put = (session, file, r) => {
        mkdirSync(join(dir, session), { recursive: true });
        writeFileSync(join(dir, session, file), JSON.stringify(r));
      };
      put("backlog", "session.json", { pid: PID, agent: null, promptAt: at(1) });
      put("plan-x", "session.json", { pid: 42, agent: null, promptAt: at(5) });
      put("prd-y", "session.json", { pid: 7, agent: null, promptAt: at(9) });
      put("plan-x", "ab12.json", { pid: 42, agent: "ab12", promptAt: at(20) });
      const live = [
        { name: "backlog", pid: PID },
        { name: "plan-x", pid: 42 },
        { name: "prd-y", pid: 8 },
      ];
      expect(lastPrompt(dir, live)).toBe(at(5));
      expect(lastPrompt(dir, [live[0]])).toBe(at(1));
      expect(lastPrompt(dir, [])).toBeNull();
      expect(lastPrompt(join(dir, "none"), live)).toBeNull();
    } finally {
      removeTemp(dir);
    }
  });

  it("the sessions' settings run the context hook on UserPromptSubmit and Notification", () => {
    const settings = JSON.parse(readFileSync(new URL("../context-settings.json", import.meta.url), "utf8"));
    const command = (event) => settings.hooks[event]?.flatMap((m) => m.hooks.map((h) => h.command));
    for (const event of ["UserPromptSubmit", "Notification"]) {
      expect(command(event)).toEqual(command("PreToolUse"));
      expect(command(event)?.[0]).toMatch(/\$RISA_CONTEXT_HOOK\\?" hook /);
    }
  });

  it("the sessions' settings allow Risa's own lifecycle commands and nothing else (RISA-1208)", () => {
    const settings = JSON.parse(readFileSync(new URL("../context-settings.json", import.meta.url), "utf8"));
    const allow = settings.permissions?.allow ?? [];
    expect(allow).toEqual(
      expect.arrayContaining([
        "Bash(risa rm:*)",
        "Bash(risa land:*)",
        "Bash(risa rotate:*)",
        "Bash(risa end:*)",
      ]),
    );
    for (const rule of allow) expect(rule).toMatch(/^Bash\(risa [a-z-]+:\*\)$/);
  });
});

describe("the hook as a command", () => {
  const roots = [];
  let loops, sessions, beats;
  beforeEach(() => {
    const root = realpathSync(tempDir("heartbeat-"));
    roots.push(root);
    loops = join(root, "main", ".loops");
    sessions = join(loops, ".sessions");
    beats = join(loops, ".heartbeat", "prd-topic");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, "prd-topic.json"),
      JSON.stringify({ pid: PID, started: new Date().toISOString() }),
    );
  });
  afterAll(() => {
    for (const r of roots) removeTemp(r);
  });
  const hook = (input, extra = {}) =>
    runGroup("node", [CONTEXT, "hook"], {
      input: typeof input === "string" ? input : JSON.stringify(input),
      encoding: "utf8",
      env: toolChildEnv({
        PATH: process.env.PATH,
        RISA_SESSIONS_DIR: sessions,
        RISA_SESSION_NAME: "prd-topic",
        RISA_SESSION_PID: String(PID),
        ...extra,
      }),
    });
  const beat = (name) => JSON.parse(readFileSync(join(beats, `${name}.json`), "utf8"));

  it("writes a subagent's start, end and stop, silently", () => {
    const call = {
      agent_id: "ab12",
      agent_type: "general-purpose",
      cwd: join(loops, "topic"),
      tool_name: "Bash",
      tool_use_id: "toolu_1",
      tool_input: { command: `cd ${join(loops, "topic-3")} && pnpm prd check --quick "slice hand-off"` },
    };
    const start = hook({ ...call, hook_event_name: "PreToolUse" });
    expect([start.status, start.stdout, start.stderr]).toEqual([0, "", ""]);
    expect(beat("ab12")).toMatchObject({
      session: "prd-topic",
      pid: PID,
      agent: "ab12",
      worktree: "topic-3",
      running: { toolu_1: { tool: "Bash" } },
      stoppedAt: null,
    });
    // No transcript: PostToolUse still ends the call, and sizing has nothing to say.
    const end = hook({ ...call, hook_event_name: "PostToolUse", tool_response: { stdout: "" } });
    expect([end.status, end.stdout]).toEqual([0, ""]);
    expect(beat("ab12").running).toEqual({});
    expect(beat("ab12").lastEnd).toBeTruthy();
    const stop = hook({ hook_event_name: "SubagentStop", agent_id: "ab12", cwd: call.cwd });
    expect([stop.status, stop.stdout]).toEqual([0, ""]);
    expect(beat("ab12").stoppedAt).toBeTruthy();
    // The session's own call is its own record, its worktree from its cwd.
    hook({
      hook_event_name: "PreToolUse",
      cwd: join(loops, "topic"),
      tool_name: "Read",
      tool_use_id: "toolu_2",
    });
    expect(beat("session")).toMatchObject({ agent: null, worktree: "topic" });
    expect(
      readHeartbeats(join(loops, ".heartbeat"))
        .map((r) => r.agent ?? "session")
        .sort(),
    ).toEqual(["ab12", "session"]);
  });

  it("the session's TaskStop of an agent stops its record; an unknown id, a failed stop or an agent's stop changes none (RISA-1788)", () => {
    const cwd = join(loops, "topic");
    const run = (agent) =>
      hook({
        hook_event_name: "PreToolUse",
        agent_id: agent,
        cwd,
        tool_name: "Bash",
        tool_use_id: `toolu_${agent}`,
      });
    const stop = (id, extra = {}) =>
      hook({
        hook_event_name: "PostToolUse",
        cwd,
        tool_name: "TaskStop",
        tool_use_id: `toolu_stop_${id}`,
        tool_input: { task_id: id },
        tool_response: { message: "stopped" },
        ...extra,
      });
    run("ab12");
    run("cd34");
    const before = beat("cd34");
    for (const r of [
      stop("ab12", { hook_event_name: "PostToolUseFailure" }),
      stop("cd34", { agent_id: "ab12" }),
      stop("ef56"),
    ])
      expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
    expect(existsSync(join(beats, "ef56.json"))).toBe(false);
    expect(beat("ab12")).toMatchObject({ stoppedAt: null, running: { toolu_ab12: { tool: "Bash" } } });
    expect(beat("cd34")).toEqual(before);
    const r = stop("ab12");
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
    const stopped = beat("ab12");
    expect(stopped.stoppedAt).toBeTruthy();
    expect(stopped.running).toEqual({});
    expect(beat("cd34").stoppedAt).toBeNull();
  });

  it("a typed prompt writes the session's promptAt and prints nothing", () => {
    const r = hook({ hook_event_name: "UserPromptSubmit", cwd: join(loops, "topic"), prompt: "go on" });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
    expect(beat("session")).toMatchObject({ agent: null, stoppedAt: null, running: {} });
    expect(beat("session").promptAt).toBeTruthy();
    const note = hook({ hook_event_name: "UserPromptSubmit", prompt: "<task-notification>x" });
    expect([note.status, note.stdout]).toEqual([0, ""]);
  });

  it("a permission Notification writes the session's waitingAt and prints nothing; its next start clears it", () => {
    const cwd = join(loops, "topic");
    hook({ hook_event_name: "PreToolUse", cwd, tool_name: "Read", tool_use_id: "toolu_1" });
    const r = hook({
      hook_event_name: "Notification",
      cwd,
      notification_type: "permission_prompt",
      message: "Claude needs your permission to use Bash",
    });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
    expect(beat("session").waitingAt).toBeTruthy();
    expect(beat("session").running).toHaveProperty("toolu_1");
    const idle = hook({
      hook_event_name: "Notification",
      cwd,
      notification_type: "idle_prompt",
      message: "x",
    });
    expect([idle.status, idle.stdout]).toEqual([0, ""]);
    expect(beat("session").waitingAt).toBeTruthy();
    hook({ hook_event_name: "PreToolUse", cwd, tool_name: "Read", tool_use_id: "toolu_2" });
    expect(beat("session").waitingAt).toBeNull();
  });

  it("a subagent's permission Notification sets the session's waitingAt; its next tool start clears it", () => {
    const cwd = join(loops, "topic");
    hook({ hook_event_name: "PreToolUse", cwd, tool_name: "Agent", tool_use_id: "toolu_1" });
    const sub = { agent_id: "ab12", agent_type: "general-purpose", cwd };
    hook({ ...sub, hook_event_name: "Notification", notification_type: "permission_prompt", message: "x" });
    expect(beat("session").waitingAt).toBeTruthy();
    expect(beat("ab12").waitingAt).toBeTruthy();
    hook({ ...sub, hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "toolu_s1" });
    expect(beat("session").waitingAt).toBeNull();
    expect(beat("ab12").waitingAt).toBeNull();
    expect(beat("session").running).toHaveProperty("toolu_1");
  });

  it("bad input, or no live session, exits 0 silently and writes nothing", () => {
    for (const bad of [
      "not json",
      "",
      "[]",
      JSON.stringify({ hook_event_name: "PreToolUse", agent_id: "../../x" }),
    ]) {
      const r = hook(bad);
      expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
    }
    const stale = hook({ hook_event_name: "PreToolUse", tool_name: "Read" }, { RISA_SESSION_PID: "77" });
    expect([stale.status, stale.stdout]).toEqual([0, ""]);
    const none = hook({ hook_event_name: "PreToolUse", tool_name: "Read" }, { RISA_SESSIONS_DIR: "" });
    expect([none.status, none.stdout]).toEqual([0, ""]);
    expect(existsSync(beats) ? readdirSync(beats).filter((f) => f.endsWith(".json")) : []).toEqual([]);
  });

  it("an unwritable heartbeat folder never fails the call", () => {
    mkdirSync(join(loops, ".heartbeat"), { recursive: true });
    writeFileSync(beats, "a file where the folder goes");
    const r = hook({ hook_event_name: "PreToolUse", agent_id: "ab12", tool_name: "Read" });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
  });
});

describe("standing sessions tag their Claude ids", () => {
  const roots = [];
  let loops, sessions, log;
  const put = (name, record) =>
    writeFileSync(
      join(sessions, `${name}.json`),
      JSON.stringify({ pid: PID, started: new Date().toISOString(), ...record }),
    );
  const record = (name) => JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8"));
  beforeEach(() => {
    const root = realpathSync(tempDir("heartbeat-tag-"));
    roots.push(root);
    loops = join(root, "main", ".loops");
    sessions = join(loops, ".sessions");
    log = join(root, "run-log.jsonl");
    mkdirSync(sessions, { recursive: true });
  });
  afterAll(() => {
    for (const r of roots) removeTemp(r);
  });
  const env = (name, extra = {}) =>
    toolChildEnv({
      PATH: process.env.PATH,
      RISA_SESSIONS_DIR: sessions,
      RISA_SESSION_NAME: name,
      RISA_SESSION_PID: String(PID),
      RISA_RUN_LOG: log,
      ...extra,
    });
  const call = (id, extra = {}) => ({
    hook_event_name: "PreToolUse",
    session_id: id,
    transcript_path: `/fixture/claude/projects/-fixture-main/${id}.jsonl`,
    cwd: "/fixture/main",
    tool_name: "Read",
    tool_use_id: `toolu_${id}`,
    ...extra,
  });
  const hook = (name, input, extra = {}) =>
    runGroup("node", [CONTEXT, "hook"], {
      input: JSON.stringify(input),
      encoding: "utf8",
      env: env(name, extra),
    });
  const events = (file = log) =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
          .filter((e) => e.kind === "session-claude")
      : [];

  it("a backlog record's two calls with one id write one event; a new id (a /clear) writes a second", () => {
    put("backlog", { kind: "backlog" });
    for (const id of ["c1", "c1"]) expect(hook("backlog", call(id)).status).toBe(0);
    expect(events()).toEqual([
      expect.objectContaining({
        kind: "session-claude",
        sessionKind: "backlog",
        name: "backlog",
        id: "c1",
        transcript: "/fixture/claude/projects/-fixture-main/c1.jsonl",
      }),
    ]);
    expect(record("backlog").claudeTagged).toBe("c1");
    hook("backlog", call("c2", { hook_event_name: "UserPromptSubmit", prompt: "/clear" }));
    expect(events().map((e) => e.id)).toEqual(["c1", "c2"]);
    expect(record("backlog").claudeTagged).toBe("c2");
  });

  it("inbox, tender and coordinator records tag too; a tender recorded as backlog keeps its name as kind", () => {
    put("inbox", { kind: "inbox" });
    put("coordinator", { kind: "coordinator" });
    put("tender", { kind: "backlog" });
    hook("inbox", call("i1"));
    hook("coordinator", call("k1", { hook_event_name: "Notification", notification_type: "idle_prompt" }));
    hook("tender", call("t1"));
    expect(events().map((e) => [e.sessionKind, e.name, e.id])).toEqual([
      ["inbox", "inbox", "i1"],
      ["coordinator", "coordinator", "k1"],
      ["tender", "tender", "t1"],
    ]);
  });

  it("with no RISA_RUN_LOG the event goes to .run-log.jsonl beside the sessions folder", () => {
    put("inbox", { kind: "inbox" });
    hook("inbox", call("i1"), { RISA_RUN_LOG: "" });
    expect(events(join(loops, ".run-log.jsonl")).map((e) => e.id)).toEqual(["i1"]);
    expect(events()).toEqual([]);
  });

  it("two calls at once with one new id leave its event in the log", async () => {
    put("backlog", { kind: "backlog" });
    const run = () =>
      new Promise((done) => {
        const child = spawnGroup("node", [CONTEXT, "hook"], {
          env: env("backlog"),
          stdio: ["pipe", "ignore", "ignore"],
        });
        child.on("exit", done);
        child.stdin?.end(JSON.stringify(call("c1")));
      });
    await Promise.all([run(), run()]);
    const ids = events().map((e) => e.id);
    expect(ids.length).toBeGreaterThanOrEqual(1);
    expect(ids.length).toBeLessThanOrEqual(2);
    expect(new Set(ids)).toEqual(new Set(["c1"]));
    expect(record("backlog").claudeTagged).toBe("c1");
    // Already in the log under that id: the next call stores it and appends none.
    writeFileSync(
      join(sessions, "backlog.json"),
      JSON.stringify({ ...record("backlog"), claudeTagged: undefined }),
    );
    hook("backlog", call("c1"));
    expect(events().length).toBe(ids.length);
    expect(record("backlog").claudeTagged).toBe("c1");
  });

  it("a slice or prd record, a subagent's call and a hook of another pid write none", () => {
    put("slice-topic-3", { kind: "slice", topic: "topic" });
    put("prd-topic", { kind: "prd", topic: "topic" });
    put("backlog", { kind: "backlog" });
    hook("slice-topic-3", call("s1"));
    hook("prd-topic", call("p1"));
    hook("backlog", call("b1", { agent_id: "ab12", agent_type: "Explore" }));
    hook("backlog", call("b2"), { RISA_SESSION_PID: "77" });
    expect(events()).toEqual([]);
    expect(record("backlog").claudeTagged).toBeUndefined();
    expect(record("prd-topic").claudeTagged).toBeUndefined();
  });

  it("an unwritable run log leaves claudeTagged as it was, and the call still succeeds", () => {
    put("backlog", { kind: "backlog", claudeTagged: "c0" });
    writeFileSync(join(loops, "a-file"), "where the log's folder goes");
    const r = hook("backlog", call("c1"), { RISA_RUN_LOG: join(loops, "a-file", "run-log.jsonl") });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
    expect(record("backlog").claudeTagged).toBe("c0");
  });

  it("claudeTag: the fields for a new id of a standing record, else null", () => {
    const input = call("c1");
    expect(claudeTag({ kind: "backlog" }, "backlog", input)).toEqual({
      sessionKind: "backlog",
      name: "backlog",
      id: "c1",
      transcript: input.transcript_path,
    });
    expect(claudeTag({ kind: "backlog", claudeTagged: "c1" }, "backlog", input)).toBeNull();
    expect(claudeTag({ kind: "slice" }, "slice-demo-1", input)).toBeNull();
    expect(claudeTag({ kind: "backlog" }, "backlog", { ...input, session_id: undefined })).toBeNull();
    expect(claudeTag({ kind: "backlog" }, "backlog", { ...input, agent_id: "ab12" })).toBeNull();
    expect(claudeTag(null, "backlog", input)).toBeNull();
  });
});
