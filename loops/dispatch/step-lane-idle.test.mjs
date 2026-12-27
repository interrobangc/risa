// The idle lane's act (step-lane-idle.ts) on a fake door: no folder, no process. Its decision is
// lane-idle.test.mjs's.
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LANE_IDLE_SESSION } from "./lane-idle.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import {
  actOnLaneIdle,
  clearMarks,
  idleMarksStep,
  laneIdleStep,
  lookAgain,
  tellOverdue,
} from "./step-lane-idle.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const on = { topic: "x", session: "prd-x", minutes: 17, why: "it waits on a9" };
const ENTRY = { pid: 7, toldAt: 5, why: on.why };

/** @param {any} action @param {{ prev?: any, next?: any, answers?: Parameters<typeof fakeDoor>[0], look?: any }} [more] */
const act = (action, { prev = {}, next = { x: { ...ENTRY } }, answers = {}, look = null } = {}) => {
  const fake = fakeDoor(answers, { laneIdle: prev });
  /** @type {string[]} */ const lines = [];
  const facts = { prev, next: structuredClone(next), now: 900, itemsOf: () => ["B-1"], look: () => look };
  const acted = actOnLaneIdle([{ ...on, ...action }], facts, fake.door, (l) => lines.push(l));
  return { acted, lines, calls: fake.calls, state: /** @type {any} */ (fake.state).laneIdle };
};

describe("the idle lane's act", () => {
  it("messages the session before its end and for a nudge, and files no question or report", () => {
    const told = act({ type: "tell", back: "once a9 is answered" });
    expect(told.calls).toEqual([["mail", expect.stringContaining("once a9 is answered"), "prd-x"]]);
    expect(told.calls[0][1]).toContain("17 min");
    // A session that signs off is never brought back: it is told not to.
    expect(told.calls[0][1]).toMatch(/without `\S+(?: \S+)? bye`/);
    expect(told.state).toEqual({ x: ENTRY });
    const nudged = act(
      { type: "nudge", why: "nothing it waits on" },
      { next: { x: { pid: 7, nudgedAt: 5 } } },
    );
    expect(nudged.calls.map(([name, , to]) => [name, to])).toEqual([["mail", "prd-x"]]);
  });

  const records = { "prd-x": /** @type {any} */ ({ pid: 7, kind: "prd" }) };
  const end = { type: "end", since: 77, question: "a9", waits: ["w1"] };
  const mark = { at: new Date(900).toISOString(), items: ["B-1"], question: "a9", waits: ["w1"] };

  it("marks the record, then ends the session, reports it and drops the entry; nothing else is touched", () => {
    const ended = act(end, { answers: { records } });
    expect(ended.calls).toEqual([
      ["writeRecord", "prd-x", { idleEnd: mark }],
      ["end", { name: "prd-x", pid: 7, headless: false, signal: "SIGTERM" }],
      ["report", { topic: "x", text: expect.any(String), session: LANE_IDLE_SESSION }],
    ]);
    expect(/** @type {any} */ (ended.calls[2][1]).text).toContain(
      "once a9 is answered, or its wait w1 ends, or it gets work",
    );
    expect(ended.state).toEqual({});
  });

  it("takes the mark off again when the end fails, and notes why", () => {
    const failed = act(end, { answers: { records, ended: "headless stop failed (exit 1)" } });
    expect(failed.calls.map(([name]) => name)).toEqual(["writeRecord", "end", "writeRecord"]);
    expect(failed.calls[2]).toEqual(["writeRecord", "prd-x", { idleEnd: undefined }]);
    expect(failed.state.x.failed).toBe("headless stop failed (exit 1)");
  });

  it("ends nothing when the last look finds work, a plan not saved, or another session under the name", () => {
    const works = act(end, { answers: { records }, prev: { x: ENTRY }, look: { works: "at work again" } });
    expect([works.calls, works.state]).toEqual([[], { x: ENTRY }]);
    const unsaved = act(end, { answers: { records }, look: { unsaved: "unsaved: plan" } });
    expect([unsaved.calls, unsaved.state.x.failed]).toEqual([[], expect.stringContaining("unsaved: plan")]);
    const other = { "prd-x": /** @type {any} */ ({ pid: 8, kind: "prd" }) };
    expect(act(end, { answers: { records: other } }).calls).toEqual([]);
  });

  it("reports a failed end and tells the session; a report not filed is tried again", () => {
    const next = { x: { ...ENTRY, failed: "TERM failed (EPERM)", refusedAt: 9 } };
    const said = act({ type: "refused", line: "TERM failed (EPERM)" }, { next });
    expect(said.calls.map(([name]) => name)).toEqual(["report", "mail"]);
    expect(said.calls[0][1]).toMatchObject({ text: expect.stringContaining("TERM failed (EPERM)") });
    expect(said.state).toEqual(next);
    const unfiled = act({ type: "refused", line: "x" }, { next, answers: { report: "the hub is down" } });
    expect(unfiled.calls.map(([name]) => name)).toEqual(["report"]);
    expect(unfiled.state.x).not.toHaveProperty("refusedAt");
  });

  it("writes nothing when the entries didn't change, and says it didn't act with no action", () => {
    const fake = fakeDoor({}, { laneIdle: { x: ENTRY } });
    const same = {
      prev: { x: ENTRY },
      next: { x: { ...ENTRY } },
      now: 900,
      itemsOf: () => [],
      look: () => null,
    };
    expect(actOnLaneIdle([], same, fake.door, () => {})).toBe(false);
    expect(fake.state.laneIdle).toEqual({ x: ENTRY });
  });
});

