// The seats' beat (seat-beat.ts): whom it beats for by the last scan, and its thread on a test hub, which beats on
// while the main thread stands still and connects again when its connection is cut. Fictional machine and project.
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished } from "vitest";
import { connect } from "../store/hub-db.ts";
import { hubCallHere } from "../store/hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { sit } from "../test-support/test-seats.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { BEAT_FILE } from "./seat-beat-mark.ts";
import { SCAN_TRUST_MS, beatable, startBeats } from "./seat-beat.ts";
import { readFileSync } from "node:fs";

// A PGlite folder is one process's, one connection's: the thread's needs the server.
const onServer = it.skipIf(!process.env.RISA_TEST_PG_URL);
const root = tempDir("seat-beat-");
let url = "";
let drop = async () => {};
/** @type {any} */ let db = null;
beforeAll(async () => {
  if (!process.env.RISA_TEST_PG_URL) return;
  ({ url, drop } = await freshHub(join(root, "hub")));
  db = await connect(url);
});
afterAll(async () => {
  await db?.end();
  await drop();
  removeTemp(root);
});
beforeEach(async () => {
  for (const table of ["seats", "seat_launches", "leads"]) await db?.query(`delete from ${table}`);
});

const WORKING = [{ project: "bakery", role: /** @type {const} */ ("tender"), launch: "t1" }];
const beatAt = async () => Date.parse((await db.query("select beat_at from seats"))[0].beat_at);
const nap = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
async function until(/** @type {() => Promise<boolean> | boolean} */ done) {
  const end = Date.now() + scaledWait(20_000);
  while (!(await done())) {
    if (Date.now() > end) throw new Error("it never came");
    await nap(50);
  }
}

/** A thread beating every 100 ms on the hub, and what it logged. */
function beating() {
  const home = testTempDir("seat-beat-home-");
  /** @type {string[]} */
  const lines = [];
  const env = { HOME: home, RISA_HUB_URL: url, RISA_HUB_CONNECT_SECS: process.env.RISA_HUB_CONNECT_SECS };
  const beats = startBeats({ env, machine: "galley", every: 100, log: (l) => lines.push(l) });
  onTestFinished(() => beats.end());
  return { beats, lines, home };
}

it("beats for whom the last scan found at work, until that scan is too old", () => {
  const scan = { at: 1_000_000, working: WORKING };
  expect(beatable(null, scan.at)).toEqual([]);
  expect(beatable(scan, scan.at + SCAN_TRUST_MS - 1)).toEqual(WORKING);
  expect(beatable(scan, scan.at + SCAN_TRUST_MS)).toEqual([]);
});

onServer("beats on while the main thread stands still, and marks that it runs", async () => {
  await sit(url, { role: "tender", machine: "galley", launch: "t1" });
  const first = await beatAt();
  const { beats, home } = beating();
  beats.give({ at: Date.now(), working: WORKING });
  await until(async () => (await beatAt()) > first);
  expect(JSON.parse(readFileSync(join(home, ".risa", BEAT_FILE), "utf8")).pid).toBe(process.pid);
  const [{ now }] = await db.query("select clock_timestamp() as now");
  const before = Date.parse(now);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  // Ended at once: what was beaten after BEFORE by half the block or more was beaten during it.
  await beats.end();
  expect((await beatAt()) - before).toBeGreaterThan(300);
});

onServer("brings a coordinator that was quiet the mail another machine stood in for", async () => {
  await sit(url, { role: "coordinator", machine: "galley", launch: "c1" });
  await db.query("update seats set beat_at = beat_at - interval '9 minutes'");
  const call = (/** @type {string} */ op, /** @type {any} */ args) =>
    hubCallHere(op, args, { env: { RISA_HUB_URL: url } });
  const from = { project: "mill", machine: "pantry" };
  const sentAt = "2027-01-05T09:00:00.000Z";
  await call("messages.sync", { entries: [{ id: "m-1", from, to: "bakery", text: "is it hot?", sentAt }] });
  const entries = [{ id: "m-1", box: "", verified: true, role: "dispatcher" }];
  const filed = await call("mailbox.file", { project: "bakery", machine: "pantry", entries });
  expect(filed.filed).toHaveLength(1);
  const { beats } = beating();
  beats.give({ at: Date.now(), working: [{ project: "bakery", role: "coordinator", launch: "c1" }] });
  await until(async () => (await call("messages.untaken", { project: "bakery" })).records.length === 1);
});

onServer("stops once the scan is too old", async () => {
  await sit(url, { role: "tender", machine: "galley", launch: "t1" });
  const { beats } = beating();
  beats.give({ at: Date.now(), working: WORKING });
  const first = await beatAt();
  await until(async () => (await beatAt()) > first);
  beats.give({ at: Date.now() - SCAN_TRUST_MS, working: WORKING });
  await nap(500);
  const last = await beatAt();
  await nap(500);
  expect(await beatAt()).toBe(last);
});

onServer("connects again once the hub is back, and says each once", async () => {
  await sit(url, { role: "tender", machine: "galley", launch: "t1" });
  const { beats, lines } = beating();
  beats.give({ at: Date.now(), working: WORKING });
  await until(() => lines.length === 1);
  const [{ name }] = await db.query("select current_database() as name");
  // From the server's own database: one can't shut itself.
  const server = await connect(String(process.env.RISA_TEST_PG_URL));
  onTestFinished(() => server.end());
  const open = (/** @type {boolean} */ may) =>
    server.query(`alter database "${name}" allow_connections ${may}`);
  await open(false);
  try {
    await db.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()",
    );
    await until(() => lines.length === 2);
  } finally {
    await open(true);
  }
  const cut = await beatAt();
  await until(async () => (await beatAt()) > cut);
  await until(() => lines.length === 3);
  expect(lines.map((l) => /doesn't reach/.test(l))).toEqual([false, true, false]);
});
