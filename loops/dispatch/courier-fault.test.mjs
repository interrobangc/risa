// The word on a courier that can't be installed (courier-fault.ts), its report filed by a stand-in.
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { LASTING_MS, OTHERS_MS, followCourier } from "./courier-fault.ts";

const T0 = Date.parse("2026-11-30T09:00:00.000Z");

/** A machine whose reports end with the exits in ENDS, then well, each under an id of the letter IDS; MEANWHILE runs as one is filed. */
function machine(/** @type {number[]} */ ends = [], ids = "a", meanwhile = () => {}) {
  const home = testTempDir("courier-fault");
  const env = { HOME: home, RISA_MACHINE_NAME: "galley" };
  /** @type {string[][]} */
  const filed = [];
  /** @type {string[]} */
  const lines = [];
  const run = (/** @type {string} */ _cmd, /** @type {string[]} */ args) => {
    meanwhile();
    const status = ends.shift() ?? 0;
    if (!status) filed.push(args);
    return { status, out: status ? "no store" : `${ids}${filed.length}` };
  };
  const at = (/** @type {number} */ ms, did = "failed", project = "bakery") =>
    followCourier({
      main: join(home, project),
      env,
      log: (l) => lines.push(l),
      now: T0 + ms,
      did,
      message: "launchctl bootstrap failed",
      run,
    });
  const word = (/** @type {number} */ n, /** @type {string} */ flag) =>
    filed[n]?.[filed[n].indexOf(flag) + 1];
  return { home, filed, lines, at, word, note: join(home, ".risa", "courier-failed.json") };
}

