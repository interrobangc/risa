// The standing sessions' seats in a tick (step-seats.ts, RISA-6352), on a real hub where a seat is taken, given way or
// lost, and a fake door for what ends and reports. The machines (galley, pantry) and the project (bakery) are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connect } from "../store/hub-db.ts";
import { seatOps } from "../fleet/seat-hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { replace, sit } from "../test-support/test-seats.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnSeats, cantWork, seatsStep } from "./step-seats.ts";

const root = tempDir("step-seats-");
/** @type {any} */ let db = null;
let url = "";
let drop = async () => {};
beforeAll(async () => {
  ({ url, drop } = await freshHub(join(root, "hub")));
  db = await connect(url);
});
afterAll(async () => {
  await db?.end();
  await drop();
  removeTemp(root);
});
beforeEach(async () => {
  for (const table of ["seats", "seat_launches", "leads"]) await db.query(`delete from ${table}`);
});

const ROLES = ["coordinator", "tender", "backlog"];
const list = async () =>
  (await /** @type {any} */ (seatOps(async () => {}))["seats.list"](db, { project: "bakery" })).seats;
const WORKS = { on: true, why: "" };
const ABLE = { drain: { state: "normal", why: "" }, logins: null, spent: () => false };

/** A live session of KIND as the tick reads it: its launch and what else its record says. */
const live = (/** @type {string} */ kind, /** @type {string | undefined} */ launchId, record = {}) => ({
  session: { name: kind, live: true },
  record: { name: kind, record: { kind, pid: 41, headless: true, launchId, ...record } },
});

/** One tick's act on galley, its sessions LIVE, as the seats now read. What the door and the seats were asked. */
const act = async (/** @type {any[]} */ sessions, /** @type {any} */ more = {}) => {
  const { told = {}, able = {}, work = WORKS, rows = await list() } = more;
  const fake = fakeDoor({}, told);
  /** @type {any[]} */ const asked = [];
  const noted = (/** @type {string} */ what, /** @type {any} */ answer) => (/** @type {any} */ a) => {
    asked.push([what, a]);
    return answer;
  };
  const known = await db.query("select * from seat_launches");
  const now = await list();
  const home = {
    takeSeat: noted("take", { taken: true, number: 1, since: "", changed: true }),
    yieldSeat: noted("yield", { changed: true }),
    seatMine: (/** @type {string} */ launch) => {
      const row = known.find((/** @type {any} */ l) => l.launch === launch);
      if (!row) return { mine: null };
      const seat = now.find((/** @type {any} */ s) => s.role === row.role);
      return { mine: { ...row, seat, current: row.number === seat.number } };
    },
  };
  const facts = /** @type {any} */ ({
    env: {},
    g: { records: sessions.map((s) => s.record), facts: { work, sessions: sessions.map((s) => s.session) } },
  });
  const given = {
    ...{ home, hub: null, lead: { target: { project: "bakery" }, me: "galley" } },
    seats: { rows: rows && Object.fromEntries(rows.map((/** @type {any} */ r) => [r.role, r])) },
    ...{ ...ABLE, ...able },
  };
  /** @type {string[]} */ const lines = [];
  actOnSeats(facts, /** @type {any} */ (given), told, fake.door, (l) => lines.push(l));
  return { asked, calls: fake.calls, state: fake.state, lines };
};

describe("a standing session and its seat", () => {
  it("takes an empty one for the launch in its record, and asks nothing while it sits there", async () => {
    const { asked, calls } = await act([live("coordinator", "c1")]);
    expect(asked).toEqual([
      ["take", expect.objectContaining({ role: "coordinator", launch: "c1", onlyEmpty: true })],
    ]);
    expect(calls).toEqual([]);
    await sit(url, { role: "coordinator", machine: "galley", launch: "c1" });
    expect((await act([live("coordinator", "c1")])).asked).toEqual([]);
  });

  it("with no launch of its own is told of once, and left running while nobody else sits there", async () => {
    const one = live("backlog", undefined, { headless: undefined });
    const { calls, state } = await act([one]);
    expect(calls.map(([name]) => name)).toEqual(["report"]);
    expect((await act([one], { told: state })).calls).toEqual([]);
  });

  it("is closed once another machine took its seat, by force the next time, and reported once", async () => {
    await sit(url, { role: "tender", machine: "galley", launch: "t1" });
    await replace(url, { role: "tender", machine: "pantry", launch: "t2" });
    const first = await act([live("tender", "t1")]);
    expect(first.calls.map(([name]) => name)).toEqual(["end", "report"]);
    expect(first.calls[0]?.[1]).toMatchObject({ name: "tender", pid: 41, signal: "SIGTERM" });
    expect(first.calls[1]?.[1]).toMatchObject({ text: expect.stringMatching(/tender.*pantry/s) });
    const second = await act([live("tender", "t1")], { told: first.state });
    expect(second.calls).toEqual([["end", expect.objectContaining({ signal: "SIGKILL" })]]);
  });

  it("is closed where the hub never gave it a number and another machine sits there, left alone where this one does", async () => {
    await sit(url, { role: "tender", machine: "pantry", launch: "t2" });
    await sit(url, { role: "coordinator", machine: "galley", launch: "c2" });
    const { calls } = await act([
      live("tender", "odd"),
      live("coordinator", "odd"),
      live("backlog", undefined),
    ]);
    expect(calls.filter(([name]) => name === "end").map(([, s]) => /** @type {any} */ (s).name)).toEqual([
      "tender",
    ]);
  });

  it("is left alone while it starts or rotates, or the seats weren't read", async () => {
    await sit(url, { role: "tender", machine: "galley", launch: "t1" });
    await replace(url, { role: "tender", machine: "pantry", launch: "t2" });
    for (const more of [{ starting: true }, { rotating: true }, { unknown: true }]) {
      const one = live("tender", "t1");
      const { calls, asked } = await act([{ ...one, session: { ...one.session, ...more } }]);
      expect([calls, asked], JSON.stringify(more)).toEqual([[], []]);
    }
    expect(await act([live("tender", "t1")], { rows: null })).toMatchObject({ calls: [], asked: [] });
  });
});

