// The keep-alive's acts (step-keep-alive.ts, tender-wait-step.ts) and the push's (step-push.ts) on a fake
// door: no folder, no process. The decision is keep-alive.test.mjs's, whole ticks of it
// dispatch-keep-alive.test.mjs's.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPORT_DAYS, dismissAsk, listAsks } from "../attention/door.ts";
import { expireReports } from "../attention/tidy.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { KEEP_SESSION } from "../shared/dispatch-names.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnInbox, actOnKept, inboxProgram, inboxReport } from "./step-keep-alive.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { keptDownStep } from "./step-kept-down.ts";
import { leadStep } from "./step-lead.ts";
import { pushOne } from "./step-push.ts";
import { takeStep } from "./step.ts";
import { actOnWait, tenderWait } from "./tender-wait-step.ts";

const NOW = Date.parse("2027-01-15T12:00:00Z");
const tick = { accountAt: "t1" };
/** @param {any[]} decisions @param {{ answers?: Parameters<typeof fakeDoor>[0], keepAlive?: any }} [more] */
const keep = (decisions, { answers = {}, keepAlive = {} } = {}) => {
  const fake = fakeDoor({ accountAt: "t1", ...answers }, { keepAlive });
  /** @type {string[]} */ const lines = [];
  const acted = actOnKept(decisions, { now: NOW, tick }, fake.door, (l) => lines.push(l));
  return { acted, lines, calls: fake.calls, keepAlive: /** @type {any} */ (fake.state.keepAlive) };
};
const names = (/** @type {unknown[][]} */ calls) => calls.map(([name]) => name);
const open = { kind: "backlog", action: "open", why: "dead", deaths: 1 };

describe("the keep-alive's act", () => {
  it("records and opens a dead session; a launch that failed keeps its entry, a death", () => {
    const opened = keep([open]);
    expect(names(opened.calls)).toEqual(["recordKept", "openKept"]);
    expect([opened.acted, opened.keepAlive.backlog]).toEqual([true, { deaths: 1, openedAt: NOW }]);
    const failed = keep([open], { answers: { outcome: { ok: false, said: "untrusted" } } });
    expect(failed.keepAlive.backlog.openedAt).toBe(NOW);
    expect(failed.lines.join()).toContain("its launch failed (untrusted), counted as a death");
  });

  it("opens nothing when the session came up or the account moved since the facts were read", () => {
    for (const answers of [{ up: ["backlog"] }, { accountAt: "t2" }]) {
      const { acted, calls, keepAlive } = keep([open], { answers });
      expect([acted, calls, keepAlive]).toEqual([false, [], {}]);
    }
  });

  it("asks about one that keeps dying, notes the question and pushes it", () => {
    const ask = { kind: "inbox", action: "ask", why: "dies", deaths: 3, text: "open it?", options: ["yes"] };
    const { calls, keepAlive } = keep([ask]);
    expect(calls).toEqual([
      ["ask", { topic: "inbox", text: "open it?", session: KEEP_SESSION, options: ["yes"], pinned: true }],
      ["push", "the line to push"],
    ]);
    expect(keepAlive.inbox).toEqual({ deaths: 3, asked: { id: "a7" } });
    const unfiled = { failed: "down", exit: 1, said: "failed (exit 1): down" };
    const not = keep([ask], { answers: { asked: unfiled } });
    expect([not.acted, names(not.calls), not.keepAlive]).toEqual([true, ["ask"], {}]);
  });

  it("forgets the deaths of one that lived long enough", () => {
    const { acted, keepAlive } = keep([{ kind: "backlog", action: "none", why: "live", reset: true }], {
      keepAlive: { backlog: { deaths: 2 } },
    });
    expect([acted, keepAlive]).toEqual([false, {}]);
  });
});

