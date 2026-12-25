// The keep-alive's acts (step-keep-alive.ts, tender-wait-step.ts) and the push's (step-push.ts) on a fake
// door: no folder, no process. The decision is keep-alive.test.mjs's, whole ticks of it
// dispatch-keep-alive.test.mjs's.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listAsks } from "../attention/door.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { KEEP_SESSION } from "../shared/dispatch-names.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnInbox, actOnKept, inboxProgram, inboxReport } from "./step-keep-alive.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { HOLD_MS, giveLead, offerLead, renewLead, takeLead } from "../fleet/lead-rules.ts";
import { START_GRACE_MS, isUp } from "./keep-alive.ts";
import { OFFER_MS, machineWithRoom } from "./lead-offer.ts";
import { pushOne } from "./step-push.ts";
import { leadStep } from "./step-lead.ts";
import { takeStep } from "./step.ts";
import { actOnWait, tenderWait } from "./tender-wait-step.ts";

const NOW = Date.parse("2027-01-15T12:00:00Z");
const tick = { accountAt: "t1" };
const NORMAL = { state: "normal", why: "" };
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
      const earlier = /** @type {any} */ ({ home, hub: null, fleet: null, drain: NORMAL, logins: null });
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

describe("a lead that can't open its standing sessions (RISA-5481)", () => {
  const LIMITED = { state: "limited", why: "the week is used up" };
  const account = (/** @type {string} */ name, /** @type {number | null} */ sevenDay) => ({
    name,
    fiveHour: null,
    sevenDay,
    resetsAt: null,
    stalled: false,
  });
  const record = (/** @type {string} */ machine, /** @type {any[]} */ accounts, ready = true) =>
    /** @type {any} */ ({
      machine,
      at: new Date(NOW).toISOString(),
      accounts,
      tags: [],
      projects: [{ project: "bakery", ready, why: [] }],
    });
  /** Both machines' records: galley's account is full, pantry's own has room. */
  const roomOnPantry = {
    galley: record("galley", [account("work", 100)]),
    pantry: record("pantry", [account("home", 10)]),
  };

  /** Two machines' lead steps on one lease, by the lease's own rules and one clock. */
  const kitchen = (/** @type {() => any} */ records = () => roomOnPantry, fast = 0) => {
    /** @type {any} */ let row = null;
    // The hub's clock; each machine's own is FAST ahead of it.
    let now = NOW;
    const at = (/** @type {string} */ machine) => {
      const dir = testTempDir("lead-offer-");
      const state = join(dir, "state.json");
      writeFileSync(state, "{}");
      const env = { RISA_MACHINE_NAME: machine, RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: "" };
      const home = {
        INBOX_LEAD: "inbox",
        targetOf: () => ({ project: "bakery", store: {} }),
        inboxKeeper: () => null,
        leadTick: (/** @type {any} */ { project, work, edit: how }) => {
          if (project !== "bakery") return null;
          const edit = !work
            ? giveLead(row, machine)
            : how === "offer"
              ? offerLead(row, machine, now)
              : how === "renew" || row?.machine === machine
                ? renewLead(row, machine, now)
                : takeLead(row, { project, machine }, now);
          row = edit.row;
          return row?.machine === machine
            ? { holds: true, since: row.since, took: edit.changed }
            : { holds: false, machine: row?.machine ?? null };
        },
      };
      return (drain = NORMAL, /** @type {(string | object)[]} */ live = [], more = {}) => {
        const sessions = live.map((s) => (typeof s === "string" ? { name: s, live: true } : s));
        const facts = /** @type {any} */ ({
          p: { main: dir, state },
          g: {
            state: JSON.parse(readFileSync(state, "utf8")),
            facts: { now: now + fast, sessions, work: { on: true } },
          },
          env: { ...env, ...more },
          mode: { dryRun: false },
        });
        const earlier = /** @type {any} */ ({
          home,
          hub: null,
          fleet: { machinesNow: records },
          drain,
          logins: null,
          clock: () => now + fast,
        });
        const { result, lines } = takeStep(leadStep, facts, earlier);
        return { leads: result?.holds, notLead: result?.notLead ?? "", lines: lines.join("\n") };
      };
    };
    return {
      galley: at("galley"),
      pantry: at("pantry"),
      wait: (/** @type {number} */ ms) => void (now += ms),
      holder: () => row?.machine ?? null,
      /** The user's `risa lead take` on MACHINE. */
      take: (/** @type {string} */ machine) =>
        void (row = takeLead(row, { project: "bakery", machine }, now, { force: true }).row),
    };
  };

  it("gives the lease up in the tick that finds it, and the machine with room leads from its next one", () => {
    const k = kitchen();
    expect(k.galley().leads).toBe(true);
    k.wait(HOLD_MS);
    const gave = k.galley(LIMITED);
    expect([gave.leads, k.holder()]).toEqual([false, null]);
    expect(gave.notLead).toContain("pantry");
    expect(gave.notLead).toContain(LIMITED.why);
    // The giver leaves it alone meanwhile, though it is free.
    k.wait(60_000);
    expect([k.galley(LIMITED).leads, k.holder()]).toEqual([false, null]);
    expect(k.pantry().leads).toBe(true);
    // With room again it is one machine among the others: the lease stays where it went.
    k.wait(OFFER_MS);
    expect([k.galley().leads, k.holder()]).toEqual([false, "pantry"]);
  });

  it("leaves it for the other machine the whole wait, though its own room is back at once", () => {
    const k = kitchen();
    k.galley();
    k.wait(HOLD_MS);
    k.galley(LIMITED);
    k.wait(60_000);
    expect([k.galley().leads, k.holder()]).toEqual([false, null]);
    k.wait(OFFER_MS);
    expect(k.galley().leads).toBe(true);
  });

  it("waits the whole five minutes from the offer, though it slept between its tick's start and the offer", () => {
    let sleep = 0;
    const k = kitchen(() => {
      k.wait(sleep);
      return roomOnPantry;
    });
    k.galley();
    k.wait(HOLD_MS);
    sleep = OFFER_MS + 60_000;
    k.galley(LIMITED);
    sleep = 0;
    k.wait(OFFER_MS - 1);
    expect([k.galley().leads, k.holder()]).toEqual([false, null]);
    k.wait(1);
    expect(k.galley().leads).toBe(true);
  });

  it("keeps a lease the user moves back to it, during the wait and for its half hour, on the hub's clock", () => {
    const k = kitchen(undefined, HOLD_MS + 60_000);
    k.take("galley");
    // This machine's clock runs half an hour fast: the hub's says the lease is new.
    expect([k.galley(LIMITED).leads, k.holder()]).toEqual([true, "galley"]);
    k.wait(HOLD_MS);
    expect(k.galley(LIMITED).leads).toBe(false);
    k.wait(60_000);
    k.take("galley");
    for (const ms of [0, OFFER_MS, HOLD_MS - OFFER_MS - 1]) {
      k.wait(ms);
      expect([k.galley(LIMITED).leads, k.holder()]).toEqual([true, "galley"]);
    }
  });

  it("gives it up with its sessions turned off too", () => {
    const k = kitchen();
    k.galley();
    k.wait(HOLD_MS);
    expect(k.galley(NORMAL, [], { RISA_KEEP_SESSIONS: "off" }).leads).toBe(false);
  });

  it("takes it back when nobody wanted it, and keeps it a while before it offers it again", () => {
    const k = kitchen();
    k.galley();
    k.wait(HOLD_MS);
    k.galley(LIMITED);
    k.wait(OFFER_MS);
    expect(k.galley(LIMITED).leads).toBe(true);
    k.wait(HOLD_MS - 1);
    expect(k.galley(LIMITED).leads).toBe(true);
    k.wait(1);
    expect(k.galley(LIMITED).leads).toBe(false);
  });

  it("keeps it while its sessions are up, just after a take, and with no machine known to have room", () => {
    const up = kitchen();
    up.galley();
    up.wait(HOLD_MS);
    expect(up.galley(LIMITED, ["backlog", "tender", "coordinator"]).leads).toBe(true);
    const fresh = kitchen();
    fresh.galley();
    fresh.wait(HOLD_MS - 1);
    expect(fresh.galley(LIMITED).leads).toBe(true);
    const alone = kitchen(() => ({ galley: roomOnPantry.galley }));
    alone.galley();
    alone.wait(HOLD_MS);
    expect(alone.galley(LIMITED).leads).toBe(true);
    const unread = kitchen(() => {
      throw new Error("the hub is down");
    });
    unread.galley();
    unread.wait(HOLD_MS);
    const kept = unread.galley(LIMITED);
    expect([kept.leads, kept.lines.includes("the hub is down")]).toEqual([true, true]);
  });

  it.each([
    ["the backlog live, the coordinator down", ["backlog"]],
    ["the coordinator live, the backlog down", ["coordinator"]],
    ["the tender alone down", ["backlog", "coordinator"]],
    ["the backlog's liveness unread", [{ name: "backlog", live: false, unknown: true }]],
    ["the coordinator being rotated", [{ name: "coordinator", live: false, rotating: true }]],
  ])("keeps it with %s: the new lead would open a second one", (_what, sessions) => {
    const k = kitchen();
    k.galley();
    k.wait(HOLD_MS);
    expect([k.galley(LIMITED, sessions).leads, k.holder()]).toEqual([true, "galley"]);
    // Both down at last: now it goes.
    expect([k.galley(LIMITED).leads, k.holder()]).toEqual([false, null]);
  });

  it("gives it up with the tender alone live", () => {
    const k = kitchen();
    k.galley();
    k.wait(HOLD_MS);
    expect(k.galley(LIMITED, ["tender"]).leads).toBe(false);
  });

  it("counts a session it opened a moment ago as up", () => {
    const at = { sessions: [], keep: { backlog: { openedAt: NOW } } };
    expect(isUp("backlog", { ...at, now: NOW + START_GRACE_MS - 1 })).toBe(true);
    expect(isUp("backlog", { ...at, now: NOW + START_GRACE_MS })).toBe(false);
  });

  it("knows a machine with room by its record, an account full on one machine being full on all", () => {
    const at = { project: "bakery", machine: "galley", now: NOW, line: 90 };
    const pantry = (/** @type {any} */ a, ready = true) => ({
      galley: roomOnPantry.galley,
      pantry: record("pantry", [a], ready),
    });
    const until = new Date(NOW + 60_000).toISOString();
    const past = new Date(NOW - 60_000).toISOString();
    const last = (/** @type {any} */ l) => ({ ...account("home", null), last: { windows: [], ...l } });
    expect(machineWithRoom(roomOnPantry, at)).toBe("pantry");
    expect(machineWithRoom(pantry(account("home", null)), at)).toBe("pantry");
    expect(machineWithRoom(pantry(account("work", null)), at)).toBeNull();
    expect(machineWithRoom(pantry(account("home", 90)), at)).toBeNull();
    expect(machineWithRoom(pantry(last({ limitedUntil: until })), at)).toBeNull();
    expect(machineWithRoom(pantry(last({ limitedUntil: past })), at)).toBe("pantry");
    expect(machineWithRoom(pantry(last({ windows: [{ percent: 95, resetsAt: until }] })), at)).toBeNull();
    expect(machineWithRoom(pantry(account("home", 10), false), at)).toBeNull();
    // A full reading whose reset has passed is no longer full, as a start's pick has it.
    const spent = record("galley", [{ ...account("work", 100), resetsAt: past }]);
    expect(machineWithRoom({ galley: spent, pantry: record("pantry", [account("work", 5)]) }, at)).toBe(
      "pantry",
    );
  });
});
