// The Codex log reader (log.ts): parsing a fictional Codex log, telling it from a
// Claude transcript, and finding logs under a throwaway Codex home. Every log is made up.
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { codexHome } from "../../config/host.ts";
import { codexLogs, findCodexLog, isCodexLog, parseCodexLog } from "./log.ts";
import { testTempDir } from "../../test-support/test-temp.mjs";

const SID = "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001";
const usage = (input, cached, output, reasoning) => ({
  input_tokens: input,
  cached_input_tokens: cached,
  output_tokens: output,
  reasoning_output_tokens: reasoning,
  total_tokens: input + output,
});
const count = (at, last, total) => ({
  timestamp: at,
  type: "event_msg",
  payload: {
    type: "token_count",
    info: { total_token_usage: total, last_token_usage: last, model_context_window: 272000 },
    rate_limits: null,
  },
});
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

const LOG = [
  {
    timestamp: "2026-12-01T10:00:00.000Z",
    type: "session_meta",
    payload: {
      id: SID,
      timestamp: "2026-12-01T10:00:00.000Z",
      cwd: "/work/sample/.loops/demo-1",
      git: { commit_hash: "abc123", branch: "slice/demo/1", repository_url: null },
    },
  },
  { timestamp: "2026-12-01T10:00:01.000Z", type: "turn_context", payload: { model: "gpt-5.1-codex" } },
  {
    timestamp: "2026-12-01T10:00:02.000Z",
    type: "event_msg",
    payload: { type: "token_count", info: null, rate_limits: { primary: null } },
  },
  count("2026-12-01T10:00:05.000Z", usage(1000, 200, 300, 100), usage(1000, 200, 300, 100)),
  // the same usage restated with a rate-limit update: not a new turn
  count("2026-12-01T10:00:06.000Z", usage(1000, 200, 300, 100), usage(1000, 200, 300, 100)),
  { timestamp: "2026-12-01T10:01:00.000Z", type: "turn_context", payload: { model: "gpt-5.2" } },
  { timestamp: "2026-12-01T10:01:01.000Z", type: "response_item", payload: { type: "message" } },
  count("2026-12-01T10:01:05.000Z", usage(5000, 4000, 50, 0), usage(6000, 4200, 350, 100)),
];

describe("parseCodexLog", () => {
  it("gives the session id, folder, model, size and one row per turn, reasoning apart", () => {
    const log = parseCodexLog(jsonl(LOG));
    expect(log).toEqual({
      sessionId: SID,
      cwd: "/work/sample/.loops/demo-1",
      branch: "slice/demo/1",
      model: "gpt-5.2",
      size: 5000,
      prompt: "",
      start: "2026-12-01T10:00:00.000Z",
      turns: [
        {
          at: "2026-12-01T10:00:05.000Z",
          model: "gpt-5.1-codex",
          input: 800,
          cachedInput: 200,
          output: 200,
          reasoning: 100,
        },
        {
          at: "2026-12-01T10:01:05.000Z",
          model: "gpt-5.2",
          input: 1000,
          cachedInput: 4000,
          output: 50,
          reasoning: 0,
        },
      ],
    });
  });

  it("skips an empty or torn last line, and has no size with no turn", () => {
    const torn = jsonl(LOG) + '{"timestamp":"2026-12-01T10:02:00Z","type":"event_msg","pay';
    expect(parseCodexLog(torn).turns).toHaveLength(2);
    expect(parseCodexLog(jsonl(LOG) + "\n\n").turns).toHaveLength(2);
    const bare = parseCodexLog(jsonl(LOG.slice(0, 3)));
    expect(bare.size).toBeNull();
    expect(bare.turns).toEqual([]);
    expect(isCodexLog(jsonl(LOG.slice(0, 1)) + '{"tor')).toBe(true);
  });
});

describe("isCodexLog", () => {
  it("tells a Codex log from a Claude transcript", () => {
    const claude = jsonl([
      { type: "user", sessionId: SID, cwd: "/work/sample", message: { role: "user", content: "hi" } },
      {
        type: "assistant",
        sessionId: SID,
        message: { id: "msg_1", model: "claude-x", usage: { input_tokens: 3, output_tokens: 4 } },
      },
    ]);
    expect(isCodexLog(jsonl(LOG))).toBe(true);
    expect(isCodexLog(claude)).toBe(false);
    expect(isCodexLog("")).toBe(false);
  });
});

describe("finding logs", () => {
  const home = () => {
    const dir = testTempDir("codex-home-");
    const day = join(dir, "sessions", "2026", "12", "01");
    mkdirSync(day, { recursive: true });
    mkdirSync(join(dir, "archived_sessions"));
    const at = (name, folder, when) => {
      const path = join(folder, name);
      writeFileSync(path, jsonl(LOG));
      utimesSync(path, when / 1000, when / 1000);
      return path;
    };
    return {
      dir,
      fresh: at(`rollout-2026-12-01T10-00-00-${SID}.jsonl`, day, Date.parse("2026-12-01T10:00:00Z")),
      old: at(
        "rollout-2026-11-01T09-00-00-0199aaaa-bbbb-7ccc-8ddd-eeeeffff0002.jsonl",
        join(dir, "archived_sessions"),
        Date.parse("2026-11-01T09:00:00Z"),
      ),
      other: at("notes.jsonl", day, Date.parse("2026-12-01T10:00:00Z")),
    };
  };

  it("finds a log by session id under the home", () => {
    const h = home();
    expect(findCodexLog({ sessionId: SID, home: h.dir })).toBe(h.fresh);
    expect(findCodexLog({ sessionId: "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0002", home: h.dir })).toBe(h.old);
    expect(findCodexLog({ sessionId: "0199aaaa-0000-0000-0000-000000000000", home: h.dir })).toBe(null);
  });

  it("lists only the logs changed since a date", () => {
    const h = home();
    expect(codexLogs({ home: h.dir }).sort()).toEqual([h.fresh, h.old].sort());
    expect(codexLogs({ home: h.dir, since: "2026-11-15" })).toEqual([h.fresh]);
    expect(() => codexLogs({ home: h.dir, since: "last tuesday" })).toThrow();
  });

  it("skips a stray file among the day folders, and throws on a folder it can't read", () => {
    const h = home();
    writeFileSync(join(h.dir, "sessions", ".DS_Store"), "");
    writeFileSync(join(h.dir, "sessions", "2026", ".DS_Store"), "");
    expect(codexLogs({ home: h.dir }).sort()).toEqual([h.fresh, h.old].sort());
    expect(codexLogs({ home: join(h.dir, "missing") })).toEqual([]);
    const broken = testTempDir("codex-home-");
    writeFileSync(join(broken, "sessions"), "not a folder");
    expect(() => codexLogs({ home: broken })).toThrow(/ENOTDIR/);
  });

  it("is CODEX_HOME, else .codex in the home folder", () => {
    expect(codexHome({ CODEX_HOME: "/x/codex", HOME: "/x/home" })).toBe("/x/codex");
    expect(codexHome({ HOME: "/x/home" })).toBe(join("/x/home", ".codex"));
  });
});
