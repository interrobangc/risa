// The usage reading (limits.ts, limits-text.ts): the parser, the merge, the stall and the words. The
// commands by path are loops/commands/usage-front.test.mjs's. Every reading here is made up; nothing
// reads or writes the real .loops.
import { mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { statusLine } from "./limits-text.ts";
import {
  clearStalled,
  markStalled,
  mergeReadings,
  nextReading,
  parseInput,
  readReadings,
  resetFromInput,
  resetFromReadings,
  runStatusLine,
  runStopFailure,
  stallHolds,
  stalledReading,
} from "./limits.ts";
import { tempDir } from "../test-support/test-temp.mjs";

vi.mock("node:fs", async (original) => {
  const fs = /** @type {typeof import("node:fs")} */ (await original());
  return { ...fs, readFileSync: vi.fn(fs.readFileSync) };
});

const NOW = Date.parse("2026-11-22T12:00:00Z");
const MIN = 60_000;
const STALE = 15 * MIN;
const sec = (ms) => Math.floor(ms / 1000);
const isoAt = (ms) => new Date(ms).toISOString();

/** A status-line input with the given windows (resets in ms). */
const input = ({ five, week, spend } = {}) => ({
  session_id: "0000-fictional",
  transcript_path: "/nowhere/t.jsonl",
  cwd: "/nowhere",
  model: { id: "claude-test", display_name: "Test" },
  rate_limits: {
    ...(five && { five_hour: { used_percentage: five[0], resets_at: sec(five[1]) } }),
    ...(week && { seven_day: { used_percentage: week[0], resets_at: sec(week[1]) } }),
    ...(spend && { spend_limit: { used_percentage: spend[0], resets_at: sec(spend[1]), ...spend[2] } }),
  },
});

/** A stored reading for SESSION, each window read at AT. */
const reading = (session, at, windows, extra = {}) => ({
  session,
  pid: 99_999_999,
  at: isoAt(at),
  windows: Object.fromEntries(
    Object.entries(windows).map(([k, [percent, reset]]) => [
      k,
      { percent, resetsAt: reset === null ? null : isoAt(reset), at: isoAt(at) },
    ]),
  ),
  ...extra,
});

describe("parseInput", () => {
  it("reads every window of a full input, resets in ms, and the spend limit's dollars", () => {
    const p = parseInput(
      JSON.stringify(
        input({
          five: [42.4, NOW + 2 * 60 * MIN],
          week: [18, NOW + 3 * 24 * 60 * MIN],
          spend: [12, NOW + 9 * 24 * 60 * MIN, { used_usd: 6, limit_usd: 50, period: "monthly" }],
        }),
      ),
    );
    expect(p).toEqual({
      sessionId: "0000-fictional",
      modelFamily: null,
      windows: {
        fiveHour: { percent: 42.4, resetsAt: NOW + 2 * 60 * MIN },
        sevenDay: { percent: 18, resetsAt: NOW + 3 * 24 * 60 * MIN },
        spend: {
          percent: 12,
          resetsAt: NOW + 9 * 24 * 60 * MIN,
          usedUsd: 6,
          limitUsd: 50,
          period: "monthly",
        },
      },
    });
  });

  it("keeps what a partial input has: one window, a window with no reset", () => {
    expect(parseInput(input({ five: [7, NOW + MIN] })).windows).toEqual({
      fiveHour: { percent: 7, resetsAt: NOW + MIN },
    });
    expect(parseInput({ rate_limits: { seven_day: { used_percentage: "30" } } }).windows).toEqual({
      sevenDay: { percent: 30, resetsAt: null },
    });
  });

  it("gives no windows when rate_limits is missing (an API key, before the first response)", () => {
    expect(parseInput({ session_id: "s", model: {} })).toEqual({
      sessionId: "s",
      modelFamily: null,
      windows: {},
    });
    expect(parseInput({ rate_limits: null }).windows).toEqual({});
  });

  it("is null for malformed input, and drops malformed windows", () => {
    for (const bad of ["", "{", "not json", "[]", "null", "42", '"text"']) expect(parseInput(bad)).toBeNull();
    expect(
      parseInput({
        rate_limits: {
          five_hour: { used_percentage: "lots", resets_at: 1 },
          seven_day: "full",
          spend_limit: { resets_at: sec(NOW) },
        },
      }).windows,
    ).toEqual({});
    expect(
      parseInput({ rate_limits: { five_hour: { used_percentage: 5, resets_at: "soon" } } }).windows,
    ).toEqual({
      fiveHour: { percent: 5, resetsAt: null },
    });
  });
});

describe("mergeReadings", () => {
  const merge = (rs, now = NOW) => mergeReadings(rs, { now, staleMs: STALE });
  const reset = NOW + 2 * 60 * MIN;

  it("is unknown with no reading, and when every reading is stale", () => {
    expect(merge([])).toMatchObject({ known: false, fiveHour: null, sevenDay: null, resetsAt: null });
    const old = reading("prd-a", NOW - 20 * MIN, { fiveHour: [50, reset] });
    expect(merge([old])).toMatchObject({ known: false, fiveHour: null, at: null });
    expect(merge([old], NOW - 10 * MIN)).toMatchObject({ known: true, fiveHour: { percent: 50 } });
  });

  it("leaves out a window whose reset has passed", () => {
    expect(
      merge([reading("prd-a", NOW - MIN, { fiveHour: [99, NOW - 1000], sevenDay: [20, reset] })]),
    ).toMatchObject({
      known: true,
      fiveHour: null,
      sevenDay: { percent: 20 },
    });
  });

  it("never lets an older reading lower a newer one for the same reset", () => {
    const newer = reading("prd-a", NOW - MIN, { fiveHour: [60, reset] });
    const older = reading("backlog", NOW - 5 * MIN, { fiveHour: [40, reset + 20_000] });
    expect(merge([older, newer]).fiveHour).toMatchObject({ percent: 60 });
    expect(merge([newer, older]).fiveHour).toMatchObject({ percent: 60 });
    // A newer reading with a lower figure for that window (a session's cached headers) doesn't lower it either.
    const lagging = reading("inbox", NOW, { fiveHour: [55, reset] });
    expect(merge([newer, lagging]).fiveHour).toMatchObject({ percent: 60 });
  });

  it("lets a figure that changed later beat a higher one restated with a fresh at (RISA-1480)", () => {
    const changed = (r, name, at) => {
      r.windows[name].changedAt = isoAt(at);
      return r;
    };
    // An idle session restates its cached 97% at NOW; another read 0% after a plan change.
    const stale = changed(reading("backlog", NOW, { fiveHour: [97, reset] }), "fiveHour", NOW - 60 * MIN);
    const fresh = changed(reading("prd-a", NOW - MIN, { fiveHour: [0, reset] }), "fiveHour", NOW - 2 * MIN);
    expect(merge([stale, fresh]).fiveHour).toMatchObject({ percent: 0 });
    expect(merge([fresh, stale]).fiveHour).toMatchObject({ percent: 0 });
    // Equal changedAt: the higher percent still wins.
    const tie = changed(reading("prd-b", NOW, { fiveHour: [40, reset] }), "fiveHour", NOW - 2 * MIN);
    expect(merge([fresh, tie]).fiveHour).toMatchObject({ percent: 40 });
    expect(merge([tie, fresh]).fiveHour).toMatchObject({ percent: 40 });
    // A reading with no changedAt (an older file) yields to any dated figure (RISA-1636).
    const old = reading("inbox", NOW, { fiveHour: [30, reset] });
    expect(merge([fresh, old]).fiveHour).toMatchObject({ percent: 0 });
    expect(merge([old, fresh]).fiveHour).toMatchObject({ percent: 0 });
    // Two without changedAt: the higher percent wins.
    const older = reading("prd-c", NOW, { fiveHour: [20, reset] });
    expect(merge([old, older]).fiveHour).toMatchObject({ percent: 30 });
    expect(merge([older, old]).fiveHour).toMatchObject({ percent: 30 });
  });

  it("merges one window's readings the same way in every order (RISA-1636)", () => {
    const changed = (r, at) => {
      r.windows.fiveHour.changedAt = isoAt(at);
      return r;
    };
    const a = changed(reading("prd-a", NOW - 2 * MIN, { fiveHour: [40, reset] }), NOW - 30 * MIN);
    const b = changed(reading("prd-b", NOW - MIN, { fiveHour: [30, reset + 20_000] }), NOW - 10 * MIN);
    const c = reading("inbox", NOW, { fiveHour: [35, reset + 10_000] });
    const orders = [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ];
    const results = orders.map((rs) => merge(rs).fiveHour);
    for (const w of results) expect(w).toEqual(results[0]);
    expect(results[0]).toMatchObject({ percent: 30, resetsAt: reset + 20_000, at: NOW - MIN });
  });

  it("takes the later reset as the current window, whatever its percent", () => {
    const before = reading("prd-a", NOW - 3 * MIN, { fiveHour: [97, NOW + MIN] });
    const after = reading("prd-b", NOW - MIN, { fiveHour: [2, NOW + 5 * 60 * MIN] });
    expect(merge([before, after]).fiveHour).toMatchObject({ percent: 2, resetsAt: NOW + 5 * 60 * MIN });
  });

  it("flags overage at 100% of a plan window and a spend limit when one is read", () => {
    const u = merge([
      reading("prd-a", NOW, { fiveHour: [100, reset], spend: [10, NOW + 24 * 60 * MIN] }),
      reading("prd-b", NOW, { sevenDay: [40, NOW + 3 * 24 * 60 * MIN] }),
    ]);
    expect(u).toMatchObject({ known: true, overage: true, spendLimit: true, sessions: 2, resetsAt: reset });
    expect(merge([reading("prd-a", NOW, { fiveHour: [99.9, reset] })])).toMatchObject({
      overage: false,
      spendLimit: false,
    });
  });

  it("holds a stall until its reset, and one with no reset for five hours", () => {
    const stalled = (resetsAt, at = NOW - MIN) =>
      reading(
        "prd-a",
        NOW - 30 * MIN,
        {},
        {
          stalled: {
            at: isoAt(at),
            error: "rate_limit",
            resetsAt: resetsAt && isoAt(resetsAt),
            pid: 99_999_999,
          },
        },
      );
    expect(merge([stalled(reset)])).toMatchObject({
      known: false,
      stalled: [{ session: "prd-a", resetsAt: reset, error: "rate_limit" }],
      resetsAt: reset,
    });
    expect(merge([stalled(reset)], reset + 1).stalled).toEqual([]);
    expect(merge([stalled(null)]).stalled).toHaveLength(1);
    expect(merge([stalled(null, NOW - 5 * 60 * MIN)]).stalled).toEqual([]);
  });
});

describe("the reading and the stall", () => {
  it("replaces the windows the input has, keeps the rest with their age, and a stall only for the same pid", () => {
    const current = {
      ...reading("prd-a", NOW - 5 * MIN, { fiveHour: [10, NOW + MIN], sevenDay: [30, NOW + 60 * MIN] }),
      stalled: { at: isoAt(NOW - 5 * MIN), error: "rate_limit", resetsAt: null, pid: 99_999_999 },
    };
    const next = nextReading(current, parseInput(input({ five: [12, NOW + MIN] })), {
      session: "prd-a",
      pid: 99_999_999,
      now: NOW,
    });
    expect(next.windows.fiveHour).toEqual({
      percent: 12,
      resetsAt: isoAt(NOW + MIN),
      at: isoAt(NOW),
      changedAt: isoAt(NOW),
    });
    expect(next.windows.sevenDay).toEqual(current.windows.sevenDay);
    expect(next.stalled).toEqual(current.stalled);
    expect(
      nextReading(current, parseInput({}), { session: "prd-a", pid: 99_999_998, now: NOW }).stalled,
    ).toBeUndefined();
  });

  it("keeps a window's changedAt while the input restates its figure, and sets it when the figure moves (RISA-1480)", () => {
    const at = { session: "prd-a", pid: 99_999_999 };
    const first = nextReading(null, parseInput(input({ five: [97, NOW + 60 * MIN] })), {
      ...at,
      now: NOW - 30 * MIN,
    });
    expect(first.windows.fiveHour.changedAt).toBe(isoAt(NOW - 30 * MIN));
    const same = nextReading(first, parseInput(input({ five: [97, NOW + 60 * MIN] })), { ...at, now: NOW });
    expect(same.windows.fiveHour).toMatchObject({ at: isoAt(NOW), changedAt: isoAt(NOW - 30 * MIN) });
    const dropped = nextReading(same, parseInput(input({ five: [0, NOW + 60 * MIN] })), {
      ...at,
      now: NOW + MIN,
    });
    expect(dropped.windows.fiveHour.changedAt).toBe(isoAt(NOW + MIN));
    const reset = nextReading(dropped, parseInput(input({ five: [0, NOW + 6 * 60 * MIN] })), {
      ...at,
      now: NOW + 2 * MIN,
    });
    expect(reset.windows.fiveHour.changedAt).toBe(isoAt(NOW + 2 * MIN));
  });

  it("drops a reading from another account instead of merging it (RISA-1087)", () => {
    const A = "/nowhere/.claude-a";
    const B = "/nowhere/.claude-b";
    const stall = { at: isoAt(NOW - MIN), error: "rate_limit", resetsAt: null, pid: 99_999_999 };
    const onA = {
      ...reading("prd-a", NOW - 5 * MIN, { fiveHour: [94, NOW + 60 * MIN] }, { account: A }),
      stalled: stall,
    };
    const week = parseInput(input({ week: [20, NOW + 2 * 24 * 60 * MIN] }));
    const at = { session: "prd-a", pid: 99_999_999, now: NOW };
    const onB = nextReading(onA, week, { ...at, account: B });
    expect(onB.account).toBe(B);
    expect(onB.windows).toEqual({
      sevenDay: {
        percent: 20,
        resetsAt: isoAt(NOW + 2 * 24 * 60 * MIN),
        at: isoAt(NOW),
        changedAt: isoAt(NOW),
      },
    });
    expect(onB.stalled).toBeUndefined();
    // A reading with no account (the default) is another account's once the new one has one, and back.
    const onDefault = { ...onA, account: undefined };
    expect(nextReading(onDefault, week, { ...at, account: B }).windows.fiveHour).toBeUndefined();
    expect(nextReading(onA, week, at).windows.fiveHour).toBeUndefined();
    // The same account merges windows as before.
    const same = nextReading(onA, week, { ...at, account: A });
    expect(same).toMatchObject({ account: A, stalled: stall });
    expect(same.windows.fiveHour).toEqual(onA.windows.fiveHour);
    expect(same.windows.sevenDay).toMatchObject({ percent: 20 });
    expect(nextReading(onDefault, week, at).windows.fiveHour).toEqual(onA.windows.fiveHour);
  });

  it("a stall noted after an account switch keeps none of the old account's windows (RISA-1087)", () => {
    const dir = tempDir("usage-switch-");
    try {
      const A = "/nowhere/.claude-a";
      const B = "/nowhere/.claude-b";
      const aReset = NOW + 60 * MIN;
      writeFileSync(
        join(dir, "prd-a.json"),
        JSON.stringify(reading("prd-a", NOW - 5 * MIN, { fiveHour: [94, aReset] }, { account: A })),
      );
      // Another session on A: its window isn't B's stall reset either.
      writeFileSync(
        join(dir, "prd-z.json"),
        JSON.stringify(reading("prd-z", NOW - MIN, { fiveHour: [99, aReset] }, { account: A })),
      );
      markStalled(dir, "prd-a", { error: "rate_limit", pid: 7, now: NOW, account: B });
      const a = readReadings(dir).find((r) => r.session === "prd-a");
      expect(a.account).toBe(B);
      expect(a.windows).toEqual({});
      expect(a.stalled).toMatchObject({ error: "rate_limit", resetsAt: null, pid: 7 });
      // On the same account the stall keeps the windows and takes their reset.
      markStalled(dir, "prd-z", { error: "rate_limit", pid: 8, now: NOW, account: A });
      const z = readReadings(dir).find((r) => r.session === "prd-z");
      expect(z).toMatchObject({ account: A, windows: { fiveHour: { percent: 99 } } });
      expect(z.stalled.resetsAt).toBe(isoAt(aReset));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a folder read again opens only what changed since, and says what it can't read (RISA-5559)", () => {
    const dir = tempDir("readings-");
    const put = (name, text) => {
      writeFileSync(join(dir, "new"), text);
      utimesSync(join(dir, "new"), 1000, 1000);
      renameSync(join(dir, "new"), join(dir, `${name}.json`));
    };
    const read = () => {
      vi.mocked(readFileSync).mockClear();
      const pids = Object.fromEntries(readReadings(dir).map((r) => [r.session, r.pid]));
      const opened = vi.mocked(readFileSync).mock.calls.map(([file]) => String(file).slice(dir.length + 1));
      return { pids, opened: opened.sort() };
    };
    put("prd-a", `{"pid":1}`);
    put("prd-b", `{"pid":2}`);
    const both = { "prd-a": 1, "prd-b": 2 };
    expect(read()).toEqual({ pids: both, opened: ["prd-a.json", "prd-b.json"] });
    expect(read()).toEqual({ pids: both, opened: [] });
    // Written anew, as long as before and stamped the same: another file all the same.
    put("prd-a", `{"pid":3}`);
    expect(read()).toEqual({ pids: { ...both, "prd-a": 3 }, opened: ["prd-a.json"] });
    // What a caller changes in its answer is its own.
    readReadings(dir)[0].pid = 9;
    rmSync(join(dir, "prd-b.json"));
    mkdirSync(join(dir, "prd-c.json"));
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(read().pids).toEqual({ "prd-a": 3 });
      expect(said.mock.calls.flat().join()).toContain("prd-c.json");
      // Said once, for as long as it stays as it is.
      expect(read().opened).toEqual(["prd-c.json"]);
      expect(said).toHaveBeenCalledTimes(1);
    } finally {
      said.mockRestore();
    }
  });

  it("a readable file whose read failed is there again at the next, unchanged as it is (RISA-5559)", () => {
    const dir = tempDir("readings-");
    writeFileSync(join(dir, "prd-a.json"), `{"pid":1}`);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.mocked(readFileSync).mockImplementationOnce(() => {
        throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
      });
      expect(readReadings(dir)).toEqual([]);
      expect(readReadings(dir).map((r) => r.pid)).toEqual([1]);
      expect(said).toHaveBeenCalledTimes(1);
    } finally {
      said.mockRestore();
    }
  });

  it("a stall with no reset takes the last reading's: the most used window still ahead, stale or not", () => {
    const readings = [
      reading("prd-a", NOW - 60 * MIN, {
        fiveHour: [40, NOW + 60 * MIN],
        sevenDay: [100, NOW + 2 * 24 * 60 * MIN],
      }),
      reading("prd-b", NOW - 2 * MIN, { fiveHour: [100, NOW - MIN] }),
    ];
    expect(resetFromReadings(readings, NOW)).toBe(NOW + 2 * 24 * 60 * MIN);
    expect(resetFromReadings([], NOW)).toBeNull();
    const marked = stalledReading(readings[0], {
      error: "rate_limit",
      resetsAt: resetFromInput({ error: "rate_limit" }, NOW) ?? resetFromReadings(readings, NOW),
      session: "prd-a",
      pid: 99_999_999,
      now: NOW,
    });
    expect(marked.stalled).toEqual({
      at: isoAt(NOW),
      error: "rate_limit",
      resetsAt: isoAt(NOW + 2 * 24 * 60 * MIN),
      pid: 99_999_999,
    });
    expect(marked.windows).toEqual(readings[0].windows);
  });

  it("takes a reset from the StopFailure input when it carries one ahead", () => {
    expect(resetFromInput({ resets_at: sec(NOW + 60 * MIN) }, NOW)).toBe(NOW + 60 * MIN);
    expect(resetFromInput({ error_details: `limit reached; resets ${isoAt(NOW + 30 * MIN)}` }, NOW)).toBe(
      NOW + 30 * MIN,
    );
    expect(resetFromInput({ error_details: `retry after ${sec(NOW + 10 * MIN)}` }, NOW)).toBe(NOW + 10 * MIN);
    expect(resetFromInput({ error_details: `reset ${isoAt(NOW - MIN)}` }, NOW)).toBeNull();
    expect(resetFromInput({}, NOW)).toBeNull();
  });
});

