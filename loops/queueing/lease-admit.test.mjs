// Which slots are open to a take, by plain leases, loads and numbers.
import { describe, expect, it } from "vitest";
import { freeCores, loadOf, openTo, quietAhead, readMachine, standInsOpen } from "./lease-admit.ts";

/** @typedef {import("./leases.ts").Lease} Lease */
const NOW = 1_800_000_000_000;
let pids = 100;
/** @param {Partial<Lease>} over @returns {Lease} */
const lease = (over) => ({
  ...{ role: "holder", kind: "mill", slot: null, path: `/l/${++pids}`, old: false, recorded: true },
  ...{
    worktree: "w",
    project: null,
    label: "l",
    pid: pids,
    started: NOW / 1000 - 10,
    expect: null,
    group: null,
    from: null,
  },
  ...{ order: null, priority: false, taking: false, loadRun: false, near: null, alive: true, ...over },
});
/** @param {number} slot @param {Partial<Lease>} [over] */
const held = (slot, over) => lease({ slot, ...over });
/** One queued SECS ago. @param {number} secs @param {Partial<Lease>} [over] */
const waiter = (secs, over) => lease({ role: "waiter", order: [NOW / 1000 - secs, 0], ...over });
const SLOTS = { shared: 2, extra: 2, short: 1 };
const BUSY = { load: 5000, cores: 16, light: 3200 };
const LIGHT = { ...BUSY, load: 3000 };
const IDLE = { ...BUSY, load: 800 };
/** @param {Partial<Lease>} me @param {Record<string, unknown>} [over] */
const taker = (me = {}, over = {}) => ({
  ...{
    me: waiter(1, me),
    small: false,
    smallUnder: 180,
    quiet: null,
    within: null,
    passSecs: 600,
    expectSecs: 600,
  },
  ...over,
});
/** @param {Lease[]} leases @param {ReturnType<typeof taker>} t @param {typeof BUSY} machine */
const open = (leases, t = taker(), machine = BUSY) => openTo(leases, SLOTS, t, machine, NOW);

describe("the shared and load-free slots", () => {
  it("go to whoever is first in the queue", () => {
    const first = waiter(60);
    expect(open([first]).first).toBe(first);
    expect(open([waiter(60, { alive: false }), waiter(60, { taking: true })]).first).toBeNull();
    expect(open([waiter(60)], taker({ priority: true })).first).toBeNull();
  });

  it("open the load-free ones with half the cores free, or for a load run stood in for", () => {
    const full = [held(1), held(2)];
    expect(open(full, taker(), IDLE).extra).toBe("cores");
    expect(open(full, taker(), LIGHT).extra).toBeNull();
    const loads = [held(1, { loadRun: true }), held(2)];
    expect(open(loads, taker(), LIGHT).extra).toBe("stand-in");
    expect(open(loads, taker(), BUSY).extra).toBeNull();
    expect(open(loads, taker({ loadRun: true }), LIGHT).extra).toBeNull();
    // One for each load run: the one stood in for already opens no second.
    expect(standInsOpen([...loads, held(3)], SLOTS, taker().me, LIGHT)).toBe(0);
    expect(standInsOpen([held(1, { loadRun: true, alive: false })], SLOTS, taker().me, LIGHT)).toBe(0);
  });

  it("keep one shared slot from load runs, and let the others past one that waits for it (RISA-2611)", () => {
    const loads = [held(1, { loadRun: true })];
    expect(open(loads, taker({ loadRun: true })).over).toBe(true);
    expect(open([held(1)], taker({ loadRun: true })).over).toBe(false);
    expect(open([...loads, waiter(60, { loadRun: true })]).first).toBeNull();
  });

  it("open nothing but shared slots beside a holder in the old folder", () => {
    const o = open([held(1, { old: true })], taker({ expect: 10 }, { small: true }), IDLE);
    expect(o).toMatchObject({ old: 1, extra: null, short: false });
  });
});

describe("the short slots", () => {
  it("are for small takes, by their own queue", () => {
    const [long, short] = [waiter(60, { priority: true }), waiter(60, { expect: 5 })];
    expect(open([long]).short).toBe(false);
    const small = taker({ expect: 20 }, { small: true });
    expect(open([long], small)).toMatchObject({ short: true, first: long, shortFirst: null });
    expect(open([long, short], small).shortFirst).toBe(short);
  });
});

describe("a quiet run's mark", () => {
  const mark = lease({ role: "quiet", near: 800, path: "/nowhere/quiet" });
  it("holds others off while the load is near its bound, but not a landing's or its own command's", () => {
    expect(quietAhead([mark], taker(), 700)).toBe(mark);
    expect(quietAhead([mark], taker(), null)).toBe(mark);
    expect(quietAhead([mark], taker(), 900)).toBeNull();
    expect(quietAhead([mark], taker({ priority: true }), 700)).toBeNull();
    expect(quietAhead([mark], taker({}, { within: mark.pid }), 700)).toBeNull();
    expect(open([mark], taker({ expect: 5 }, { small: true }), { ...IDLE, load: 700 })).toMatchObject({
      first: mark,
      shortFirst: mark,
    });
  });

  it("lets the earlier of two quiet runs go first (RISA-4067)", () => {
    const later = lease({ role: "quiet", near: 800, started: mark.started + 5 });
    expect(quietAhead([mark, later], taker({}, { quiet: later }), 5000)).toBe(mark);
    expect(quietAhead([mark, later], taker({}, { quiet: mark }), 5000)).toBeNull();
  });
});

describe("the machine", () => {
  it("is read with its settings, the load in hundredths", () => {
    expect([loadOf("18.37"), loadOf("4"), loadOf("4,5"), loadOf("x"), loadOf(undefined)]).toEqual([
      1837,
      400,
      450,
      null,
      null,
    ]);
    expect(readMachine({ RISA_LEASE_LOAD: "4.50", RISA_LEASE_CORES: "8" })).toEqual({
      load: 450,
      cores: 8,
      light: 1600,
    });
    expect(readMachine({ RISA_LEASE_LOAD: "1", RISA_LEASE_CORES: "8", RISA_LOAD_BUSY: "5" }).light).toBe(500);
    expect([450, 400, 9900, null].map((load) => freeCores({ load, cores: 8, light: 0 }))).toEqual([
      3, 4, 1, 8,
    ]);
  });
});