describe("the inbox that can't open", () => {
  it("is judged on the program its setting's model runs on, the default one's when none can be told (RISA-5427)", () => {
    const file = join(testTempDir("inbox-program-"), "machine.json");
    const on = (/** @type {string} */ text) => {
      writeFileSync(file, text);
      /** @type {string[]} */ const lines = [];
      const cli = inboxProgram({ ...process.env, RISA_MACHINE_CONFIG: file }, (l) => lines.push(l));
      return [cli, lines.length];
    };
    const set = (/** @type {string} */ inboxModel) => JSON.stringify({ repos: [], sessions: { inboxModel } });
    expect(on(set("gpt-test"))).toEqual(["codex", 0]);
    expect(on(set("sonnet"))).toEqual(["claude", 0]);
    expect(on(set("warble-3"))).toEqual([undefined, 1]);
    expect(on("not json")).toEqual([undefined, 1]);
  });

  it("is reported once, and again after a trusted spell", () => {
    expect(inboxReport("untrusted", false)).toBe("report");
    expect(inboxReport("untrusted", true)).toBe("none");
    expect(inboxReport(null, true)).toBe("forget");
    expect(inboxReport(null, false)).toBe("none");
  });

  it("is marked reported only once the report is filed", () => {
    const filed = fakeDoor();
    expect(actOnInbox("untrusted", false, filed.door, () => {})).toBe(true);
    expect(filed.state.inboxReported).toBe(true);
    const failed = fakeDoor({ report: "the hub is down" });
    expect(actOnInbox("untrusted", false, failed.door, () => {})).toBe(false);
    expect(failed.state.inboxReported).toBeUndefined();
  });
});

describe("the tender's own wait", () => {
  const since = new Date(NOW - 6 * 60_000).toISOString();
  const at = { now: NOW, waitMs: 5 * 60_000 };

  it("is reported once past the wait, again for a new one, and forgotten when it ends", () => {
    expect(tenderWait(since, undefined, at)).toEqual({ report: since });
    expect(tenderWait(since, since, at)).toBe("none");
    expect(tenderWait(since, "earlier", at)).toEqual({ report: since });
    expect(tenderWait(since, since, { ...at, waitMs: 7 * 60_000 })).toBe("forget");
    expect(tenderWait(undefined, undefined, at)).toBe("none");
  });

  it("is marked reported only once the report is filed", () => {
    const failed = fakeDoor({ report: "the hub is down" });
    expect(actOnWait({ report: since }, failed.door, () => {})).toBe(false);
    expect(failed.state.tenderWaitReported).toBeUndefined();
  });
});

describe("the push of a headless session's question", () => {
  const ask = /** @type {any} */ ({ id: "a9", topic: "x", session: "prd-x" });

  it("marks the question once the helper started, never one that didn't", () => {
    const started = fakeDoor();
    expect(pushOne(ask, "line", NOW, started.door, () => {})).toBe(true);
    expect(names(started.calls)).toEqual(["push", "markPushed"]);
    const failed = fakeDoor({ push: "no daemon" });
    /** @type {string[]} */ const lines = [];
    expect(pushOne(ask, "line", NOW, failed.door, (l) => lines.push(l))).toBe(false);
    expect(names(failed.calls)).toEqual(["push"]);
    expect(lines.join()).toContain("no daemon");
  });
});

describe("a lead that stays unknown (RISA-5512)", () => {
  /** Ticks of galley's lead step, each `at(minutes, answer)`; the reports filed so far. */
  const ticks = () => {
    const dir = testTempDir("lead-unknown-");
    const [state, asks] = [join(dir, "state.json"), join(dir, "asks")];
    writeFileSync(state, "{}");
    mkdirSync(asks);
    const env = { RISA_MACHINE_NAME: "galley", RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: "" };
    return (/** @type {number} */ minutes, /** @type {any} */ answer, more = {}) => {
      const facts = /** @type {any} */ ({
        p: { main: dir, state, asks },
        g: { state: {}, facts: { now: NOW + minutes * 60_000, sessions: [], work: { on: true } } },
        env,
        mode: { dryRun: false, hubDown: false, ...more },
      });
      const home = {
        INBOX_LEAD: "inbox",
        targetOf: () => ({ project: "bakery", store: {} }),
        inboxKeeper: () => null,
        leadTick: () => answer,
        leadsNow: () => {
          throw new Error(answer.unknown);
        },
      };
      const earlier = /** @type {any} */ ({ home, hub: null });
      takeStep(leadStep, facts, earlier);
      return listAsks(asks, { all: true }).map((a) => a.text);
    };
  };
  const UNREAD = { unknown: "the marker can't be read", mend: "correct it" };

  it("is reported once when the store's marker is why", () => {
    const at = ticks();
    expect(at(0, UNREAD)).toEqual([]);
    at(10, UNREAD);
    const filed = at(30, UNREAD);
    expect(filed).toHaveLength(1);
    expect(filed[0]).toContain(UNREAD.unknown);
  });

  it("is not when the hub can't say, nor on a dry run or while the hub is out", () => {
    const at = ticks();
    at(0, { unknown: "the hub can't be reached" });
    expect(at(30, { unknown: "the hub can't be reached" })).toEqual([]);
    at(31, UNREAD);
    at(60, UNREAD, { hubDown: true });
    expect(at(61, UNREAD, { dryRun: true })).toEqual([]);
  });

  it("counts from the last tick that knew the lead", () => {
    const at = ticks();
    at(0, UNREAD);
    at(5, { holds: false, machine: "pantry" });
    at(6, UNREAD);
    expect(at(12, UNREAD)).toEqual([]);
  });
});

