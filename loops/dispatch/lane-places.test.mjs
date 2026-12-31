// The place a start holds on its machine till its session is recorded (lane-places.ts, RISA-6164). All made up.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runningLanes } from "../sessions/door.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { givePlace, lanesTaken, takePlace } from "./lane-places.ts";
import { startStep } from "./step-start.ts";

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

it("is given back by the start step itself, one that fails too", () => {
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
