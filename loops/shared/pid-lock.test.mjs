// A lock file held by a live process (pid-lock.ts): one of several takers wins, a dead holder's lock and
// a guard folder a dead taker left are taken over, and only its holder removes it.
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { lockHolder, releaseLock, takeLock } from "./pid-lock.ts";

const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const lockIn = () => join(testTempDir("pid-lock-"), "oven.lock");

it("refuses while the holder's pid is alive, takes over a dead one's", () => {
  const lock = lockIn();
  expect(takeLock(lock, { release: "0.9.0", pid: process.pid, now: T0 })).toBe(true);
  expect(lockHolder(lock)).toEqual({
    pid: process.pid,
    release: "0.9.0",
    startedAt: new Date(T0).toISOString(),
  });
  expect(takeLock(lock, { release: "0.9.1", pid: process.pid + 1_000_000 })).toBe(false);
  const dead = Number(runGroup(process.execPath, ["-p", "process.pid"], { encoding: "utf8" }).stdout);
  writeFileSync(lock, JSON.stringify({ pid: dead, release: "0.8.0", startedAt: null }));
  expect(lockHolder(lock)).toBeNull();
  expect(takeLock(lock, { release: "0.9.1", pid: process.pid })).toBe(true);
  expect(lockHolder(lock)?.release).toBe("0.9.1");
});

it("lets one of several processes taking it at once win", async () => {
  const lock = lockIn();
  const go = `${lock}.go`;
  // Each spins until the go file is there, takes the lock, then stays alive until the test ends: a
  // taker that left would free it.
  const code = `const { existsSync } = require("node:fs");
    const { takeLock } = require(${JSON.stringify(join(import.meta.dirname, "pid-lock.ts"))});
    console.log("ready");
    setInterval(() => {}, 1000);
    setTimeout(() => {
      while (!existsSync(${JSON.stringify(go)}));
      console.log(process.pid + " " + takeLock(${JSON.stringify(lock)}));
    }, 0);`;
  const takers = [1, 2, 3].map(() => {
    const child = spawnGroup(process.execPath, ["-e", code], {
      stdio: ["ignore", "pipe", "inherit"],
      limit: 30,
    });
    return () => new Promise((r) => child.stdout.once("data", (d) => r(String(d).trim())));
  });
  await Promise.all(takers.map((said) => said()));
  const answers = takers.map((said) => said());
  writeFileSync(go, "");
  const won = (await Promise.all(answers)).filter((a) => a.endsWith(" true"));
  expect(won).toHaveLength(1);
  expect(lockHolder(lock)?.pid).toBe(parseInt(won[0]));
});

it("takes a lock whose guard folder a dead taker left, and leaves no guard behind", () => {
  const lock = lockIn();
  const guard = `${lock}.takeover`;
  mkdirSync(guard);
  const old = new Date(Date.now() - 60_000);
  utimesSync(guard, old, old);
  expect(takeLock(lock)).toBe(true);
  expect(existsSync(guard)).toBe(false);
});

it("is removed by its holder alone", () => {
  const lock = lockIn();
  takeLock(lock);
  releaseLock(lock, process.pid + 1_000_000);
  expect(existsSync(lock)).toBe(true);
  releaseLock(lock);
  expect(existsSync(lock)).toBe(false);
});
