// The dispatcher's own seat (step-lead.ts, RISA-6352) over ticks on a real hub, which the step asks through a held
// worker as a tick does: lost to another machine and taken back with no restart. The machines (galley, pantry) and
// the project (bakery) are fictional.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { INBOX_LEAD } from "../fleet/lead.ts";
import { seatTick } from "../fleet/seats.ts";
import { connect } from "../store/hub-db.ts";
import { heldHub } from "../store/hub-worker.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { replace } from "../test-support/test-seats.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { readState } from "./state.ts";
import { leadStep } from "./step-lead.ts";

const root = tempDir("step-lead-");
/** @type {any} */ let db = null;
/** @type {any} */ let hub = null;
let url = "";
let drop = async () => {};
beforeAll(async () => {
  ({ url, drop } = await freshHub(join(root, "hub")));
  db = await connect(url);
  hub = heldHub();
});
afterAll(async () => {
  hub?.drop();
  await db?.end();
  await drop();
  removeTemp(root);
});
beforeEach(async () => {
  for (const table of ["seats", "seat_launches", "leads"]) await db.query(`delete from ${table}`);
});

/** Galley's dispatcher: its ticks on one state file, its home the real seats over the held hub. */
function dispatcher({ beats = /** @type {string | null} */ (null) } = {}) {
  const dir = testTempDir("step-lead-tick-");
  const state = join(dir, "state.json");
  const machine = join(dir, "machine.json");
  const env = {
    HOME: dir,
    RISA_HUB_URL: url,
    RISA_MACHINE_NAME: "galley",
    RISA_MACHINE_CONFIG: machine,
    RISA_CONFIG: FIXTURE_CONFIG,
  };
  const home = {
    INBOX_LEAD,
    targetOf: () => ({ project: "bakery", store: {} }),
    inboxKeeper: () => null,
    seatTick: (/** @type {any} */ a) => seatTick({ ...a, beats: () => beats }),
  };
  const call = (/** @type {string} */ op, /** @type {any} */ args) => hub.call(op, args, { env });
  const tick = (on = true) => {
    writeFileSync(machine, JSON.stringify({ repos: [{ path: dir, work: on }] }));
    const facts = /** @type {any} */ ({
      p: { main: dir, state, asks: join(dir, "asks") },
      env,
      g: { state: {}, facts: { now: Date.now() } },
      mode: { dryRun: false, hubDown: false },
    });
    return leadStep.step(facts, /** @type {any} */ ({ home, hub: call }), () => {});
  };
  return { tick, launch: () => readState(state).launch?.id };
}
const seat = async () =>
  (await db.query("select machine, launch, number::int as number from seats where role = 'dispatcher'"))[0];

it("takes the seat by its launch, the same from tick to tick", async () => {
  const { tick, launch } = dispatcher();
  const first = tick();
  expect(first).toMatchObject({ holds: true, notLead: null, launch: launch() });
  expect(await seat()).toMatchObject({ machine: "galley", launch: launch(), number: 1 });
  expect(tick().launch).toBe(first.launch);
});

it("loses it to another machine, and takes it back with no restart once that one is gone", async () => {
  const { tick } = dispatcher();
  const { launch } = tick();
  await replace(url, { role: "dispatcher", machine: "pantry", launch: "p1" });
  const { number } = await seat();
  const lost = tick();
  expect(lost).toMatchObject({ holds: false, launch: null, away: true });
  expect(lost.notLead).toContain("pantry");
  await db.query(
    "update seats set beat_at = now() - interval '11 minutes', doubted_at = now() - interval '3 minutes'",
  );
  const back = tick();
  expect(back.holds).toBe(true);
  expect(back.launch).not.toBe(launch);
  const now = await seat();
  expect(now).toMatchObject({ machine: "galley", launch: back.launch });
  expect(now.number).toBeGreaterThan(number);
});

it("takes it back after it was freed, and after its work was off for a while", async () => {
  const { tick } = dispatcher();
  tick();
  const env = { RISA_HUB_URL: url };
  hub.call("seats.retire", { project: "bakery", role: "dispatcher" }, { env });
  expect(tick().holds).toBe(true);
  expect(tick(false)).toMatchObject({ holds: false, launch: null });
  expect((await seat()).machine).toBeNull();
  expect(tick()).toMatchObject({ holds: true, notLead: null });
});

it("takes none where nothing would keep it, and says why", async () => {
  const { tick } = dispatcher({ beats: "the state tender isn't running" });
  const now = tick();
  expect(now.holds).toBe(false);
  expect(now.notLead).toContain("the state tender isn't running");
  expect(await seat()).toBeUndefined();
});
