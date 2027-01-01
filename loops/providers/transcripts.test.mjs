// What the programs wrote, through the door: a log's size, its newest event, a subagent's log, where
// the logs are, what they say of their use, and a hook's input. All text is fictional.
import { chmodSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { adapterFor, hookInput } from "./door.ts";

const { wrote } = adapterFor("claude");
const codex = adapterFor("codex").wrote;
const NOW = Date.parse("2027-01-15T12:00:00Z");
const msAgo = (/** @type {number} */ min) => NOW - min * 60_000;
const ago = (/** @type {number} */ min) => new Date(msAgo(min)).toISOString();
const jsonl = (/** @type {(object | string)[]} */ ...lines) =>
  lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n");

/** A log of LINES. @param {(object | string)[]} lines */
function logOf(...lines) {
  const file = join(testTempDir("transcripts-"), "s1.jsonl");
  writeFileSync(file, jsonl(...lines));
  return file;
}
const put = (/** @type {string} */ file, /** @type {string} */ text) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};

describe("a log's size", () => {
  const used = (/** @type {number} */ input, read = 0, create = 0, more = {}) => ({
    type: "assistant",
    message: {
      usage: {
        input_tokens: input,
        cache_read_input_tokens: read,
        cache_creation_input_tokens: create,
        output_tokens: 999,
      },
    },
    ...more,
  });
  const half = '{"type":"assistant","message":{"usage":{"input_tokens":7';
  const side = used(9, 0, 0, { isSidechain: true });

  it.each([
    [
      "input, cache read and cache creation of the last reply",
      [used(1, 2, 3), { type: "user" }, used(10, 20_000, 300)],
      20_310,
    ],
    ["none for an empty log", [], null],
    ["none for lines without usage", [{ type: "user", usage: 1 }, '{"type":"assistant"}'], null],
    ["a half-written last line skipped", [used(5), half], 5],
    ["none when a half-written line is the only one", [half], null],
    ["a client-made all-zero usage skipped", [used(5), used(0)], 5],
    ["a subagent's line skipped", [used(5), side], 5],
    ["found far from the end", [used(5), { type: "user", text: "x".repeat(700_000) }], 5],
  ])("%s", (_, lines, size) => {
    expect(wrote.size(logOf(...lines))).toBe(size);
  });

  it("counts a subagent's lines in its own log", () => {
    expect(wrote.size(logOf(side), { agent: true })).toBe(9);
  });
});

describe("the model a log's last answer came from", () => {
  const by = (/** @type {string} */ model, more = {}) => ({ type: "assistant", message: { model }, ...more });
  it.each([
    [
      "the last answer's, after a switch",
      [by("claude-sonnet-5-6"), by("claude-opus-5-6")],
      "claude-opus-5-6",
    ],
    ["none before an answer", [{ type: "user", message: { content: "bake" } }], null],
    ["a client-made message skipped", [by("claude-opus-5-6"), by("<synthetic>")], "claude-opus-5-6"],
    [
      "a subagent's skipped",
      [by("claude-opus-5-6"), by("claude-haiku-5-5", { isSidechain: true })],
      "claude-opus-5-6",
    ],
    [
      "found far from the end",
      [by("claude-opus-5-6"), { type: "user", text: "x".repeat(700_000) }],
      "claude-opus-5-6",
    ],
  ])("%s", (_, lines, model) => {
    expect(wrote.model({ transcript: logOf(...lines) })).toBe(model);
  });
});

describe("a log that ends on a notification", () => {
  const NOTE = "<task-notification>\n<task-id>b1</task-id>";
  const reply = (/** @type {number} */ min) => ({
    type: "assistant",
    timestamp: ago(min),
    message: { content: [] },
  });
  const queued = (/** @type {number} */ min, content = NOTE) => ({
    type: "queue-operation",
    operation: "enqueue",
    timestamp: ago(min),
    content,
  });
  const prompt = (/** @type {number} */ min, content = NOTE) => ({
    type: "user",
    timestamp: ago(min),
    message: { content },
  });

  it.each([
    ["queued", [reply(20), queued(11)], msAgo(11)],
    ["delivered as a prompt", [reply(20), queued(11), prompt(11)], msAgo(11)],
    [
      "another session's message",
      [reply(20), prompt(11, 'Another Claude session sent a message:\n<cross-session-message from="x">hi')],
      msAgo(11),
    ],
    [
      "another session's message with no tag",
      [reply(20), prompt(11, "Another Claude session sent a message:\nThe wave has landed.")],
      msAgo(11),
    ],
    ["an agent's message", [reply(20), queued(11, '<agent-message from="a1">done')], msAgo(11)],
    ["a cut first line and junk skipped", ['ype":"assistant"}', "not json", queued(11)], msAgo(11)],
    ["none once a reply follows", [queued(11), reply(10)], null],
    ["none with a plain prompt", [reply(20), prompt(15, "a plain prompt")], null],
    ["none in an empty log", [], null],
  ])("%s", (_, lines, at) => {
    expect(wrote.notifiedAt(logOf(...lines))).toBe(at);
  });

  it("none without a log", () => {
    expect(wrote.notifiedAt(join(testTempDir("transcripts-"), "gone.jsonl"))).toBeNull();
  });
});