describe("the step", () => {
  it("does nothing while the work switch is off: a topic ended then couldn't come back", () => {
    const run = (/** @type {boolean} */ on) => {
      const facts = {
        env: {},
        mode: {},
        g: { facts: { work: { on, why: "" } } },
        get p() {
          throw new Error("the lanes are read");
        },
      };
      const handed = { drain: { state: "normal", why: "" }, gates: {} };
      return laneIdleStep.step(/** @type {any} */ (facts), /** @type {any} */ (handed), () => {});
    };
    expect(run(false)).toBe(false);
    expect(() => run(true)).toThrow("the lanes are read");
  });

  it("ends nothing with RISA_LANE_IDLE=off, and reads no lane", () => {
    const facts = {
      env: { RISA_LANE_IDLE: "off" },
      mode: {},
      g: { facts: { work: { on: true, why: "" } } },
      get p() {
        throw new Error("the lanes are read");
      },
    };
    const handed = { drain: { state: "normal", why: "" }, gates: {} };
    expect(laneIdleStep.step(/** @type {any} */ (facts), /** @type {any} */ (handed), () => {})).toBe(false);
  });
});

describe("the step of the marks (RISA-5225)", () => {
  it("takes the mark off a session live past its own end, whatever stops the idle ends", () => {
    const sessions = testTempDir("lane-idle-marks-");
    const now = Date.parse("2027-01-15T03:00:00Z");
    const record = { pid: 4242, idleEnd: { at: "2027-01-15T02:00:00Z", items: [], self: true } };
    writeFileSync(join(sessions, "prd-x.json"), JSON.stringify(record));
    const facts = {
      env: { RISA_LANE_IDLE: "off" },
      mode: {},
      p: { sessions },
      handed: {},
      tell: () => {},
      g: { facts: { now }, records: [{ name: "prd-x", live: true, record }] },
    };
    const modes = [{ limited: true }, { paused: true }, { hubDown: true }];
    for (const mode of modes) expect(idleMarksStep.runs(/** @type {any} */ (mode))).toBe(true);
    const mark = () => idleMarksStep.step(/** @type {any} */ (facts), {}, () => {});
    // It ended again since the tick read it: that end stands.
    const again = { ...record, idleEnd: { ...record.idleEnd, at: "2027-01-15T02:59:00Z" } };
    writeFileSync(join(sessions, "prd-x.json"), JSON.stringify(again));
    mark();
    expect(JSON.parse(readFileSync(join(sessions, "prd-x.json"), "utf8"))).toEqual(again);
    writeFileSync(join(sessions, "prd-x.json"), JSON.stringify(record));
    // Another is writing the record: it waits, and leaves it when that takes too long.
    mkdirSync(join(sessions, "prd-x.json.lock"));
    expect(mark).toThrow("locked");
    expect(JSON.parse(readFileSync(join(sessions, "prd-x.json"), "utf8"))).toEqual(record);
    rmdirSync(join(sessions, "prd-x.json.lock"));
    mark();
    const after = JSON.parse(readFileSync(join(sessions, "prd-x.json"), "utf8"));
    expect(after).toMatchObject({ pid: 4242 });
    expect(after).not.toHaveProperty("idleEnd");
  });
});