it("is said to the user once it has failed for ten minutes, once, and anew after it ran", async () => {
  const m = machine([1]);
  await m.at(0);
  await m.at(LASTING_MS - 1);
  expect([m.filed, m.lines]).toEqual([[], []]);
  // A report that can't be filed is tried again at the next run.
  await m.at(LASTING_MS);
  expect(m.lines.join()).toContain("courier: filing failed");
  for (const ms of [LASTING_MS + 1, LASTING_MS + 2]) await m.at(ms);
  expect(m.filed).toHaveLength(1);
  expect(m.word(0, "--report")).toMatch(/can't be started on galley: launchctl bootstrap failed/);
  // Another project's watchdog, which the machine config doesn't name, changes nothing.
  await m.at(LASTING_MS + 3, "not-configured");
  expect(existsSync(m.note)).toBe(true);
  await m.at(LASTING_MS + 4, "started");
  expect(existsSync(m.note)).toBe(false);
  await m.at(2 * LASTING_MS);
  await m.at(3 * LASTING_MS);
  expect(m.filed).toHaveLength(2);
  expect(m.word(1, "--once")).not.toBe(m.word(0, "--once"));
});

it("is said at once, under the day, where the machine's folder can't be written to", async () => {
  const m = machine();
  const folder = join(m.home, ".risa");
  mkdirSync(folder);
  chmodSync(folder, 0o500);
  onTestFinished(() => chmodSync(folder, 0o700));
  await m.at(0);
  expect(m.word(0, "--once")).toBe("courier galley 2026-11-30");
  expect(m.lines.join()).toContain("can't be noted");
});

it("is told in the project that noted it first, and in another only where that one never does", async () => {
  const m = machine();
  await m.at(0);
  await m.at(LASTING_MS, "failed", "mill");
  expect(m.filed).toEqual([]);
  await m.at(LASTING_MS + 1);
  await m.at(OTHERS_MS, "failed", "mill");
  expect(m.filed).toHaveLength(1);
  // Its project gone, one of the others takes it over, however many see that at once.
  const gone = machine();
  await gone.at(0);
  for (const ms of [OTHERS_MS, OTHERS_MS + 1, OTHERS_MS + 2])
    await Promise.all(["mill", "forge"].map((project) => gone.at(ms, "failed", project)));
  expect(gone.filed).toHaveLength(1);
});

it("is told once queued, the hub out of reach: no other project tells of it too", async () => {
  const m = machine([], "q");
  for (const ms of [0, LASTING_MS, LASTING_MS + 1]) await m.at(ms);
  for (const ms of [OTHERS_MS, OTHERS_MS + 1]) await m.at(ms, "failed", "mill");
  expect(m.filed).toHaveLength(1);
});

it("that ran while its report was filed fails anew after, and that is told too", async () => {
  /** @type {(() => void)[]} */
  const between = [];
  const m = machine([], "a", () => between.shift()?.());
  await m.at(0);
  // Another project's watchdog starts it, then finds it failing again, all while the first one's report is filed.
  between.push(() => {
    void m.at(LASTING_MS + 1, "started", "mill");
    void m.at(LASTING_MS + 2, "failed", "mill");
  });
  await m.at(LASTING_MS);
  await m.at(2 * LASTING_MS + 2, "failed", "mill");
  expect(m.filed).toHaveLength(2);
  const once = machine([], "a", () => void once.at(LASTING_MS + 1, "started", "mill"));
  for (const ms of [0, LASTING_MS]) await once.at(ms);
  expect([once.filed.length, existsSync(once.note)]).toEqual([1, false]);
});

it("whose note can't be read says so, and is told: ten minutes on, or at once where none can be read back", async () => {
  const m = machine();
  await m.at(0);
  writeFileSync(m.note, "{");
  await m.at(LASTING_MS);
  expect(m.lines.join()).toMatch(/note of its failure can't be read.*JSON/);
  expect(m.filed).toEqual([]);
  await m.at(2 * LASTING_MS);
  expect(m.filed).toHaveLength(1);
  rmSync(m.note);
  mkdirSync(m.note);
  await m.at(3 * LASTING_MS);
  expect(m.word(1, "--once")).toBe("courier galley 2026-11-30");
});

it("that ran is cleared past a lock a killed watchdog left, so its next failure is told", async () => {
  const m = machine();
  for (const ms of [0, LASTING_MS]) await m.at(ms);
  // Left some seconds ago: not yet long enough to be taken over at once.
  mkdirSync(`${m.note}.lock`);
  const ago = new Date(Date.now() - 3_000);
  utimesSync(`${m.note}.lock`, ago, ago);
  await m.at(LASTING_MS + 1, "started");
  expect([existsSync(m.note), existsSync(`${m.note}.lock`)]).toEqual([false, false]);
  for (const ms of [2 * LASTING_MS, 3 * LASTING_MS]) await m.at(ms);
  expect(m.filed).toHaveLength(2);
  // Its lock alone there, another's note is just being written: that is waited for, and cleared.
  await m.at(3 * LASTING_MS + 1, "started");
  mkdirSync(`${m.note}.lock`);
  utimesSync(`${m.note}.lock`, ago, ago);
  await m.at(3 * LASTING_MS + 2, "started");
  expect(existsSync(`${m.note}.lock`)).toBe(false);
});

it("that ran and fails anew is told though the clock was set back between", async () => {
  const m = machine();
  for (const ms of [0, LASTING_MS]) await m.at(ms);
  // A copy the user made there stays.
  const copy = join(m.home, ".risa", "courier-told.bak");
  writeFileSync(copy, "");
  await m.at(LASTING_MS + 1, "started");
  expect(readdirSync(join(m.home, ".risa"))).toEqual(["courier-told.bak"]);
  // Nor does a broken note take it for its own mark.
  writeFileSync(m.note, JSON.stringify({ id: "bak", since: 0, by: "bakery", byAt: 0 }));
  await m.at(-2 * LASTING_MS);
  expect(m.lines.at(-1)).toContain("can't be read");
  await m.at(-2 * LASTING_MS + 1, "started");
  for (const ms of [-LASTING_MS, 0, 1]) await m.at(ms);
  expect(m.filed).toHaveLength(2);
});
