// Codex's own limits (log.ts limitsOf) read from a fictional log, and written as a
// usage reading under Codex's account (usage's limits.ts writeReading); and asked of a fake
// app-server with no session (limits.ts askLimits). Every log and answer is made up.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { askLimits } from "./limits.ts";
import { limitsOf } from "./log.ts";
import { readUsage, writeReading } from "../../usage/door.ts";
import { adapterFor } from "../door.ts";
import { codexShim, fakeRecord } from "../../test-support/fake-codex-app-server.ts";
import { childEnv } from "../../test-support/test-env.mjs";
import { testTempDir } from "../../test-support/test-temp.mjs";

const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const win = (percent, minutes, resetsAt) => ({
  used_percent: percent,
  window_minutes: minutes,
  resets_at: resetsAt,
});
const count = (at, rateLimits) => ({
  timestamp: at,
  type: "event_msg",
  payload: { type: "token_count", info: null, rate_limits: rateLimits },
});
const META = {
  timestamp: "2026-12-01T10:00:00.000Z",
  type: "session_meta",
  payload: { id: "0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001", cwd: "/work/sample/.loops/demo-1" },
};
// Unix seconds, as Codex writes resets_at
const FIVE_RESET = Date.parse("2026-12-01T14:00:00Z") / 1000;
const WEEK_RESET = Date.parse("2026-12-05T09:00:00Z") / 1000;

describe("limitsOf", () => {
  it("takes the newer token_count's percents and resets, by window length", () => {
    const log = jsonl([
      META,
      count("2026-12-01T10:00:05Z", {
        limit_id: "codex",
        primary: win(10, 300, FIVE_RESET - 60),
        secondary: win(30, 10080, WEEK_RESET),
      }),
      count("2026-12-01T10:05:05Z", {
        limit_id: "codex",
        primary: win(12.5, 300, FIVE_RESET),
        secondary: win(31, 10080, WEEK_RESET),
      }),
    ]);
    expect(limitsOf(log)).toEqual({
      fiveHour: { percent: 12.5, resetsAt: "2026-12-01T14:00:00.000Z" },
      sevenDay: { percent: 31, resetsAt: "2026-12-05T09:00:00.000Z" },
    });
  });

  it("keeps the older window when the newest rate_limits is null, and skips other limits and lengths", () => {
    const log = jsonl([
      META,
      count("2026-12-01T10:00:05Z", { primary: win(40, 300, FIVE_RESET), secondary: null }),
      count("2026-12-01T10:01:05Z", { limit_id: "codex_other", primary: win(99, 300, FIVE_RESET) }),
      count("2026-12-01T10:02:05Z", { limit_id: "codex", primary: win(77, 60, FIVE_RESET) }),
      count("2026-12-01T10:03:05Z", null),
    ]);
    expect(limitsOf(log)).toEqual({ fiveHour: { percent: 40, resetsAt: "2026-12-01T14:00:00.000Z" } });
  });

  it("gives {} for a log with no limits", () => {
    expect(limitsOf(jsonl([META, count("2026-12-01T10:00:05Z", null)]))).toEqual({});
    expect(limitsOf("")).toEqual({});
  });
});

describe("writeReading", () => {
  const now = Date.parse("2026-12-01T10:10:00Z");
  const env = { HOME: "/x/home", CODEX_HOME: "/x/codex" };
  const account = adapterFor("codex").account.key(env);
  const limits = {
    fiveHour: { percent: 42, resetsAt: "2026-12-01T14:00:00.000Z" },
    sevenDay: { percent: 15, resetsAt: "2026-12-05T09:00:00.000Z" },
  };

  it("writes a reading Codex's account merges and Claude's default doesn't see", () => {
    const dir = testTempDir("codex-usage-");
    writeReading(dir, { session: "slice-demo-1", pid: 4242, limits, now, account });
    const codex = readUsage(dir, { now, env, account });
    expect(codex.fiveHour).toMatchObject({ percent: 42, resetsAt: Date.parse(limits.fiveHour.resetsAt) });
    expect(codex.sevenDay).toMatchObject({ percent: 15, resetsAt: Date.parse(limits.sevenDay.resetsAt) });
    expect(readUsage(dir, { now, env: { HOME: "/x/home" }, account: null }).known).toBe(false);
    expect(account).toBe("codex:/x/codex");
  });

  it("keeps changedAt while a figure is restated, and writes nothing with no window", () => {
    const dir = testTempDir("codex-usage-");
    const file = join(dir, "slice-demo-1.json");
    writeReading(dir, { session: "slice-demo-1", pid: 4242, limits, now, account });
    writeReading(dir, { session: "slice-demo-1", pid: 4242, limits, now: now + 60_000, account });
    const r = JSON.parse(readFileSync(file, "utf8"));
    expect(r.windows.fiveHour.changedAt).toBe(new Date(now).toISOString());
    expect(r.windows.fiveHour.at).toBe(new Date(now + 60_000).toISOString());
    expect(writeReading(dir, { session: "slice-demo-2", limits: {}, now, account })).toBeNull();
    expect(() => readFileSync(join(dir, "slice-demo-2.json"))).toThrow(/ENOENT/);
  });
});