describe("a subagent's log", () => {
  const at = (/** @type {object} */ input) =>
    wrote.agentLog(/** @type {NonNullable<ReturnType<typeof hookInput>>} */ (hookInput(input)));

  it("is beside its session's, or where its hook says", () => {
    const own = "/p/s1/subagents/agent-abc.jsonl";
    expect(at({ agent_id: "abc", transcript_path: "/p/s1.jsonl" })).toBe(own);
    expect(at({ agent_id: "agent-abc", transcript_path: "/p/s1.jsonl" })).toBe(own);
    expect(at({ agent_id: "abc", transcript_path: own })).toBe(own);
    expect(at({ agent_id: "abc", agent_transcript_path: "/x/a.jsonl" })).toBe("/x/a.jsonl");
    expect(at({ agent_id: "../up", transcript_path: "/p/s1.jsonl" })).toBeNull();
    expect(at({ agent_id: "abc" })).toBeNull();
  });
});

describe("where the logs are", () => {
  const said = jsonl(
    { type: "user", timestamp: ago(9), gitBranch: "side/fern", message: { content: "Water the ferns" } },
    {
      type: "assistant",
      timestamp: ago(8),
      message: { id: "m1", model: "claude-x", usage: { input_tokens: 3, output_tokens: 4 }, content: [] },
    },
  );

  it("Claude's are in a folder a working folder, in the account's own", () => {
    const home = testTempDir("transcripts-home-");
    const root = wrote.root({ CLAUDE_CONFIG_DIR: home });
    expect(root).toBe(join(home, "projects"));
    const folder = join(root, wrote.folderName("/w/fern/.loops/pot"));
    const log = put(join(folder, "s1.jsonl"), said);
    const helper = put(join(folder, "s1", "subagents", "agent-a.jsonl"), said);
    put(join(folder, "s1", "subagents", "agent-a.meta.json"), '{"description":"count leaves"}');
    expect(wrote.folders(root, "/w/fern/.loops")).toEqual([{ folder, name: "pot" }]);
    expect(wrote.logs(folder)).toEqual([
      { path: helper, session: log },
      { path: log, session: log },
    ]);
    expect(wrote.logs(folder, { agents: false })).toEqual([{ path: log, session: log }]);
    expect(wrote.agentLogs(log)).toEqual([helper]);
    expect(wrote.described(helper)).toBe("count leaves");
    expect(wrote.place(log).branch).toBe("side/fern");
    expect(wrote.opening(log)).toEqual({ prompt: "Water the ferns", start: ago(9) });
    expect([wrote.has(root, "/w/fern/.loops/pot"), wrote.has(root, "/w/fern")]).toEqual([true, false]);
    expect([
      wrote.has(root, "/w/fern/.loops/pot", "s1"),
      wrote.has(root, "/w/fern/.loops/pot", "s2"),
    ]).toEqual([true, false]);
    for (const [file, min] of /** @type {[string, number][]} */ ([
      [log, 60],
      [helper, 5],
    ]))
      utimesSync(file, new Date(msAgo(min)), new Date(msAgo(min)));
    expect(wrote.logs(folder, { since: msAgo(30) }).map((l) => l.path)).toEqual([helper]);
    expect(wrote.under(root, msAgo(30))).toEqual([helper]);
  });

  it("says which folder it couldn't list, and says nothing of one that isn't there", () => {
    const root = testTempDir("transcripts-shut-");
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(wrote.folders(join(root, "none"), "/w/fern/.loops")).toEqual([]);
      expect(said).not.toHaveBeenCalled();
      chmodSync(root, 0o300);
      expect(wrote.folders(root, "/w/fern/.loops")).toEqual([]);
      expect(said).toHaveBeenCalledWith(expect.stringContaining(root));
    } finally {
      chmodSync(root, 0o700);
      said.mockRestore();
    }
  });

  it("Codex's are in none: each says where it ran, in a first line longer than the head too", () => {
    const home = testTempDir("transcripts-codex-");
    const log = put(
      join(home, "sessions", "2027", "01", "15", "rollout-2027-01-15T11-00-00-t1.jsonl"),
      jsonl(
        {
          timestamp: ago(9),
          type: "session_meta",
          payload: {
            id: "t1",
            cwd: "/w/fern/.loops/pot",
            git: { branch: "side/fern" },
            rules: "x".repeat(70_000),
          },
        },
        {
          timestamp: ago(8),
          type: "event_msg",
          payload: {
            type: "token_count",
            info: {
              last_token_usage: {
                input_tokens: 10,
                cached_input_tokens: 4,
                output_tokens: 5,
                reasoning_output_tokens: 2,
              },
            },
          },
        },
      ),
    );
    expect(codex.roots({ CODEX_HOME: home })).toEqual([home]);
    expect(codex.loose(home)).toEqual([log]);
    expect(codex.folders(home, "/w/fern/.loops")).toEqual([]);
    expect(codex.place(log)).toEqual({ cwd: "/w/fern/.loops/pot", branch: "side/fern" });
    expect(codex.place(log, { whole: false }).cwd).toBeNull();
    expect(codex.usage(log).replies).toEqual([
      expect.objectContaining({ id: `${log}#0`, input: 6, cacheRead: 4, output: 5, cacheWrite: 0 }),
    ]);
    expect([codex.has(home, "/w/fern/.loops/pot"), codex.has(home, "/w/fern")]).toEqual([true, false]);
  });
});

describe("a hook's input", () => {
  it("is read in one place, its windows' resets in ms", () => {
    const c = hookInput(
      JSON.stringify({
        hook_event_name: "StopFailure",
        session_id: "s",
        error: "rate_limit",
        agent_id: "agent-x",
        rate_limits: { five_hour: { used_percentage: 40, resets_at: 9 }, seven_day: {} },
      }),
    );
    expect(c).toMatchObject({ event: "StopFailure", sessionId: "s", error: "rate_limit", agent: "x" });
    expect(c?.windows).toEqual({ fiveHour: { percent: 40, resetsAt: 9000 } });
    expect([hookInput("nope"), hookInput("[]")]).toEqual([null, null]);
  });
});
