// marks.ts's pidAlive, as the recover and dispatcher locks are judged by it (RISA-5096), and the dispatcher's lock.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { pidAlive, readDispatchLock } from "./marks.ts";

describe("pidAlive", () => {
  it("is true for a live pid, false for none and for a gone one", () => {
    const gone = runShort(process.execPath, ["-e", ""]).pid;
    expect(pidAlive(process.pid)).toBe(true);
    expect(pidAlive(null)).toBe(false);
    expect(pidAlive(0)).toBe(false);
    expect(pidAlive(gone)).toBe(false);
  });
});

it("a lock freed or taken while it is read is no stale one (RISA-5726)", () => {
  const main = testTempDir("marks-");
  const lock = join(main, ".loops", ".dispatch.lock");
  mkdirSync(join(main, ".loops"));
  const read = (/** @type {() => void} */ meanwhile) => {
    writeFileSync(lock, "4242\n");
    return readDispatchLock(main, (pid) => {
      if (pid === 4242) meanwhile();
      return pid === 77;
    }).lock;
  };
  expect(read(() => {})).toBe("stale");
  expect(read(() => rmSync(lock))).toBe("none");
  expect(read(() => writeFileSync(lock, "77\n"))).toBe("live");
});