describe("statusLine", () => {
  const opts = { now: NOW, staleMs: STALE, timeZone: "UTC" };
  it("shows each window's use and reset time, and the reading's age", () => {
    const u = mergeReadings(
      [
        reading("prd-a", NOW - 2 * MIN, {
          fiveHour: [42, NOW + 130 * MIN],
          sevenDay: [18, Date.parse("2026-11-25T09:00:00Z")],
        }),
      ],
      { now: NOW, staleMs: STALE },
    );
    expect(statusLine(u, opts)).toBe(
      "USAGE: 5h 42% (resets 14:10, in 2h) · 7d 18% (resets Wed 09:00, in 2d) · read 2m ago (pnpm prd usage)",
    );
  });

  it("says unknown, and names a stalled session with its reset", () => {
    const u = mergeReadings(
      [
        reading(
          "prd-a",
          NOW - 60 * MIN,
          {},
          {
            stalled: { at: isoAt(NOW - MIN), error: "rate_limit", resetsAt: isoAt(NOW + 90 * MIN), pid: 1 },
          },
        ),
      ],
      { now: NOW, staleMs: STALE },
    );
    expect(statusLine(u, opts)).toBe(
      "USAGE: unknown (no reading in the last 15m); stopped on a limit: prd-a, resets 13:30, in 1h (pnpm prd usage)",
    );
  });
});