describe("askLimits", () => {
  /** A home with the fake codex on PATH, cued by CUES; ASK asks it, SAID is what it was sent. */
  const fake = (/** @type {object[]} */ ...cues) => {
    const home = testTempDir("codex-ask-");
    const [bin, record, script] = ["bin", "record", "script"].map((f) => join(home, f));
    mkdirSync(bin);
    codexShim(bin);
    writeFileSync(script, jsonl(cues));
    const env = childEnv({
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      FAKE_CODEX_RECORD: record,
      FAKE_CODEX_SCRIPT: script,
    });
    return {
      home,
      env,
      ask: (/** @type {number} */ limitMs = 20_000) => askLimits(join(home, ".codex"), { env, limitMs }),
      said: () => fakeRecord(record),
    };
  };
  const READ = "account/rateLimits/read";
  const week = { usedPercent: 85, windowDurationMins: 10080, resetsAt: WEEK_RESET };
  const gives = (/** @type {object} */ result) => ({ on: READ, raw: [`{"id":%id,"result":${JSON.stringify(result)}}`] }); // prettier-ignore
  const BOTH = ["five_hour", "weekly"];
  /** Whether PID still runs, waited for up to 5 s. */
  const gone = (/** @type {number} */ pid) =>
    expect.poll(() => { try { return process.kill(pid, 0); } catch { return false; } }, { timeout: 5000 }).toBe(false); // prettier-ignore

  it("names each limit by its window's length, starts no thread and ends the app-server", async () => {
    const other = { limitId: "other", primary: { ...week, usedPercent: 1 } };
    const codex = { limitId: "codex", primary: week, secondary: null };
    const f = fake(gives({ rateLimits: other, rateLimitsByLimitId: { other, codex } }));
    const got = await f.ask();
    expect(got.windows).toEqual({ weekly: { percent: 85, resetsAt: WEEK_RESET * 1000 } });
    expect(Object.keys(got.problems)).toEqual(["five_hour"]);
    const [run, ...sent] = f.said();
    expect(sent.map((m) => m.method)).toEqual(["initialize", "initialized", READ]);
    await gone(run.pid);
  });

  it("has a problem and no 0 for each limit when it is missing, refused, cut off, silent or empty", async () => {
    const none = await askLimits(null, { env: { ...fake().env, PATH: testTempDir("codex-none-") } });
    const refusing = await fake({ on: READ, error: { code: -32600, message: "no login for pip@bakery.example" } }).ask(); // prettier-ignore
    const cut = await fake({ on: READ, exit: 3 }).ask();
    const silent = fake({ on: READ, raw: [] }, { on: "close", stay: true });
    const late = await silent.ask(2000);
    const empty = await fake(gives({ rateLimits: {} })).ask();
    for (const got of [none, refusing, cut, late, empty]) {
      expect(got.windows).toEqual({});
      expect(Object.keys(got.problems)).toEqual(BOTH);
    }
    expect(none.problems.weekly).toMatch(/installed/);
    // The hub is told no name, and the machine's log none either.
    expect(refusing.fault).toMatch(/no login/);
    expect(JSON.stringify(refusing)).not.toContain("pip@");
    // One that won't end is killed.
    await gone(silent.said()[0].pid);
  });
});
