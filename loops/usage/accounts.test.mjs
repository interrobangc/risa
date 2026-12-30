// Each account's reading (accounts.ts, RISA-4926): one merge for dispatch and fleet, a test per case the
// two did their own way before. Fictional accounts, sessions and folders.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import {
  accountReading,
  lastLimits,
  nextAsked,
  readAccounts,
  usageFolder,
  usageFolderFor,
  usageFolders,
} from "./accounts.ts";
import { markStalled, mergeReadings, modelLimit, readReadings, stallHolds, writeReading } from "./limits.ts";

const NOW = Date.parse("2026-03-04T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const STALE = 15 * MIN;
const opts = { now: NOW, staleMs: STALE };
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();

/** SESSION's reading of the 5-hour window at PERCENT, read AGO ms before NOW. */
const reading = (
  /** @type {string} */ session,
  /** @type {number} */ percent,
  /** @type {Record<string, any>} */ { ago = MIN, ...rest } = {},
) => ({
  session,
  at: iso(NOW - ago),
  windows: { fiveHour: { percent, at: iso(NOW - ago), resetsAt: iso(NOW + HOUR) } },
  ...rest,
});

/** Readings by folder, and which folders were read. */
function folders(/** @type {Record<string, any[]>} */ byDir) {
  /** @type {string[]} */
  const reads = [];
  const read = (/** @type {string} */ dir) => {
    reads.push(dir);
    return byDir[dir] ?? [];
  };
  return { reads, read };
}
const accountsIn = (/** @type {any[]} */ list, /** @type {(string | null)[]} */ accounts) =>
  readAccounts({ folders: ["/a"], accounts, ...opts, read: () => list });
/** The 5-hour percent of KEY's reading in MAP. @param {ReturnType<typeof readAccounts>} map @param {string | null} key */
const five = (map, key) => map.get(key)?.usage.fiveHour?.percent;

describe("readAccounts", () => {
  it("reads the folders handed in and no other, merging an account's over them", () => {
    const f = folders({ "/a": [reading("s1", 30, { account: "/acct/ember" })], "/b": [reading("s2", 55, { account: "/acct/ember" })], "/c": [reading("s3", 99, { account: "/acct/ember" })] }); // prettier-ignore
    const map = readAccounts({ folders: ["/a", "/b"], accounts: ["/acct/ember"], ...opts, read: f.read });
    expect(f.reads).toEqual(["/a", "/b"]);
    expect(five(map, "/acct/ember")).toBe(55);
  });

  it("reads a folder named twice once, and skips an empty one", () => {
    const f = folders({ "/a": [reading("s1", 30)] });
    const map = readAccounts({
      folders: ["/a", null, "/a", undefined, ""],
      accounts: [null],
      ...opts,
      read: f.read,
    });
    expect(f.reads).toEqual(["/a"]);
    expect(map.get(null)?.usage.sessions).toBe(1);
  });

  it("finds nothing in a repo with no folder, and the readings of one that has it", () => {
    const main = testTempDir("usage-accounts-");
    const none = readAccounts({ folders: [usageFolder(main)], accounts: [null], ...opts });
    expect(none.get(null)).toMatchObject({ usage: { known: false }, readAt: null, stalledUntil: null });
    mkdirSync(usageFolder(main), { recursive: true });
    writeFileSync(join(usageFolder(main), "s1.json"), JSON.stringify(reading("s1", 12)));
    expect(five(readAccounts({ folders: [usageFolder(main)], accounts: [null], ...opts }), null)).toBe(12);
  });

  it("leaves out a program's own account, asked for or not", () => {
    const map = accountsIn(
      [reading("s1", 30), reading("s2", 90, { account: "codex:/acct/codex" })],
      [null, "codex:/acct/codex"],
    );
    expect(five(map, null)).toBe(30);
    expect(map.get("codex:/acct/codex")?.usage.known).toBe(false);
  });

  it("gives a reading with no account to the default one, and no other account's to it", () => {
    const map = accountsIn(
      [reading("s1", 30), reading("s2", 70, { account: "/acct/ember" })],
      [null, "/acct/ember"],
    );
    expect([five(map, null), five(map, "/acct/ember")]).toEqual([30, 70]);
  });

  it("gives the keys the caller lists, one with no reading too, and no other", () => {
    const map = accountsIn([reading("s1", 30, { account: "/acct/ember" })], ["/acct/quiet"]);
    expect([...map.keys()]).toEqual(["/acct/quiet"]);
    expect(map.get("/acct/quiet")?.usage.known).toBe(false);
  });
});

describe("accountReading", () => {
  it("reads stale readings alone as unknown, and still says when the newest was", () => {
    const r = accountReading(
      [reading("s1", 30, { ago: 3 * HOUR }), reading("s2", 40, { ago: HOUR })],
      null,
      opts,
    );
    expect(r.usage).toMatchObject({ known: false, fiveHour: null });
    expect(r.readAt).toBe(NOW - HOUR);
  });

  it("gives each unreset window's last figure however old, and none once it has reset", () => {
    const win = (/** @type {number} */ percent, /** @type {number | null} */ resetsAt) => ({ percent, at: iso(NOW - 3 * HOUR), resetsAt: resetsAt && iso(resetsAt) }); // prettier-ignore
    const last = (/** @type {any} */ windows) =>
      accountReading([{ session: "s1", windows }], null, opts).last.windows.map((w) => w.percent);
    expect(last({ fiveHour: win(90, NOW - HOUR), sevenDay: win(40, NOW + HOUR) })).toEqual([40]);
    expect(last({ fiveHour: win(60, NOW + HOUR), sevenDay: win(40, NOW + HOUR) })).toEqual([60, 40]);
    expect(last({ fiveHour: win(90, NOW - HOUR), sevenDay: win(40, null) })).toEqual([]);
  });

  it("keeps what a session knew of the account it left: through a stall there, a stall mark and a move to Codex", () => {
    const dir = testTempDir("usage-left-");
    const session = "prd-x";
    const read = (/** @type {string} */ account, /** @type {number} */ percent, /** @type {number} */ at) =>
      writeReading(dir, {
        session,
        account,
        now: at,
        limits: { fiveHour: { percent, resetsAt: NOW + HOUR } },
      });
    const last = (/** @type {string} */ account) =>
      readAccounts({ folders: [dir], accounts: [account], ...opts }).get(account)?.last;
    read("/acct/ember", 70, NOW - 5 * MIN);
    markStalled(dir, session, { account: "/acct/quiet", error: "swap", now: NOW - 4 * MIN });
    expect(last("/acct/ember")).toMatchObject({ windows: [{ percent: 70 }], limitedUntil: null });
    // When its figure last changed, and no limit met (RISA-5158).
    expect(last("/acct/ember")).toMatchObject({ changedAt: NOW - 5 * MIN, limitedAt: null });
    markStalled(dir, session, { account: "/acct/ember", resetsAt: NOW + HOUR, now: NOW - 3 * MIN });
    read("codex:/acct/codex", 5, NOW - 2 * MIN);
    expect(last("/acct/ember")).toMatchObject({ windows: [{ percent: 70 }], limitedUntil: NOW + HOUR });
    expect(last("/acct/ember")).toMatchObject({ changedAt: NOW - 5 * MIN, limitedAt: NOW - 3 * MIN });
    expect(readReadings(dir)).toHaveLength(1);
  });

  it("takes the newest window's time where it is later than the reading's own", () => {
    const old = reading("s1", 30);
    expect(accountReading([{ ...old, at: iso(NOW - HOUR) }], null, opts).readAt).toBe(NOW - MIN);
  });

  it("passes stalls on, and gives the latest end: a reset's, or five hours on with none", () => {
    const stalled = (/** @type {number | null} */ resetsAt) => ({ at: iso(NOW - HOUR), error: "rate_limit", resetsAt: resetsAt && iso(resetsAt), pid: 1 }); // prettier-ignore
    const withReset = reading("s1", 30, { stalled: stalled(NOW + 30 * MIN) });
    const none = reading("s2", 30, { stalled: stalled(null) });
    expect(accountReading([withReset], null, opts).stalledUntil).toBe(NOW + 30 * MIN);
    const both = accountReading([withReset, none], null, opts);
    expect(both.stalledUntil).toBe(NOW + 4 * HOUR);
    expect(both.usage.stalled.map((s) => [s.session, s.resetsAt])).toEqual([
      ["s1", NOW + 30 * MIN],
      ["s2", null],
    ]);
  });

  it("limits no account by one model's own limit (RISA-5303)", () => {
    const stalled = { at: iso(NOW), error: "rate_limit", resetsAt: iso(NOW + HOUR), pid: 1, model: "fable" };
    expect(accountReading([reading("s1", 30, { stalled })], null, opts).stalledUntil).toBeNull();
  });

  it("merges a program's own account when asked for it, as a session's drain does", () => {
    const list = [reading("s1", 30), reading("s2", 90, { account: "codex:/acct/codex" })];
    expect(accountReading(list, "codex:/acct/codex", opts).usage.fiveHour?.percent).toBe(90);
  });

  it("keeps its two times out of the merge, which goes on into stored facts", () => {
    const list = [reading("s1", 30)];
    expect(accountReading(list, null, opts).usage).toEqual(mergeReadings(list, opts));
  });
});

describe("lastLimits", () => {
  const CODEX = "codex:/acct/codex";
  const last = (/** @type {any[]} */ list, asked = new Map()) =>
    lastLimits({ folders: ["/a"], asked, read: () => list });

  it("gives a program's own account its last figures, however old and past their reset, and readAccounts still none", () => {
    const at = iso(NOW - 9 * HOUR);
    const windows = {
      fiveHour: { percent: 80, at, changedAt: at, resetsAt: iso(NOW - 5 * HOUR) },
      sevenDay: { percent: 9, at, changedAt: at, resetsAt: iso(NOW + HOUR) },
    };
    const list = [{ session: "s1", account: CODEX, windows }];
    const t = NOW - 9 * HOUR;
    expect(last(list).get(CODEX)).toEqual({
      five_hour: { percent: 80, resetsAt: NOW - 5 * HOUR, at: t, changedAt: t },
      weekly: { percent: 9, resetsAt: NOW + HOUR, at: t, changedAt: t },
    });
    expect(accountsIn(list, [CODEX]).get(CODEX)?.usage.known).toBe(false);
    expect(accountReading(list, CODEX, { now: NOW, staleMs: Infinity }).usage.fiveHour).toBeNull();
  });

  it("names an account only a session that left it knew", () => {
    const { windows } = reading("s1", 30);
    const list = [reading("s1", 5, { account: "/acct/quiet", left: [{ account: "/acct/ember", windows }] })];
    expect(last(list).get("/acct/ember")?.five_hour?.percent).toBe(30);
  });

  it("dates an asked figure by when it changed, and one not given keeps its last", () => {
    const resetsAt = NOW + HOUR;
    const ask = (/** @type {any} */ before, /** @type {any} */ windows, /** @type {number} */ now) =>
      nextAsked(before, windows, { account: "/acct/ember", now });
    const both = { weekly: { percent: 45, resetsAt }, "weekly:fable": { percent: 7, resetsAt } };
    const first = ask(null, both, NOW - 3 * MIN);
    const again = ask(first, { weekly: { percent: 45, resetsAt } }, NOW - MIN);
    expect(last([], new Map([["/acct/ember", again]])).get("/acct/ember")).toEqual({
      weekly: { percent: 45, resetsAt, at: NOW - MIN, changedAt: NOW - 3 * MIN },
      "weekly:fable": { percent: 7, resetsAt, at: NOW - 3 * MIN, changedAt: NOW - 3 * MIN },
    });
  });
});

describe("lastLimits, of several readings", () => {
  const week = (/** @type {string} */ session, /** @type {any} */ w) => ({
    session,
    windows: {
      sevenDay: { ...w, at: iso(w.at), changedAt: iso(w.changedAt), resetsAt: w.resetsAt && iso(w.resetsAt) },
    },
  });
  const weekly = (/** @type {any[]} */ ...list) =>
    lastLimits({ folders: ["/a"], asked: new Map(), read: () => list }).get(null)?.weekly;

  it("takes the figure that changed last over one with a later reset, and one with no reset over an old dated one", () => {
    const former = week("s1", { percent: 60, resetsAt: NOW + 9 * HOUR, at: NOW, changedAt: NOW - HOUR });
    const now = { percent: 5, at: NOW - MIN, changedAt: NOW - MIN };
    expect(weekly(former, week("s2", { ...now, resetsAt: NOW + HOUR }))?.percent).toBe(5);
    expect(weekly(former, week("s2", { ...now, resetsAt: null }))?.percent).toBe(5);
  });

  it("dates a figure by the last reading that held it, whichever changed last", () => {
    const resetsAt = NOW + HOUR;
    const idle = week("s1", { percent: 31, resetsAt, at: NOW - HOUR, changedAt: NOW - HOUR });
    const confirmed = week("s2", { percent: 31, resetsAt, at: NOW, changedAt: NOW - 2 * HOUR });
    expect(weekly(idle, confirmed)).toMatchObject({ percent: 31, at: NOW, changedAt: NOW - HOUR });
  });
});

describe("the readings folder", () => {
  it("is this repo's own first, then each configured repo's", () => {
    expect(usageFolders("/u", [{ path: "/a" }, { path: "/b" }])).toEqual([
      "/u",
      "/a/.loops/.usage",
      "/b/.loops/.usage",
    ]);
    expect(usageFolders("/u")).toEqual(["/u"]);
  });

  it("is the main checkout's, unless the env names one or the sessions folder it is beside", () => {
    expect(usageFolder("/repo")).toBe("/repo/.loops/.usage");
    expect(usageFolderFor("/repo", {})).toBe("/repo/.loops/.usage");
    expect(usageFolderFor("/repo", { RISA_SESSIONS_DIR: "/x/.sessions" })).toBe("/x/.usage");
    expect(usageFolderFor("/repo", { RISA_USAGE_DIR: "/u", RISA_SESSIONS_DIR: "/x/.sessions" })).toBe("/u");
  });
});

describe("one model's own limit", () => {
  it("says a model's own limit is spent, by its alias or id, until the last such stall ends (RISA-5612)", () => {
    const of = (/** @type {any[]} */ ...modelStalled) => /** @type {any} */ ({ modelStalled });
    const week = NOW + 9e7;
    const stall = { session: "prd-a", model: "fable", at: NOW, resetsAt: null };
    const bare = /** @type {any} */ (modelLimit(of(stall), "fable"));
    expect(bare).toMatchObject({ model: "fable", resetsAt: null });
    expect([bare.until - 1, bare.until].map((t) => stallHolds(stall, t))).toEqual([true, false]);
    const until = modelLimit(of(stall, { ...stall, resetsAt: week }), "claude-fable-5-2")?.until;
    expect(until).toBe(week);
    for (const model of ["opus", "gpt-test", null]) expect(modelLimit(of(stall), model)).toBeNull();
  });
});
