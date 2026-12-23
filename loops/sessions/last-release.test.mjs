// The last release's sessions code beside this one's (RISA-5020, RISA-5027): a running session keeps its
// hooks, and a peer on that release reads and writes the same files. Each release runs the same inputs in
// a process of its own; what they say and write is compared, never a stored copy. The old one is unpacked
// from its tag, so the clone needs its tags: a missing one fails here, never skips.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { childEnv } from "../test-support/test-env.mjs";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";

/** The last release before the watch, the heartbeat and the record were cut into modules. */
const OLD = "v0.43.1";
const REPO = join(import.meta.dirname, "../..");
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

/** @type {string} */ let old;
/** @type {string} */ let files;
/** @type {string} */ let base;
beforeAll(() => {
  old = tempDir("last-release-");
  files = tempDir("last-release-files-");
  base = join(files, "main");
  const script = 'set -o pipefail; git -C "$1" archive "$2" loops backlog package.json | tar -x -C "$3"';
  const r = runGroup("bash", ["-c", script, "unpack", REPO, OLD, old], { encoding: "utf8" });
  expect(r.status, `${OLD} can't be unpacked (git fetch --tags): ${r.stderr}`).toBe(0);
});
afterAll(() => [old, files].forEach(removeTemp));

/** BODY's value in the old release and in this one. @param {string} body @param {string[]} rest */
function both(body, ...rest) {
  return [old, REPO].map((repo) => {
    const code = `${HEAD}(async () => { ${body} })().then((v) => console.log(JSON.stringify(v)));`;
    const r = runGroup(process.execPath, ["-e", code, join(repo, "loops/sessions"), base, ...rest], {
      encoding: "utf8",
      env: childEnv({
        PATH: process.env.PATH,
        HOME: join(base, "home"),
        RISA_CONFIG: process.env.RISA_CONFIG,
        RISA_MACHINE_CONFIG: "",
        RISA_ACCOUNT_STATE: "",
        RISA_RUN_LOG: join(base, "run.jsonl"),
      }),
    });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  });
}

describe(`beside ${OLD}`, () => {
  it("tells each kind the same at each limit, and keeps the same size record", () => {
    const kinds = ["prd", "plan", "backlog", "inbox", "tender", "coordinator", "side"];
    const [before, now] = both(
      `
      const { hookTurn } = await from("context.ts");
      const say = [];
      const row = (kind, sizes, { record = {}, agent } = {}) => {
        fresh();
        const name = kind + "-acme", log = join(base, "s1.jsonl");
        fs.writeFileSync(join(sessions, name + ".json"), JSON.stringify({ pid: ${PID}, kind, started: "2026-12-23T10:00:00Z", ...record }));
        const agents = join(base, "s1", "subagents");
        fs.mkdirSync(agents, { recursive: true });
        sizes.forEach((size, i) => {
          const line = JSON.stringify({ type: "assistant", isSidechain: Boolean(agent), message: { usage: { input_tokens: size } } });
          fs.writeFileSync(agent ? join(agents, "agent-" + agent + ".jsonl") : log, line);
          const input = JSON.stringify({ transcript_path: log, ...(agent ? { agent_id: agent } : {}) });
          say.push([name, size, hookTurn(input, env(name), ${NOW} + i * 3600000)]);
        });
        say.push(files(join(base, ".loops", ".context")));
      };
      const sizes = [50000, 100000, 130000, 180000, 230000, 260000, 310000];
      for (const kind of JSON.parse(rest[0])) row(kind, sizes);
      row("prd", [300000, 40000, 280000, 45000], { record: { builder: true, sessionId: "c1" } });
      row("prd", sizes, { agent: "ab12" });
      return say;`,
      JSON.stringify(kinds),
    );
    expect(now).toEqual(before);
    // Every kind spoke, and so did the builder and the subagent: the rows compare words, not silence.
    const spoke = before.filter((/** @type {any} */ r) => Array.isArray(r) && r[2].told);
    expect(new Set(spoke.map((/** @type {any} */ r) => r[2].told.to))).toEqual(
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
