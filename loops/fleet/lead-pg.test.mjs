// The lead lease on a real hub (lead.ts over lead-hub.ts): two machines' ticks in turn, the lapse
// judged by the hub's clock, a machine with work off, and the take by hand. freshHub gives a test
// Postgres database (else a `pglite:` folder), reached through hubCall's child as a dispatcher
// reaches it. The machines (galley, pantry) and the project (bakery) are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leadOf, leadTick, take } from "./lead.ts";
import { connect } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const root = tempDir("lead-pg-");
afterAll(() => removeTemp(root));

let url = "";
let drop = async () => {};
afterAll(() => drop());
beforeAll(async () => {
  ({ url, drop } = await freshHub(join(root, "hub")));
});

/** One statement on the hub (PGlite serves one process at a time: closed after). */
async function sql(/** @type {string} */ text, /** @type {unknown[]} */ params = []) {
  const db = await connect(url);
  try {
    return await db.query(text, params);
  } finally {
    await db.end();
  }
}
beforeEach(() => sql("delete from leads"));

const store = {
  read: (/** @type {string} */ file) => (file === MARKER_FILE ? markerText(["claims"]) : null),
  writeFiles: () => null,
};
const hub = (/** @type {string} */ op, /** @type {any} */ args) =>
  hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: url } });
const opts = () => ({ store, hub, log: () => {}, dir: join(root, "state") });
const tick = (/** @type {string} */ machine, work = true) =>
  leadTick({ project: "bakery", machine, work, .../** @type {any} */ (opts()) });
const age = (/** @type {number} */ minutes) =>
  sql("update leads set renewed_at = now() - make_interval(mins => $1)", [minutes]);

describe("the lead lease on a hub", () => {
  it("is the first machine's, read by the second, and the second's once it has lapsed", async () => {
    expect(tick("galley")).toMatchObject({ holds: true, took: true });
    expect(tick("pantry")).toEqual({ holds: false, machine: "galley" });
    expect(tick("galley")).toMatchObject({ holds: true, took: false });
    await age(11);
    expect(tick("pantry")).toMatchObject({ holds: true, took: true });
    expect(tick("galley")).toEqual({ holds: false, machine: "pantry" });
  });

  it("judges the lapse by the hub's clock, whatever the caller's says", async () => {
    tick("galley");
    vi.useFakeTimers({ now: Date.now() + 60 * 60_000, toFake: ["Date"] });
    try {
      expect(tick("pantry")).toEqual({ holds: false, machine: "galley" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("is never taken by a machine with work off, and given by one whose work goes off", async () => {
    expect(tick("galley", false)).toEqual({ holds: false, machine: null });
    expect(await sql("select machine from leads")).toEqual([]);
    tick("galley");
    expect(tick("galley", false)).toEqual({ holds: false, machine: null });
    // No wait for the lapse: the row is gone.
    expect(tick("pantry")).toMatchObject({ holds: true, took: true });
  });

  it("is offered only once held half an hour by the hub's clock, then free for the next machine (RISA-5481)", async () => {
    const offer = () =>
      leadTick({
        project: "bakery",
        machine: "galley",
        work: true,
        edit: "offer",
        .../** @type {any} */ (opts()),
      });
    tick("galley");
    expect(offer()).toMatchObject({ holds: true });
    await sql("update leads set since = now() - make_interval(mins => 31)");
    expect(offer()).toEqual({ holds: false, machine: null });
    expect(tick("pantry")).toMatchObject({ holds: true, took: true });
    expect(offer()).toEqual({ holds: false, machine: "pantry" });
  });

  it("moves by hand at once, and the machine it left reads the new lead on its next tick", () => {
    tick("galley");
    const o = /** @type {any} */ (opts());
    expect(take("bakery", { machine: "pantry", ...o })).toMatchObject({
      moved: true,
      lead: { machine: "pantry" },
    });
    expect(tick("galley")).toEqual({ holds: false, machine: "pantry" });
    expect(leadOf("bakery", o)).toBe("pantry");
    expect(take("bakery", { machine: "pantry", ...o }).moved).toBe(false);
  });
});
