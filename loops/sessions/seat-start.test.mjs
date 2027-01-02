// The seat a session takes before it starts (seat-start.ts, RISA-6352), on a real hub, with this process as the
// machine's state tender. The machines (galley, pantry) and the project (bakery) are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { LOCK_FILE, markBeats } from "../fleet/seat-beat-mark.ts";
import { takeLock } from "../shared/pid-lock.ts";
import { connect } from "../store/hub-db.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { sit } from "../test-support/test-seats.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { writeRecord } from "./record.ts";
import { seatFor } from "./seat-start.ts";

const root = tempDir("seat-start-");
/** @type {any} */ let db = null;
let drop = async () => {};
let url = "";
/** @type {NodeJS.ProcessEnv} */ let env = {};
beforeAll(async () => {
  ({ url, drop } = await freshHub(join(root, "hub")));
  db = await connect(url);
  const config = join(root, "risa.json");
  const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(config, JSON.stringify({ ...raw, name: "bakery", inbox: { repo: "example/notes" } }));
  const sessions = join(root, "sessions");
  mkdirSync(sessions);
  const own = { HOME: root, RISA_CONFIG: config, RISA_SESSIONS_DIR: sessions, RISA_MACHINE_CONFIG: "" };
  env = { ...process.env, ...own, RISA_HUB_URL: url, RISA_MACHINE_NAME: "galley" };
  delete env.RISA_OPEN_LAUNCH;
  delete env.RISA_STATE_TENDER;
  mkdirSync(join(root, ".risa"), { recursive: true });
  takeLock(join(root, ".risa", LOCK_FILE));
  markBeats(env, process.pid);
});
afterAll(async () => {
  await db?.end();
  await drop();
  removeTemp(root);
});
beforeEach(async () => {
  for (const table of ["seats", "seat_launches", "leads"]) await db.query(`delete from ${table}`);
});
const seat = async () => (await db.query("select machine, launch from seats where role = 'backlog'"))[0];

it("sits down under a launch of its own, and is refused where another machine has the seat", async () => {
  const got = seatFor("backlog", { resume: false, env });
  if ("why" in got) throw new Error(got.why);
  expect(await seat()).toMatchObject({ machine: "galley", launch: got.launch });
  await db.query("delete from seats");
  await sit(url, { role: "backlog", machine: "pantry", launch: "p1" });
  const not = seatFor("backlog", { resume: false, env });
  expect(not).toEqual({ why: expect.stringMatching(/pantry.*seats retire backlog/s) });
  expect(await seat()).toMatchObject({ machine: "pantry", launch: "p1" });
});

it("goes by the launch it is handed, its seat taken already, and a woken one by its record's", async () => {
  const handed = seatFor("backlog", { resume: false, env: { ...env, RISA_OPEN_LAUNCH: "l7" } });
  expect([handed, await seat()]).toEqual([{ launch: "l7" }, undefined]);
  vi.stubEnv("RISA_SESSIONS_DIR", env.RISA_SESSIONS_DIR);
  onTestFinished(() => void vi.unstubAllEnvs());
  writeRecord(/** @type {string} */ (env.RISA_SESSIONS_DIR), "backlog", { launchId: "l5" });
  expect(seatFor("backlog", { resume: true, env: { ...env, RISA_OPEN_LAUNCH: "l7" } })).toEqual({
    launch: "l5",
  });
  expect(await seat()).toMatchObject({ launch: "l5" });
});

it("asks nothing for one that runs already, so it takes a prompt with the hub out", () => {
  vi.stubEnv("RISA_SESSIONS_DIR", env.RISA_SESSIONS_DIR);
  onTestFinished(() => void vi.unstubAllEnvs());
  const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
  const live = { launchId: "l6", kind: "backlog", pid: process.pid, started };
  writeRecord(/** @type {string} */ (env.RISA_SESSIONS_DIR), "backlog", live);
  const out = { ...env, RISA_HUB_URL: "postgres://127.0.0.1:1/none" };
  expect(seatFor("backlog", { resume: true, env: out })).toEqual({ launch: "l6" });
});

it("isn't refused on a machine with no hub, and is where nothing would keep the seat or the hub is out", () => {
  const launch = { launch: expect.any(String) };
  expect(seatFor("backlog", { resume: false, env: { ...env, RISA_HUB_URL: "" } })).toEqual(launch);
  for (const more of [{ RISA_STATE_TENDER: "off" }, { RISA_HUB_URL: "postgres://127.0.0.1:1/none" }])
    expect(seatFor("backlog", { resume: false, env: { ...env, ...more } })).toHaveProperty("why");
});