describe("a hook's run, its pid handed in", () => {
  const windows = JSON.stringify(input({ five: [42, NOW + 60 * MIN] }));
  /** A folder's env with SESSION's name, and the calls its pid's finder got. */
  const hook = (pid) => {
    const env = { RISA_USAGE_DIR: tempDir("usage-hook-"), RISA_SESSION_NAME: "prd-a" };
    const asked = [];
    const pidOf = (session, raw) => {
      asked.push([session, raw]);
      return pid;
    };
    return { env, asked, opts: { env, now: NOW, pidOf }, read: () => readReadings(env.RISA_USAGE_DIR) };
  };

  it("writes the reading under the pid it is given, unknown included, asking by name and input", () => {
    for (const pid of [77, null]) {
      const h = hook(pid);
      expect(runStatusLine(windows, h.opts)).toBe("5h 42%");
      expect(h.read()).toMatchObject([{ session: "prd-a", pid, windows: { fiveHour: { percent: 42 } } }]);
      expect(h.asked).toEqual([["prd-a", windows]]);
    }
  });

  it("asks by the input's own id when the env names no session", () => {
    const h = hook(null);
    delete h.env.RISA_SESSION_NAME;
    runStatusLine(windows, h.opts);
    expect(h.asked[0][0]).toBe("0000-fictional");
    expect(h.read().map((r) => r.session)).toEqual(["0000-fictional"]);
  });

  it("writes nothing for an input that isn't the session's, and still gives its text", () => {
    const h = hook(false);
    expect(runStatusLine(windows, h.opts)).toBe("5h 42%");
    expect(runStopFailure(JSON.stringify({ error: "rate_limit" }), h.opts)).toBe(false);
    expect(h.read()).toEqual([]);
  });

  it("marks a stall under the pid on a rate limit, and nothing on another failure", () => {
    const h = hook(77);
    expect(runStopFailure(JSON.stringify({ error: "server_error" }), h.opts)).toBe(false);
    expect(h.read()).toEqual([]);
    expect(runStopFailure(JSON.stringify({ error: "rate_limit" }), h.opts)).toBe(true);
    expect(h.read()[0].stalled).toMatchObject({ error: "rate_limit", pid: 77 });
  });

  /** What Claude Code 2.1.358 showed at a model's own limit, the account's week at 62% (RISA-5303). */
  const modelLimit = (family, resets = "resets 4am (America/New_York)") =>
    JSON.stringify({
      error: "rate_limit",
      last_assistant_message: `You've hit your ${family} limit · ${resets}. /model to switch models.`,
    });
  const week = NOW + 26 * 60 * MIN;

  it("holds only the session that met one model's own limit, until the reset it names, and the account goes on (RISA-5303, RISA-5622)", () => {
    const h = hook(77);
    runStatusLine(JSON.stringify(input({ five: [90, NOW + 60 * MIN], week: [62, week] })), h.opts);
    expect(runStopFailure(modelLimit("Fable"), h.opts)).toBe(true);
    // The message's own, not the account's week, which ends hours later.
    expect(h.read()[0].stalled).toMatchObject({ model: "fable", resetsAt: "2026-11-23T09:00:00.000Z" });
    expect(stallHolds(h.read()[0].stalled, NOW)).toBe(true);
    const u = mergeReadings(h.read(), { now: NOW, staleMs: STALE });
    expect(u).toMatchObject({ stalled: [], modelStalled: [{ session: "prd-a", model: "fable" }] });
    expect(u.resetsAt).toBe(NOW + 60 * MIN);
    // Its file as an older release reads it (`stalled` alone): no limit of the account's (RISA-5303).
    const filed = JSON.parse(readFileSync(join(h.opts.env.RISA_USAGE_DIR, "prd-a.json"), "utf8"));
    expect([filed.stalled, filed.modelStall.model]).toEqual([undefined, "fable"]);
    clearStalled(h.opts.env.RISA_USAGE_DIR, "prd-a");
    expect(h.read()[0].stalled).toBeUndefined();
  });

  it("takes a model's own reset over a time in the failure's details, which counts when its text can't be read", () => {
    const retry = NOW + 60 * MIN;
    const reset = (/** @type {string} */ resets) => {
      const h = hook(77);
      const said = { ...JSON.parse(modelLimit("Fable", resets)), error_details: `retry after ${sec(retry)}` };
      runStopFailure(JSON.stringify(said), h.opts);
      return h.read()[0].stalled.resetsAt;
    };
    expect(reset("resets 4am (America/New_York)")).toBe("2026-11-23T09:00:00.000Z");
    expect(reset("resets soon")).toBe(isoAt(retry));
  });

  it("takes the account's week for a model's limit whose reset can't be read, and never its text for the account's", () => {
    const reset = (/** @type {string} */ said) => {
      const h = hook(77);
      runStatusLine(JSON.stringify(input({ five: [90, NOW + 60 * MIN], week: [62, week] })), h.opts);
      runStopFailure(said, h.opts);
      return h.read()[0].stalled.resetsAt;
    };
    expect(reset(modelLimit("Fable", "resets soon"))).toBe(isoAt(week));
    expect(reset(modelLimit("weekly"))).toBe(isoAt(NOW + 60 * MIN));
  });

  it("takes a limit of the account's, or one it doesn't know, for the whole account's", () => {
    for (const what of ["session", "weekly", "Saga"]) {
      const h = hook(77);
      runStopFailure(modelLimit(what), h.opts);
      expect(h.read()[0].stalled.model, what).toBeUndefined();
      expect(mergeReadings(h.read(), { now: NOW, staleMs: STALE }).stalled, what).toHaveLength(1);
    }
  });

  it("reads a model's limit in its other wording, and none in a rate limit that names no model", () => {
    const said = (text) => {
      const h = hook(77);
      runStopFailure(JSON.stringify({ error: "rate_limit", last_assistant_message: text }), h.opts);
      return h.read()[0].stalled.model;
    };
    expect(said("Fable limit reached · continuing on Fable 5.1 uses usage credits")).toBe("fable");
    expect(said("API Error: Rate limit reached")).toBeUndefined();
  });

  it("keeps the account's own limit, never a model's, of an account its session left", () => {
    const h = hook(77);
    const mark = (over) =>
      markStalled(h.opts.env.RISA_USAGE_DIR, "prd-a", { pid: 77, now: NOW, resetsAt: week, ...over });
    mark({});
    mark({ account: "/acct/other", model: "fable" });
    mark({ model: "fable" });
    mark({ account: "/acct/other", model: "fable" });
    const [{ left }] = h.read();
    expect(left.map((l) => [l.account ?? null, l.stalled?.model])).toEqual([[null, undefined]]);
    expect(left[0].stalled).toMatchObject({ error: "rate_limit" });
  });

  it("ends a model's stall once its session runs on another, and no sooner", () => {
    const h = hook(77);
    runStopFailure(modelLimit("Fable"), h.opts);
    const on = (/** @type {string} */ id) =>
      runStatusLine(JSON.stringify({ ...input({ five: [42, NOW + 60 * MIN] }), model: { id } }), h.opts);
    for (const id of ["claude-fable-5-2", "a-gateway-name", "claude-octopus"]) {
      on(id);
      expect(h.read()[0].stalled, id).toMatchObject({ model: "fable" });
    }
    on("claude-opus-5-6");
    expect(h.read()[0].stalled).toBeUndefined();
  });
});
