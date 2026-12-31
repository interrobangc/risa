// The place a start holds on its machine till its session is recorded (lane-places.ts, RISA-6164). All made up.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { runningLanes } from "../sessions/door.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { fakeDoor } from "./step-door-fixture.ts";
import { behindBeside, givePlace, lanesTaken, markBehind, takePlace } from "./lane-places.ts";
import { startStep } from "./step-start.ts";

/** The start's door a case hands the step; none: the real one. */
const doors = vi.hoisted(() => ({ next: /** @type {any} */ (null) }));
vi.mock(import("./start-door.ts"), async (real) => {
  const module = await real();
  return { ...module, startDoor: (...args) => doors.next ?? module.startDoor(...args) };
});

/** Two projects on one machine, the first with a start's place taken, and what the second counts as taken. */
function machine() {
  const root = testTempDir("lane-places-");
  const file = join(root, "machine.json");
  writeFileSync(file, "{}");
  const [bakery, cellar] = ["bakery", "cellar"].map((name) => join(root, name, ".loops", ".sessions"));
  for (const dir of [bakery, cellar]) mkdirSync(dir, { recursive: true });
  const env = { ...process.env, RISA_MACHINE_CONFIG: file };
  const repos = /** @type {any} */ ({
    repos: [{ path: join(root, "bakery") }, { path: join(root, "cellar") }],
  });
  takePlace(env, bakery, "prd-rye");
  const taken = (/** @type {any} */ count = undefined, sessions = cellar) =>
    lanesTaken(env, repos, { sessions, name: "prd-oak" }, count);
  return { env, bakery, taken };
}

it("is seen by another project till it is given back, and never by its own", () => {
  const { env, bakery, taken } = machine();
  expect([taken(), taken(undefined, bakery)]).toEqual([1, 0]);
  givePlace(env, bakery);
  expect(taken()).toBe(0);
});

it("tells the other projects, never its own, of an account whose lanes are counted one too few, while it says so (RISA-6261)", () => {
  const { env, bakery } = machine();
  const cellar = join(bakery, "..", "..", "..", "cellar", ".loops", ".sessions");
  const seen = () => [behindBeside(env, cellar), behindBeside(env, bakery)];
  markBehind(env, bakery, ["harbor"]);
  expect(seen()).toEqual([["harbor"], []]);
  // A start's place is no such mark, nor the other way round.
  expect(lanesTaken(env, /** @type {any} */ ({ repos: [] }), { sessions: cellar, name: "prd-oak" })).toBe(1);
  // A tick may take half an hour over one worktree's setup, and ten minutes over a removal.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 41 * 60_000 });
  expect(seen()).toEqual([["harbor"], []]);
  vi.useRealTimers();
  // Its dispatcher stopped: nothing would ever take it away.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 71 * 60_000 });
  expect(seen()).toEqual([[], []]);
  vi.useRealTimers();
  markBehind(env, bakery, []);
  expect(seen()).toEqual([[], []]);
});

it("isn't missed by a count during which its session is recorded and the place given back", () => {
  const { env, bakery, taken } = machine();
  const launched = { kind: "prd", topic: "rye", managed: true, launchingAt: new Date().toISOString() };
  /** The other project's start gets on just before or just after the records are read. */
  const recordsRead =
    (/** @type {boolean} */ before) =>
    (/** @type {any[]} */ ...args) => {
      const goesOn = () => {
        writeFileSync(join(bakery, "prd-rye.json"), JSON.stringify(launched));
        givePlace(env, bakery);
      };
      if (before) goesOn();
      const n = runningLanes(.../** @type {[any]} */ (args));
      if (!before) goesOn();
      return n;
    };
  expect(taken(recordsRead(false))).toBeGreaterThanOrEqual(1);
  expect(taken(recordsRead(true))).toBeGreaterThanOrEqual(1);
});

it.each([
  ["comes up", true],
  ["fails", false],
])("is given back by the start step itself once its launch %s (RISA-6206)", (_, ok) => {
  const { env, bakery, taken } = machine();
  const fake = fakeDoor();
  /** @type {number[]} */
  const during = [];
  const undone = vi.fn(() => "rye removed");
  doors.next = {
    ...fake.door,
    folder: () => ({ state: "none" }),
    make: () => (during.push(taken()), { ok: true, said: "made" }),
    launch: () => (
      during.push(taken()),
      { ok, said: ok ? "up" : "failed", why: "no such model", cli: "claude" }
    ),
    adopt: () => "none",
    undo: undone,
    unplace: () => "",
  };
  try {
    const facts = /** @type {any} */ ({
      p: { sessions: bakery, loops: join(bakery, "..") },
      g: { facts: { now: Date.now(), rows: [{ topic: "rye", state: "planned", flags: [] }], reopens: {} } },
      ...{ env, mode: {} },
    });
    const choice = { action: "start", topic: "rye", reasons: [] };
    const account = { of: () => null, planMoves: () => false, nameOf: () => null };
    startStep.step(facts, /** @type {any} */ ({ choice, account, placed: null }), () => {});
  } finally {
    doors.next = null;
  }
  // Another project's start is barred while this one is on its way, and free to go right after.
  expect(during).toEqual([1, 1]);
  expect(undone).toHaveBeenCalledTimes(ok ? 0 : 1);
  expect(taken()).toBe(0);
});

it("is given back by the start step itself, one that throws too", () => {
  const { env, bakery, taken } = machine();
  const facts = /** @type {any} */ ({
    p: { sessions: bakery, loops: join(bakery, "..") },
    env,
    g: {},
    mode: {},
  });
  const choice = { action: "start", topic: "rye", reasons: [] };
  expect(() => startStep.step(facts, /** @type {any} */ ({ choice }), () => {})).toThrow();
  expect(taken()).toBe(0);
});
