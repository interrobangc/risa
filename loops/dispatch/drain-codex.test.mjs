// Codex readings judged apart from Claude's (codex-adapter-later-2 slice 3): an account swap
// never counts a Codex run as on the old Claude account, each session's drain is its own CLI's,
// the merges across Claude accounts skip `codex:` readings, and the context hook writes a Codex
// run's reading. Every account, log and session is made up.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { limitActions, sessionDrains, swapActions, SWAP_GRACE_MIN } from "./drain-core.ts";
import { codexAccount, isCodexAccount, readReadings, readUsage } from "../cost/usage.ts";
import { accountReadings } from "../cost/usage-notice.ts";
import { readSize } from "../sessions/context.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const MIN = 60_000;
const STALE = 15 * MIN;
const iso = (ms) => new Date(ms).toISOString();
const lines = { drain: 95, stop: 98 };
// A fictional Codex home, and a fictional Claude config folder beside Claude Code's default (null).
const ENV = { CODEX_HOME: "/x/fictional-codex", HOME: "/x/fictional-home" };
const CODEX = codexAccount(ENV);
const OTHER = "/x/fictional-claude-b";
const reading = (session, account, percent, pid = 1) => ({
  session,
  pid,
  ...(account ? { account } : {}),
  windows: { fiveHour: { percent, at: iso(NOW - MIN), resetsAt: iso(NOW + 60 * MIN) } },
});
const live = (name, pid, kind) => ({ name, pid, live: true, managed: true, kind });

describe("isCodexAccount", () => {
  it("is a codex: account only", () => {
    expect(isCodexAccount(CODEX)).toBe(true);
    for (const a of [null, undefined, OTHER, "/x/codex:"]) expect(isCodexAccount(a)).toBe(false);
  });
});

describe("the account swap and a Codex run", () => {
  it("leaves a session whose reading is on Codex alone, holding and ending only the Claude one", () => {
    const sessions = [live("prd-a", 11, "prd"), live("prd-c", 12, "prd"), live("slice-c-1", 13, "slice")];
    const readings = [
      reading("prd-a", null, 10, 11),
      reading("prd-c", CODEX, 10, 12),
      reading("slice-c-1", CODEX, 10, 13),
    ];
    const swap = { account: "b", from: "main", at: iso(NOW - 30 * MIN) };
    const step = swapActions({
      sessions,
      readings,
      current: OTHER,
      swap,
      now: NOW,
      graceMs: SWAP_GRACE_MIN * MIN,
    });
    expect(step.held).toEqual(["prd-a"]);
    expect(Object.keys(step.old)).toEqual(["prd-a"]);
    expect(step.actions).toEqual([{ type: "end", session: "prd-a", pid: 11 }]);
  });
});

describe("each session's drain by its own CLI", () => {
  const opts = { ...lines, now: NOW, staleMs: STALE, env: ENV };
  const sessions = [live("prd-claude", 21, "prd"), live("prd-codex", 22, "prd")];
  const act = (drains) =>
    limitActions({ sessions, landing: new Set(), stalls: {}, drain: drains["prd-claude"], drains, now: NOW });

  it("a Codex session limited and a Claude one normal on the same readings, and the reverse", () => {
    const codexOver = [reading("prd-claude", null, 40), reading("prd-codex", CODEX, 99)];
    const d = sessionDrains(codexOver, ["prd-claude", "prd-codex"], opts);
    expect(d["prd-codex"].state).toBe("limited");
    expect(d["prd-claude"].state).toBe("normal");
    expect(act(d)).toEqual([{ type: "end", session: "prd-codex", pid: 22 }]);

    const claudeOver = [reading("prd-claude", null, 99), reading("prd-codex", CODEX, 40)];
    const r = sessionDrains(claudeOver, ["prd-claude", "prd-codex"], opts);
    expect(r["prd-claude"].state).toBe("limited");
    expect(r["prd-codex"].state).toBe("normal");
    expect(act(r)).toEqual([{ type: "end", session: "prd-claude", pid: 21 }]);
  });

  it("a Codex session with no reading is judged by Codex's account, not the dispatcher's limited Claude one", () => {
    // Claude's default account is limited; Codex has no reading (unknown).
    const readings = [reading("prd-claude", null, 99)];
    const names = ["prd-claude", "prd-codex"];
    const d = sessionDrains(readings, names, { ...opts, account: null, clis: { "prd-codex": "codex" } });
    expect(d["prd-codex"].state).not.toBe("limited");
    expect(act(d).filter((a) => a.type !== "report")).toEqual([
      { type: "end", session: "prd-claude", pid: 21 },
    ]);
    // With no CLI on its record, the same session takes the dispatcher's account: today's behaviour.
    expect(sessionDrains(readings, names, { ...opts, account: null })["prd-codex"].state).toBe("limited");
  });
});

describe("the merges across Claude accounts", () => {
  const dir = tempDir("risa-drain-codex-");
  afterAll(() => removeTemp(dir));
  const at = (session, account, percent) =>
    writeFileSync(join(dir, `${session}.json`), JSON.stringify(reading(session, account, percent)));

  it("the fleet digest's usage and the usage notice ignore a codex: reading", () => {
    at("prd-claude", null, 30);
    at("slice-c-1", CODEX, 97);
    // The digest's usage: the dispatcher's Claude account's merge (lanes.ts digestStep).
    const usage = readUsage(dir, { now: NOW, env: {}, account: null });
    expect(usage.fiveHour?.percent).toBe(30);
    const rows = accountReadings(readReadings(dir), { now: NOW, staleMs: STALE });
    expect(rows.map((r) => r.account)).toEqual(["default"]);
  });
});

describe("the context hook on a Codex log", () => {
  const tmp = tempDir("risa-drain-codex-hook-");
  afterAll(() => removeTemp(tmp));
  const log = join(tmp, "rollout.jsonl");
  const rows = [
    {
      timestamp: "2026-12-01T10:00:00Z",
      type: "session_meta",
      payload: { id: "0199aaaa-0001", cwd: "/work/demo" },
    },
    {
      timestamp: "2026-12-01T10:00:05Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: { input_tokens: 4000, output_tokens: 100 },
          total_token_usage: { input_tokens: 4000 },
        },
        rate_limits: {
          limit_id: "codex",
          primary: { used_percent: 42, window_minutes: 300, resets_at: NOW / 1000 + 3600 },
          secondary: { used_percent: 7, window_minutes: 10080, resets_at: NOW / 1000 + 86_400 },
        },
      },
    },
  ];
  writeFileSync(log, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");

  it("with a session env leaves the run's reading under Codex's account; with none, nothing", () => {
    const usage = join(tmp, "usage");
    const env = { ...ENV, RISA_USAGE_DIR: usage };
    expect(readSize(log, { env, pid: 4242 })).toBe(4000);
    expect(existsSync(usage)).toBe(false);
    expect(readSize(log, { env: { ...env, RISA_SESSION_NAME: "prd-demo" }, pid: 4242 })).toBe(4000);
    const [r] = readReadings(usage);
    expect(r).toMatchObject({ session: "prd-demo", pid: 4242, account: CODEX });
    expect(r.windows.fiveHour.percent).toBe(42);
  });
});