describe("a seat whose session can't work here", () => {
  it("gives way for each reason: the backlog chat for the work switch alone", () => {
    const limited = { ...ABLE, drain: /** @type {any} */ ({ state: "limited", why: "97%" }) };
    const out = { name: "harbor", own: true, line: "log in here" };
    const logins = /** @type {any} */ ({
      all: [out],
      loggedOut: new Set(["harbor"]),
      of: () => ({ name: "harbor", follows: false, record: null }),
    });
    const why = (/** @type {any} */ work, /** @type {any} */ able) =>
      ROLES.map((kind) => Boolean(cantWork(/** @type {any} */ (kind), work, able)));
    expect(why(WORKS, ABLE)).toEqual([false, false, false]);
    expect(why({ on: false, why: "off" }, ABLE)).toEqual([true, true, true]);
    expect(why(WORKS, limited)).toEqual([true, true, false]);
    expect(why(WORKS, { ...ABLE, logins })).toEqual([true, true, false]);
    expect(why(WORKS, { ...ABLE, spent: (/** @type {string} */ k) => k === "tender" })).toEqual([
      false,
      true,
      false,
    ]);
  });

  it("is written once as it starts and once as it ends, and never of another machine's seat", async () => {
    await sit(url, { role: "coordinator", machine: "galley", launch: "c1" });
    await sit(url, { role: "tender", machine: "pantry", launch: "t1" });
    const able = { drain: { state: "limited", why: "97%" } };
    const one = [live("coordinator", "c1")];
    const { asked } = await act(one, { able });
    expect(asked).toEqual([["yield", expect.objectContaining({ role: "coordinator", launch: "c1" })]]);
    const why = asked[0][1].why;
    expect(why).toEqual(expect.any(String));
    await db.query("update seats set yield_why = $1, yield_since = now() where role = 'coordinator'", [why]);
    expect((await act(one, { able })).asked).toEqual([]);
    expect((await act(one)).asked).toEqual([["yield", expect.objectContaining({ why: null })]]);
  });
});

describe("whose a standing session is to open", () => {
  /** What galley reads, leading the project or not, of the seats ROWS. */
  const read = (/** @type {any[]} */ rows, holds = true, /** @type {any} */ more = {}) => {
    const facts = /** @type {any} */ ({ env: {}, mode: { hubDown: false }, ...more });
    const home = { seatsNow: () => (rows ? { seats: rows } : { unknown: "the hub is slow" }) };
    const lead = {
      target: { project: "bakery" },
      me: "galley",
      holds,
      notLead: holds ? null : "pantry leads",
    };
    return seatsStep.step(facts, /** @type {any} */ ({ home, hub: () => {}, lead }), () => {});
  };
  const row = (/** @type {string} */ role, /** @type {string} */ machine, more = {}) => ({
    ...{ role, machine, launch: "l", number: 1, lapsed: false, yielded: false, yieldWhy: null },
    ...more,
  });

  it("goes by its own seat, whoever leads", () => {
    const rows = [
      row("coordinator", "pantry"),
      row("tender", "galley"),
      row("backlog", "pantry", { lapsed: true }),
    ];
    for (const holds of [true, false]) {
      const { used, of } = read(rows, holds);
      expect(used).toBe(true);
      expect(of.coordinator).toMatchObject({
        why: expect.stringContaining("pantry"),
        away: true,
        minds: false,
      });
      expect(of.tender).toMatchObject({ why: null, away: false, minds: true });
      // One whose machine is gone may open anywhere, and is the lead's to report.
      expect(of.backlog).toMatchObject({ why: null, away: false, minds: holds });
    }
  });

  it("is nobody's to open while the seats can't be read, and the lead's where a project has none", () => {
    for (const { of } of [read(/** @type {any} */ (null)), read([], true, { mode: { hubDown: true } })])
      expect(of.backlog).toMatchObject({ why: expect.any(String), away: false, vacant: false });
    const facts = /** @type {any} */ ({ env: {}, mode: { hubDown: false } });
    const lead = { target: null, notLead: null, away: false, vacant: false };
    const none = seatsStep.step(facts, /** @type {any} */ ({ home: null, hub: null, lead }), () => {});
    expect(none).toMatchObject({ used: false, of: { backlog: { why: null, minds: true } } });
  });
});
