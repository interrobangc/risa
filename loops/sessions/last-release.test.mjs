// The last release's sessions code beside this one's (RISA-5020, RISA-5027): a running session keeps its
// hooks, and a peer on that release reads and writes the same files. Each release runs the same inputs in
// a process of its own; what they say and write is compared, never a stored copy (last-release.ts).
import { describe, expect, it } from "vitest";
import { besideRelease } from "../test-support/last-release.ts";

/** The last release before the watch, the heartbeat and the record were cut into modules. */
const OLD = "v0.43.1";
const NOW = Date.parse("2026-12-23T12:00:00Z");
const PID = 99_999_999;

/**
 * Run in each release (argv: its sessions folder, a folder of its own files, then REST): one JSON value on
 * stdout. BASE is emptied for each row, so both releases write at the same paths.
 */
const HEAD = `
  const fs = require("node:fs"), { join } = require("node:path");
  const [code, base, ...rest] = process.argv.slice(1);
  const from = (f) => import(join(code, f));
  const sessions = join(base, ".loops", ".sessions");
  const fresh = () => { fs.rmSync(base, { recursive: true, force: true }); fs.mkdirSync(sessions, { recursive: true }); };
  const files = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort().map((f) => [f.slice(base.length), fs.readFileSync(f, "utf8")]));
  const env = (name) => ({ ...process.env, RISA_SESSIONS_DIR: sessions, RISA_SESSION_NAME: name, RISA_SESSION_PID: "${PID}" });
`;

const { both } = besideRelease(OLD, HEAD);