describe("a throw once the lease has its answer (RISA-5483)", () => {
  it("leaves this machine the lead it is: the notice, the inbox's lease and the state each fail alone", () => {
    const dir = testTempDir("lead-throw-");
    // A folder where the state file belongs: every read and write of it fails.
    const state = join(dir, "state.json");
    mkdirSync(state);
    const env = { RISA_MACHINE_NAME: "galley", RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: "" };
    const facts = /** @type {any} */ ({
      p: { main: dir, state, asks: join(dir, "asks") },
      g: { state: {}, facts: { now: NOW, sessions: [], work: { on: true } } },
      env,
      mode: { dryRun: false, hubDown: false },
    });
    /** @type {string[]} */ const lines = [];
    const led = (/** @type {any} */ answer) => {
      const home = {
        INBOX_LEAD: "inbox",
        targetOf: () => ({ project: "bakery", store: {} }),
        inboxKeeper: () => ({ main: dir }),
        leadTick: (/** @type {{ project: string }} */ { project }) => {
          if (project === "inbox") throw new Error("the inbox's row is odd");
          return answer;
        },
      };
      return leadStep.step(facts, /** @type {any} */ ({ home, hub: null }), (l) => lines.push(l));
    };
    // The notice of an unread marker is the one that writes: its throw leaves the answer's own words.
    expect(led({ unknown: "the marker is odd", mend: "correct it" }).notLead).toContain("the marker is odd");
    expect(lines.join("\n")).toContain("notice wasn't kept");
    const now = led({ holds: true, since: "", took: true });
    expect(now).toMatchObject({ holds: true, notLead: null });
    expect(now.inboxWhy).toContain("the inbox's row is odd");
    expect(lines.join("\n")).toMatch(/wasn't kept in the state/);
  });
});

describe("a standing session that is down and can't open (RISA-5515)", () => {
  const FULL = { drain: { state: "limited", why: "usage at 97%" } };
  const held = {
    all: [{ name: "work", loggedIn: false, line: "log in here" }],
    loggedOut: new Set(["work"]),
  };
  const OUT = { logins: { ...held, of: () => ({ name: "work", out: true, follows: false, record: false }) } };
  const pantry = { machine: "pantry", tags: [], projects: [{ project: "bread", ready: true }] };
  /** Ticks of galley's step, `at(minutes, earlier, more)`: the reports still open. DOWN: the kinds with no live session. */
  const ticks = () => {
    const dir = testTempDir("kept-down-");
    const [state, asks] = [join(dir, "state.json"), join(dir, "asks")];
    writeFileSync(state, "{}");
    mkdirSync(asks);
    const env = {
      RISA_CONFIG: FIXTURE_CONFIG,
      RISA_MACHINE_CONFIG: "",
      RISA_HUB_URL: "",
      RISA_TENDER: "off",
    };
    /** @type {string[]} */ const lines = [];
    const every = () => listAsks(asks, { all: true });
    const open = () => every().filter((a) => !a.doneAt);
    const at = (
      /** @type {number} */ minutes,
      /** @type {any} */ earlier = {},
      /** @type {any} */ {
        down = ["backlog"],
        unknown = [],
        starting = [],
        rotating = [],
        mode = {},
        more = {},
        work = { on: true },
      } = {},
    ) => {
      const sessions = ["backlog", "inbox", "tender"].map((name) => ({
        name,
        live: !down.includes(name),
        starting: starting.includes(name),
        rotating: rotating.includes(name),
        unknown: unknown.includes(name),
      }));
      const facts = /** @type {any} */ ({
        p: { main: dir, state, asks },
        g: { state: {}, records: [], facts: { now: NOW + minutes * 60_000, sessions, work, asks: open() } },
        env: { ...env, ...more },
        mode: { dryRun: false, hubDown: false, notLead: null, ...mode },
      });
      const given = { drain: { state: "normal", why: "" }, logins: null, inboxHeld: null };
      const away = { project: false, inbox: false };
      const place = { away, fleet: null, target: null, machine: "galley", leads: false };
      keptDownStep.step(facts, /** @type {any} */ ({ ...given, ...place, ...earlier }), (l) => lines.push(l));
      return open().map((a) => a.text);
    };
    /** The state as CHANGE leaves it, as a pause or a crash may; its marks. */
    const marks = (/** @type {any} */ change) => {
      const s = JSON.parse(readFileSync(state, "utf8"));
      if (change) writeFileSync(state, JSON.stringify(change(s)));
      return s.keptDown ?? {};
    };
    return { at, lines, asks, marks, every };
  };

  it("is reported once past ten minutes, and the report ends only once it is open or kept elsewhere", () => {
    const { at } = ticks();
    expect(at(0, FULL)).toEqual([]);
    expect(at(9, FULL)).toEqual([]);
    const filed = at(10, FULL);
    expect(filed).toHaveLength(1);
    for (const part of ["backlog", "usage at 97%", "galley"]) expect(filed[0]).toContain(part);
    expect(filed[0]).not.toContain("lead take");
    // Another number, another cause, free to open, or not told how it stands: it is still down.
    expect(at(30, { drain: { state: "limited", why: "usage at 99%" } })).toEqual(filed);
    expect(at(31, OUT)).toEqual(filed);
    expect(at(32)).toEqual(filed);
    expect(at(33, {}, { unknown: ["backlog"] })).toEqual(filed);
    expect(at(34, {}, { rotating: ["backlog"] })).toEqual(filed);
    expect(at(35, {}, { down: [], starting: ["backlog"] })).toEqual(filed);
    expect(at(36, {}, { mode: { notLead: "bread's lead isn't known" } })).toEqual(filed);
    expect(at(37, {}, { work: { on: false, why: "off" } })).toEqual(filed);
    expect(at(38, {}, { down: [] })).toEqual([]);
    // A later spell is a new one, though its words are the same.
    expect(at(40, FULL)).toEqual([]);
    expect(at(51, FULL)).toEqual(filed);
    expect(at(52, { ...FULL, away: { project: true, inbox: false } })).toEqual([]);
  });

  it("has a report and a clock of its own, and an untold hold that ends leaves none running", () => {
    const { at } = ticks();
    const both = { down: ["backlog", "inbox"] };
    at(0, FULL);
    expect(at(10, FULL, both)).toHaveLength(1);
    expect(at(19, FULL, both)).toHaveLength(1);
    expect(at(20, FULL, both).join()).toContain("inbox");
    expect(at(21, FULL, { down: ["inbox"] })).toEqual([expect.stringContaining("inbox")]);
    const gap = ticks();
    gap.at(0, FULL);
    gap.at(5);
    gap.at(8, FULL);
    expect(gap.at(12, FULL)).toEqual([]);
    expect(gap.at(18, FULL)).toHaveLength(1);
  });

  it("names a login, or sessions turned off, as the cause", () => {
    const login = ticks();
    login.at(0, OUT);
    expect(login.at(10, OUT)).toEqual([expect.stringContaining("log in here")]);
    const off = ticks();
    const more = { RISA_KEEP_SESSIONS: "off" };
    off.at(0, {}, { more });
    expect(off.at(10, {}, { more })[0]).toContain("RISA_KEEP_SESSIONS");
  });

  it("offers the lead by the lease's own name, only where one is held and another machine works on the project", () => {
    const fleet = { machinesNow: () => ({ pantry, galley: { ...pantry, machine: "galley" } }) };
    const shared = { ...FULL, fleet, target: { project: "bread", store: {} }, leads: true };
    const told = (/** @type {any} */ earlier, down = ["backlog"]) => {
      const { at, lines } = ticks();
      at(0, earlier, { down });
      return { text: at(10, earlier, { down })[0], lines };
    };
    const { text } = told(shared);
    for (const part of ["lead take bread", "pantry", "still running on galley"]) expect(text).toContain(part);
    expect(told({ ...shared, leads: false }).text).not.toContain("lead take");
    expect(told(shared, ["inbox"]).text).not.toContain("lead take");
    // Records that can't be read leave the report without the offer, never unfiled.
    const machinesNow = () => {
      throw new Error("the hub is out");
    };
    const blind = told({ ...shared, fleet: { machinesNow } });
    expect(blind.text).not.toContain("lead take");
    expect(blind.lines.join()).toContain("the hub is out");
  });

  it("is filed once though its mark is lost, and the report still ends", () => {
    const lost = (/** @type {any} */ s) => ({ ...s, keptDown: undefined });
    for (const next of ["down", "open"]) {
      const { at, marks, every } = ticks();
      at(0, FULL);
      const filed = at(10, FULL);
      marks(lost);
      if (next === "down") for (const m of [11, 30]) expect(at(m, FULL)).toEqual(filed);
      expect(at(40, {}, { down: [] })).toEqual([]);
      expect([marks(null), every().length]).toEqual([{}, 1]);
    }
  });

  it("whose report couldn't be ended keeps it through the next spell, and it ends after that", () => {
    const { at, asks, marks, lines } = ticks();
    at(0, FULL);
    const old = at(10, FULL);
    chmodSync(asks, 0o500);
    try {
      at(11, {}, { down: [] });
    } finally {
      chmodSync(asks, 0o700);
    }
    expect(lines.join()).toContain("the report on backlog wasn't brought up to date");
    expect(marks(null)).toEqual({});
    expect(at(12, FULL)).toEqual(old);
    expect(at(40, FULL)).toEqual(old);
    expect(at(41, {}, { down: [] })).toEqual([]);
  });

  it("that isn't kept for a tick keeps its report, and files none, until it is open", () => {
    const { at } = ticks();
    const on = { down: ["tender"], more: { RISA_TENDER: "on" } };
    at(0, FULL, on);
    expect(at(11, FULL, { down: ["tender"] })).toEqual([]);
    const filed = at(12, FULL, on);
    expect(filed).toEqual([expect.stringContaining("The tender session")]);
    expect(at(13, FULL, { down: ["tender"] })).toEqual(filed);
    expect(at(14, FULL, { down: [] })).toEqual([]);
  });

  it("isn't one that is live or kept elsewhere, a dry run only says it, and a dismissed report stays so", () => {
    const quiet = ticks();
    for (const m of [0, 20]) {
      expect(quiet.at(m, FULL, { down: [] })).toEqual([]);
      expect(quiet.at(m, FULL, { mode: { notLead: "pantry leads" } })).toEqual([]);
      expect(quiet.at(m, FULL, { mode: { dryRun: true } })).toEqual([]);
    }
    expect(quiet.lines.join()).toContain("backlog");
    expect(quiet.marks(null)).toEqual({});
    const { at, asks, every } = ticks();
    at(0, FULL);
    at(10, FULL);
    dismissAsk(asks, every()[0].id, { now: NOW });
    expect(at(12, FULL)).toEqual([]);
    expect(at(60, FULL)).toEqual([]);
  });

  it("is told again once the tidy expired its report, the session still down", () => {
    const { at, asks, every } = ticks();
    at(0, FULL);
    const filed = at(10, FULL);
    const late = 10 + (REPORT_DAYS + 1) * 24 * 60;
    expireReports(asks, { now: NOW + late * 60_000, fromOrchestrator: () => false });
    expect(at(late, FULL)).toEqual(filed);
    expect(at(late + 20, FULL)).toEqual(filed);
    expect(every()).toHaveLength(2);
    // One expired as it was filed, its topic done, would go at each tick: it isn't filed again.
    const doneTopics = new Set(["keep-alive"]);
    expireReports(asks, { now: NOW + (late + 21) * 60_000, doneTopics, fromOrchestrator: () => false });
    for (const m of [22, 60]) expect(at(late + m, FULL)).toEqual([]);
    expect(every()).toHaveLength(2);
  });
});
