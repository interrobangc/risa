// The keep-alive's acts (step-keep-alive.ts, tender-wait-step.ts) and the push's (step-push.ts) on a fake
// door: no folder, no process. The decision is keep-alive.test.mjs's, whole ticks of it
// dispatch-keep-alive.test.mjs's.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dismissAsk, listAsks } from "../attention/door.ts";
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
    const home = {
      INBOX_LEAD: "inbox",
      targetOf: () => ({ project: "bakery", store: {} }),
      inboxKeeper: () => ({ main: dir }),
      leadTick: (/** @type {{ project: string }} */ { project }) => {
        if (project === "inbox") throw new Error("the inbox's row is odd");
        return { holds: true, since: "", took: true };
      },
    };
    /** @type {string[]} */ const lines = [];
    const now = leadStep.step(facts, /** @type {any} */ ({ home, hub: null }), (l) => lines.push(l));
    expect(now).toMatchObject({ holds: true, notLead: null });
    expect(now.inboxWhy).toContain("the inbox's row is odd");
    expect(lines.join("\n")).toMatch(/wasn't kept in the state/);
  });
});

describe("standing sessions that are down and can't open (RISA-5515)", () => {
  const FULL = { drain: { state: "limited", why: "usage at 97%" } };
  const pantry = { machine: "pantry", tags: [], projects: [{ project: "bakery", ready: true }] };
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
    const at = (
      /** @type {number} */ minutes,
      /** @type {any} */ earlier = {},
      /** @type {any} */ { down = ["backlog"], unknown = [], mode = {}, more = {} } = {},
    ) => {
      const sessions = ["backlog", "inbox"].map((name) => ({
        name,
        live: !down.includes(name),
        unknown: unknown.includes(name),
      }));
      const facts = /** @type {any} */ ({
        p: { main: dir, state, asks },
        g: { state: {}, records: [], facts: { now: NOW + minutes * 60_000, sessions, work: { on: true } } },
        env: { ...env, ...more },
        mode: { dryRun: false, hubDown: false, notLead: null, ...mode },
      });
      const given = { drain: { state: "normal", why: "" }, logins: null, inboxHeld: null, hub: null };
      const place = { fleet: null, target: null, machine: "galley" };
      keptDownStep.step(facts, /** @type {any} */ ({ ...given, ...place, ...earlier }), (l) => lines.push(l));
      return listAsks(asks, { all: true })
        .filter((a) => !a.doneAt)
        .map((a) => a.text);
    };
    return { at, lines, asks };
  };

  it("are reported once per cause past ten minutes, whatever its numbers, and the report ends as they open", () => {
    const { at } = ticks();
    const both = { down: ["backlog", "inbox"] };
    expect(at(0, FULL, both)).toEqual([]);
    expect(at(9, FULL, both)).toEqual([]);
    const filed = at(10, FULL, both);
    expect(filed).toHaveLength(1);
    for (const part of ["backlog", "inbox", "usage at 97%", "galley"]) expect(filed[0]).toContain(part);
    expect(filed[0]).not.toContain("lead take");
    expect(at(30, { drain: { state: "limited", why: "usage at 99%" } }, both)).toEqual(filed);
    expect(at(31, {}, { down: [] })).toEqual([]);
    // A later spell is a new one.
    expect(at(40, FULL)).toEqual([]);
    expect(at(51, FULL)).toHaveLength(1);
  });

  it("name a login, or sessions turned off, as the cause", () => {
    const held = {
      all: [{ name: "work", loggedIn: false, line: "log in here" }],
      loggedOut: new Set(["work"]),
    };
    const logins = { ...held, of: () => ({ name: "work", out: true, follows: false, record: false }) };
    const login = ticks();
    login.at(0, { logins });
    expect(login.at(10, { logins })[0]).toContain("log in here");
    const off = ticks();
    const more = { RISA_KEEP_SESSIONS: "off" };
    off.at(0, {}, { more });
    expect(off.at(10, {}, { more })[0]).toContain("RISA_KEEP_SESSIONS");
  });

  it("offer the lead only where another machine works on the project, for a session the lead moves", () => {
    const fleet = { machinesNow: () => ({ pantry, galley: { ...pantry, machine: "galley" } }) };
    const shared = { ...FULL, fleet, target: { project: "bakery", store: {} } };
    const one = ticks();
    one.at(0, shared);
    expect(one.at(10, shared)[0]).toMatch(/pantry works on.*lead take.*end the ones still running on galley/);
    const inbox = ticks();
    inbox.at(0, shared, { down: ["inbox"] });
    expect(inbox.at(10, shared, { down: ["inbox"] })[0]).not.toContain("lead take");
    // Records that can't be read leave the report without the offer, never unfiled.
    const unread = {
      ...shared,
      fleet: {
        machinesNow: () => {
          throw new Error("the hub is out");
        },
      },
    };
    const blind = ticks();
    blind.at(0, unread);
    expect(blind.at(10, unread)[0]).not.toContain("lead take");
    expect(blind.lines.join()).toContain("the hub is out");
  });

  it("are none while live, kept elsewhere or unreadable, and a dry run only says them", () => {
    const quiet = ticks();
    for (const m of [0, 20]) {
      expect(quiet.at(m, FULL, { down: [] })).toEqual([]);
      expect(quiet.at(m, FULL, { mode: { notLead: "pantry leads" } })).toEqual([]);
      expect(quiet.at(m, FULL, { mode: { dryRun: true } })).toEqual([]);
    }
    expect(quiet.lines.join()).toContain("backlog");
    // A session nobody can read ends no report, and one the user dismissed is left so.
    const { at, asks } = ticks();
    at(0, FULL);
    const filed = at(10, FULL);
    expect(at(11, FULL, { unknown: ["backlog"] })).toEqual(filed);
    dismissAsk(asks, listAsks(asks, { all: true })[0].id, { now: NOW });
    expect(at(12, FULL)).toEqual([]);
    expect(at(13, {}, { down: [] })).toEqual([]);
  });
});