describe(`beside ${OLD}`, () => {
  // The limits are the test's own, a subagent's each release's constants, and no words are compared: a later
  // change of a default or of a reminder's words is free (RISA-5045).
  it("tells each kind the same step at each limit, and keeps the same size record", () => {
    const kinds = ["prd", "plan", "backlog", "inbox", "tender", "coordinator", "side"];
    const [before, now] = both(
      `
      const { hookTurn } = await from("context.ts");
      const { LOOP_SOFT, LOOP_HARD } = await from(fs.existsSync(join(code, "context-size.ts")) ? "context-size.ts" : "context.ts");
      const limits = { RISA_CONTEXT_LIMIT: "120000", RISA_CONTEXT_URGENT_LIMIT: "160000", RISA_CONTEXT_HARD_LIMIT: "220000" };
      const say = [];
      const row = (kind, sizes, { record = {}, agent } = {}) => {
        fresh();
        const name = kind + "-acme", log = join(base, "s1.jsonl");
        fs.writeFileSync(join(sessions, name + ".json"), JSON.stringify({ pid: ${PID}, kind, started: "2026-12-23T10:00:00Z", ...record }));
        const agents = join(base, "s1", "subagents");
        fs.mkdirSync(agents, { recursive: true });
        const told = sizes.map((size, i) => {
          const line = JSON.stringify({ type: "assistant", isSidechain: Boolean(agent), message: { usage: { input_tokens: size } } });
          fs.writeFileSync(agent ? join(agents, "agent-" + agent + ".jsonl") : log, line);
          const input = JSON.stringify({ transcript_path: log, ...(agent ? { agent_id: agent } : {}) });
          const said = hookTurn(input, { ...env(name), ...limits }, ${NOW} + i * 3600000);
          return { ...said.told, spoke: said.output !== "" };
        });
        say.push({ name, agent, told, kept: files(join(base, ".loops", ".context")) });
      };
      const sizes = [50000, 100000, 130000, 170000, 230000, 260000, 310000];
      for (const kind of JSON.parse(rest[0])) row(kind, sizes);
      row("prd", [300000, 40000, 280000, 45000], { record: { builder: true, sessionId: "c1" } });
      row("prd", [LOOP_SOFT - 1, LOOP_SOFT + 1, LOOP_HARD + 1], { agent: "ab12" });
      return say;`,
      JSON.stringify(kinds),
    );
    const agents = (/** @type {any[]} */ rows) => rows.filter((r) => r.agent);
    const steps = (/** @type {any[]} */ rows) =>
      rows.map((r) => r.told.map((/** @type {any} */ t) => [t.to, t.kind, t.spoke]));
    const fields = (/** @type {any[]} */ rows) =>
      rows.map((r) => Object.entries(r.kept).map(([f, text]) => [f, Object.keys(JSON.parse(text)).sort()]));
    // A coordinator has had no hard limit since RISA-5877: past where that one stood it is told what it is past its
    // urgent limit, each time, and its record is the same but for when it passed the hard one.
    const at = "coordinator";
    const own = (/** @type {any[]} */ rows) => rows.filter((r) => !r.agent && !r.name.startsWith(at));
    expect(own(now)).toEqual(own(before));
    const its = (/** @type {any[]} */ rows) => rows.filter((r) => r.name.startsWith(at));
    const coordinator = (/** @type {any[]} */ rows) => steps(its(rows))[0];
    const records = (/** @type {any[]} */ rows) =>
      its(rows).map((r) =>
        Object.entries(r.kept).map(([f, text]) => {
          const { hardOverAt: _, ...kept } = JSON.parse(text);
          return [f, kept];
        }),
      );
    const hard = coordinator(before).findIndex((/** @type {any[]} */ [, kind]) => kind === "hard");
    expect(hard).toBeGreaterThan(0);
    expect(coordinator(now).slice(0, hard)).toEqual(coordinator(before).slice(0, hard));
    const past = coordinator(now).slice(hard);
    expect(past).toEqual(past.map(() => [at, "urgent", true]));
    expect(records(now)).toEqual(records(before));
    expect(steps(agents(now))).toEqual(steps(agents(before)));
    expect(fields(agents(now))).toEqual(fields(agents(before)));
    // Every kind spoke, and so did the builder and the subagent: the rows compare steps, not silence.
    const spoke = before.flatMap((/** @type {any} */ r) => r.told.filter((/** @type {any} */ t) => t.spoke));
    expect(new Set(spoke.map((/** @type {any} */ t) => t.to))).toEqual(
      new Set([
        "orchestrator",
        "planner",
        "backlog",
        "inbox",
        "tender",
        "coordinator",
        "side",
        "builder",
        "loop",
      ]),
    );
  });

  it("writes the same heartbeats and the same run-log event", () => {
    const [before, now] = both(`
      const { recordHeartbeat } = await from("heartbeat.ts");
      fresh();
      const session = { pid: ${PID}, kind: "backlog" };
      fs.writeFileSync(join(sessions, "backlog.json"), JSON.stringify(session));
      const at = { session_id: "c1", transcript_path: join(base, "s1.jsonl"), cwd: base };
      const bash = { tool_name: "Bash", tool_input: { command: "ls", run_in_background: true } };
      const agent = { tool_name: "Agent", tool_input: { description: "Read it", subagent_type: "Explore" } };
      [
        { hook_event_name: "UserPromptSubmit", prompt: "Go on" },
        { hook_event_name: "PreToolUse", tool_use_id: "t1", ...bash },
        { hook_event_name: "PostToolUse", tool_use_id: "t1", ...bash, tool_response: { backgroundTaskId: "b1" } },
        { hook_event_name: "PreToolUse", tool_use_id: "t2", ...agent },
        { hook_event_name: "PreToolUse", tool_use_id: "t3", agent_id: "ab12", agent_type: "Explore", ...bash },
        { hook_event_name: "Notification", notification_type: "permission_prompt", agent_id: "ab12" },
        { hook_event_name: "SubagentStop", agent_id: "ab12" },
        { hook_event_name: "UserPromptSubmit", prompt: "<task-notification><task-id>b1</task-id></task-notification>" },
        { hook_event_name: "Stop" },
      ].forEach((e, i) => recordHeartbeat({ ...at, ...e }, env("backlog"), ${NOW} + i * 1000, session));
      const events = fs.readFileSync(join(base, "run.jsonl"), "utf8").trim().split("\\n").map((l) => ({ ...JSON.parse(l), at: "", time: "" }));
      return { events, record: files(sessions), beats: files(join(base, ".loops", ".heartbeat")) };`);
    expect(now).toEqual(before);
    expect(Object.keys(before.beats)).toHaveLength(2);
    expect(before.events).toHaveLength(1);
  });

  it("writes a record with the same bytes, and each reads and changes the other's", () => {
    const fields = {
      ...{ pid: 4242, kind: "prd", topic: "acme", started: "2026-12-23T10:00:00.123Z", model: "x" },
      ...{
        managed: true,
        builder: true,
        rotating: true,
        rotatingAt: "2026-12-23T11:00:00.000Z",
        sessionId: "c0de",
        headless: "true",
        cli: "codex",
      },
      ...{
        lander: "running",
        landerBack: 3,
        account: "work",
        accountAt: "2026-12-23T09:00:00Z",
        later: "kept",
      },
    };
    const write = `
      const { writeRecord, readRecord, readRecords } = await from(fs.existsSync(join(code, "record.ts")) ? "record.ts" : "sessions.ts");
      if (rest[1] === "first") fresh();
      writeRecord(sessions, "prd-acme", JSON.parse(rest[0]));
      return { read: readRecord(sessions, "prd-acme"), all: readRecords(sessions), files: files(sessions) };`;
    const [before, now] = both(write, JSON.stringify(fields), "first");
    expect(before.read).toEqual(fields);
    expect(now).toEqual(before);
    // The record is this release's now: the old one changes a field, then this one does.
    const [theirs, ours] = both(write, JSON.stringify({ lander: "idle" }), "next");
    expect(theirs.read).toEqual({ ...fields, lander: "idle" });
    expect(ours).toEqual(theirs);
  });
});