describe("the last look", () => {
  const at = 1_000_000;
  /** @param {object} lane @param {() => string | null} [plan] @param {() => string[]} [words] @param {any} [up] */
  const look = (lane, plan = () => null, words = () => [], up = { state: "live" }) => {
    const facts = /** @type {any} */ ({ g: { processes: { stale: () => {} }, facts: { now: at } } });
    const lanes = () => [/** @type {any} */ ({ topic: "x", busy: null, idleMs: 400, ...lane })];
    return lookAgain({ topic: "x", since: at - 400 }, facts, () => {}, { up: () => up, lanes, plan, words });
  };

  it("passes a session with no event since the decision, nothing running and its plan saved", () => {
    expect(look({})).toBeNull();
  });

  it("stops at a later event, a call, work under it, unsaved edits, and a plan status it can't read", () => {
    expect(look({ idleMs: 399 })).toEqual({ works: "at work again" });
    expect(look({ idleMs: null })).toEqual({ works: "a turn or a call under way" });
    expect(look({ busy: "a job of its topic" })).toEqual({ works: "a job of its topic" });
    expect(look({}, () => "unsaved: plan")).toEqual({ unsaved: "unsaved: plan" });
    const unread = look({}, () => {
      throw new Error("the store is out");
    });
    expect(unread).toEqual({ works: expect.stringContaining("the store is out") });
  });

  it("a standing topic's claims are read on the store fetched again: nothing left, or out of reach, and it isn't ended (RISA-5272)", () => {
    const facts = /** @type {any} */ ({
      g: { processes: { stale: () => {} }, facts: { now: at, rows: [{ topic: "x", flags: ["standing"] }] } },
    });
    const last = (/** @type {boolean} */ reached) => {
      let fetched = false;
      const lanes = () => [
        /** @type {any} */ ({ topic: "x", busy: null, idleMs: 400, standingIdle: fetched }),
      ];
      const more = {
        up: () => /** @type {any} */ ({ state: "live" }),
        plan: () => null,
        words: () => [],
        lanes,
      };
      const action = { topic: "x", session: "prd-x", since: at - 400 };
      return lookAgain(action, facts, () => {}, { ...more, fetched: () => (fetched = reached) });
    };
    expect(last(true)).toEqual({ works: expect.stringContaining("closed instead") });
    expect(last(false)).toEqual({ works: expect.stringContaining("couldn't be fetched") });
  });

  it("stops at a session gone since the decision, and at one that can't be judged (RISA-5272)", () => {
    expect(look({}, undefined, undefined, { state: "dead" })).toEqual({ works: "its session is gone" });
    expect(look({}, undefined, undefined, { state: "unknown", cause: "ps failed" })).toEqual({
      works: "whether it is live can't be told (ps failed)",
    });
  });

  it("stops at a message it hasn't had its turn on, and at a mailbox it can't read", () => {
    expect(look({}, undefined, () => ["m4"])).toEqual({ works: "it was sent m4" });
    const unread = look({}, undefined, () => {
      throw new Error("the hub is out");
    });
    expect(unread).toEqual({ works: expect.stringContaining("the hub is out") });
  });
});

describe("the marks kept", () => {
  const now = Date.parse("2027-01-15T03:00:00Z");
  const idleEnd = (/** @type {number} */ min, more = {}) => ({
    at: new Date(now - min * 60_000).toISOString(),
    items: [],
    ...more,
  });
  /** @param {object} g */
  const keep = (g) => {
    const fake = fakeDoor();
    const facts = /** @type {any} */ ({ g });
    clearMarks(facts, fake.door, () => {});
    tellOverdue(facts, fake.door, () => {});
    return fake.calls;
  };

  it("takes one off a session still live past the grace, and leaves one just written", () => {
    const records = (/** @type {number} */ min) => [
      { name: "prd-x", live: true, record: { idleEnd: idleEnd(min) } },
    ];
    expect(keep({ facts: { now }, records: records(6) })).toEqual([["clearIdleEnd", "prd-x", idleEnd(6).at]]);
    expect(keep({ facts: { now }, records: records(4) })).toEqual([]);
  });

  it("tells once of a wait past its hold that a topic down waits on, never of one still inside it", () => {
    const sessions = [{ name: "prd-x", live: false, idleEnd: idleEnd(99, { waits: ["w1"] }) }];
    const wait = { id: "w1", topic: "x", line: "its wait w1" };
    expect(keep({ records: [], facts: { now, sessions, laneWaits: [{ ...wait, over: true }] } })).toEqual([
      ["tellOnce", "idle-wait:w1", expect.stringContaining("stays down")],
    ]);
    expect(keep({ records: [], facts: { now, sessions, laneWaits: [wait] } })).toEqual([]);
  });
});
