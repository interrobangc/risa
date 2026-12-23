// Codex's own limits (log.ts limitsOf) read from a fictional log, and written as a
// usage reading under Codex's account (usage's limits.ts writeReading). Every log is made up.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { limitsOf } from "./log.ts";
import { readUsage, writeReading } from "../../usage/door.ts";
import { adapterFor } from "../door.ts";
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
