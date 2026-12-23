// The folder counter (loops/shared/folder-seq.ts) the mailboxes, notices, asks queue and session
// requests number their files by: a number is never handed out twice.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { raiseSeq, readSeq } from "./folder-seq.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const MODULE = new URL("./folder-seq.ts", import.meta.url).href;

/**
 * A thread that raises DIR's mark by ORDER once GATE opens: `ready` once it waits at the gate,
 * `done` once it ended. @param {string} dir @param {number[]} order @param {Int32Array} gate
 */
const raiser = (dir, order, gate) => {
  const w = new Worker(
    `const { parentPort, workerData: d } = require("node:worker_threads");
       import(d.module).then(({ raiseSeq }) => {
         parentPort.postMessage("ready");
         Atomics.wait(d.gate, 0, 0);
         for (const n of d.order) raiseSeq(d.dir, n);
       });`,
    { eval: true, workerData: { module: MODULE, dir, order, gate } },
  );
  const failed = new Promise((_, reject) => w.once("error", reject));
  return {
    ready: Promise.race([failed, new Promise((resolve) => w.once("message", resolve))]),
    done: Promise.race([failed, new Promise((resolve) => w.once("exit", resolve))]),
  };
};

describe("a folder's counter", () => {
  it("never lowers, whatever order raises run in", () => {
    const dir = testTempDir("folder-seq");
    expect(readSeq(dir)).toBe(0);
    for (const n of [3, 5, 1, 4, 2]) raiseSeq(dir, n);
    expect(readSeq(dir)).toBe(5);
  });

  it("never lowers under raises at once", async () => {
    const dir = testTempDir("folder-seq-race");
    const gate = new Int32Array(new SharedArrayBuffer(4));
    const up = Array.from({ length: 20 }, (_, i) => i + 1);
    const raisers = [up, [...up].reverse()].map((order) => raiser(dir, order, gate));
    await Promise.all(raisers.map((r) => r.ready));
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    await Promise.all(raisers.map((r) => r.done));
    expect(readSeq(dir)).toBe(20);
  });

  it("reads the old .seq file, keeps it while it is ahead, and removes it once passed", () => {
    const dir = testTempDir("folder-seq-old");
    writeFileSync(join(dir, ".seq"), "7\n");
    raiseSeq(dir, 6);
    expect(readSeq(dir)).toBe(7);
    raiseSeq(dir, 8);
    expect(existsSync(join(dir, ".seq"))).toBe(false);
    expect(readSeq(dir)).toBe(8);
  });
});
