// The seats on a real hub (seats.ts over seat-hub.ts): two machines at one free seat, a hub that was away, the
// `leads` row kept for older releases, and the list of launches. Rows are aged by update, as no clock here counts.
// The machines (galley, pantry) and the project (bakery) are fictional.
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { SEAT_ROLES } from "./seat-rules.ts";
import { seatOps } from "./seat-hub.ts";
import { connect } from "../store/hub-db.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const root = tempDir("seats-pg-");
let url = "";
let drop = async () => {};
/** @type {any} */ let db = null;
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

const ops = /** @type {Record<string, (db: any, a?: any) => Promise<any>>} */ (seatOps(async () => {}));
const take = (/** @type {string} */ machine, /** @type {string} */ launch, role = "dispatcher", on = db) =>
  ops["seats.take"](on, { project: "bakery", role, machine, launch });
const beat = (/** @type {string} */ machine, /** @type {string} */ launch, role = "dispatcher") =>
  ops["seats.beat"](db, { machine, seats: [{ project: "bakery", role, launch }] });
const seats = async () => (await ops["seats.list"](db, { project: "bakery" })).seats;
const lead = async () => (await db.query("select machine, since, renewed_at from leads"))[0] ?? null;
const age = (/** @type {string} */ column, /** @type {number} */ minutes, table = "seats") =>
  db.query(`update ${table} set ${column} = ${column} - make_interval(mins => $1)`, [minutes]);

it("gives a free seat to one of two machines that ask at once", async () => {
  // PGlite's folder is one process's, one connection's: both asks go over it in turn there.
  const other = url.startsWith("pglite:") ? null : await connect(url);
  try {
    const both = await Promise.all([
      take("galley", "g1", "coordinator"),
      take("pantry", "p1", "coordinator", other ?? db),
    ]);
    expect(both.filter((r) => r.refused === null)).toHaveLength(1);
    expect(both.find((r) => r.refused)?.refused.why).toBe("held");
    expect((await seats())[0].number).toBe(1);
  } finally {
    await other?.end();
  }
});

it("moves nothing when the hub was away: each holder beats again within the two minutes", async () => {
  for (const role of SEAT_ROLES) await take("galley", `g-${role}`, role);
  await age("beat_at", 60);
  for (const role of SEAT_ROLES)
    expect((await take("pantry", `p-${role}`, role)).refused.why).toBe("doubted");
  for (const role of SEAT_ROLES) expect((await beat("galley", `g-${role}`, role)).beaten).toBe(1);
  for (const role of SEAT_ROLES) expect((await take("pantry", `p-${role}`, role)).refused.why).toBe("held");
  expect((await seats()).map((/** @type {any} */ s) => [s.machine, s.number])).toEqual(
    SEAT_ROLES.map(() => ["galley", 1]),
  );
});

it("takes a seat left unbeaten, the launch before it no longer current", async () => {
  await take("galley", "g1", "tender");
  await age("beat_at", 9);
  await take("pantry", "p1", "tender");
  await age("doubted_at", 3);
  expect(await take("pantry", "p1", "tender")).toMatchObject({ refused: null, seat: { number: 2 } });
  const mine = async (/** @type {string} */ launch) => (await ops["seats.mine"](db, { launch })).mine;
  expect(await mine("g1")).toMatchObject({ number: 1, current: false, seat: { machine: "pantry" } });
  expect(await mine("p1")).toMatchObject({ number: 2, current: true });
  expect(await mine("nobody")).toBeNull();
  // Back from its sleep, the old launch neither beats nor sits again.
  expect((await beat("galley", "g1", "tender")).beaten).toBe(0);
  expect((await take("galley", "g1", "tender")).refused.why).toBe("replaced");
});

it("keeps the project's leads row in step with the dispatcher's seat", async () => {
  await take("galley", "g1", "coordinator");
  expect(await lead()).toBeNull();
  await take("galley", "d1");
  expect(await lead()).toMatchObject({ machine: "galley" });
  await age("renewed_at", 5, "leads");
  const before = (await lead()).renewed_at;
  await beat("galley", "d1");
  expect(Date.parse((await lead()).renewed_at)).toBeGreaterThan(Date.parse(before));
  await ops["seats.retire"](db, { project: "bakery", role: "dispatcher" });
  expect(await lead()).toBeNull();
});

it("empties every seat at a beat or another machine's take beside an older release's lead", async () => {
  for (const ask of [() => beat("galley", "d1"), () => take("larder", "l1", "backlog")]) {
    await db.query("delete from seats");
    await db.query("delete from leads");
    await db.query("delete from seat_launches");
    await take("galley", "g1", "coordinator");
    await take("galley", "d1");
    await db.query("update leads set machine = 'pantry', renewed_at = now()");
    await ask();
    expect((await seats()).map((/** @type {any} */ s) => [s.machine, s.number])).toEqual([
      [null, 2],
      [null, 2],
    ]);
    expect(await lead()).toMatchObject({ machine: "pantry" });
    expect((await take("galley", "g3", "coordinator")).refused).toMatchObject({
      why: "older",
      machine: "pantry",
    });
    // Lapsed by the old rule, it leads no more.
    await age("renewed_at", 11, "leads");
    expect((await take("galley", "g3", "coordinator")).refused).toBeNull();
  }
});

it("forgets a launch a year after it sat", async () => {
  await take("galley", "old", "backlog");
  await db.query("update seat_launches set at = now() - interval '366 days'");
  await take("galley", "new", "backlog");
  expect(
    (await db.query("select launch from seat_launches")).map((/** @type {any} */ r) => r.launch),
  ).toEqual(["new"]);
});
