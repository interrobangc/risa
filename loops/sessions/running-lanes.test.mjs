// The lanes running on this machine (running-lanes.ts), counted from the session records of every
// configured repo. A headless session the daemon moved is counted in record-live-readers.test.mjs.
// All repos and topics are fictional.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { runningLanes } from "./running-lanes.ts";

const NOW = Date.parse("2026-11-29T12:00:00.000Z");

describe("runningLanes", () => {
  /** @type {string} */ let root;
  beforeAll(() => (root = tempDir("running-lanes-")));
  afterAll(() => removeTemp(root));

  const STARTED = "2026-11-29T11:00:00.000Z";
  const put = (
    /** @type {string} */ repo,
    /** @type {string} */ name,
    /** @type {Record<string, any>} */ rec,
  ) => {
    const dir = join(root, repo, ".loops", ".sessions");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ started: STARTED, ...rec }));
  };

  it("counts only live managed prd records, across every configured repo", () => {
    put("pantry", "prd-jars", { kind: "prd", managed: true, pid: 101 });
    put("pantry", "prd-lids", { kind: "prd", managed: true, pid: 102 }); // dead pid
    put("pantry", "prd-own", { kind: "prd", pid: 103 }); // not managed
    put("pantry", "plan-shelf", { kind: "plan", managed: true, pid: 104 }); // a planner
    put("pantry", "prd-done", { kind: "prd", managed: true, pid: 105, ended: STARTED });
    put("cellar", "prd-casks", { kind: "prd", managed: true, pid: 106 });
    put("attic", "prd-boxes", { kind: "prd", managed: true, pid: 107 }); // not configured
    const live = new Set([101, 103, 104, 105, 106, 107]);
    const proc = (/** @type {number} */ pid) => (live.has(pid) ? { startedMs: Date.parse(STARTED) } : null);
    const machine = {
      path: join(root, "machine.json"),
      repos: [{ path: join(root, "pantry") }, { path: join(root, "cellar") }, { path: join(root, "empty") }],
    };
    expect(runningLanes(machine, { proc, now: NOW })).toBe(2);
    expect(runningLanes(null, { proc, now: NOW })).toBe(0);
    // One whose launch is out counts, but against itself; one cut off no longer does.
    const launch = (/** @type {number} */ ago) =>
      put("pantry", "prd-lids", {
        kind: "prd",
        managed: true,
        pid: 102,
        launchingAt: new Date(NOW - ago * 60_000).toISOString(),
      });
    launch(1);
    expect(runningLanes(machine, { proc, now: NOW })).toBe(3);
    const but = { dir: join(root, "pantry", ".loops", ".sessions"), name: "prd-lids" };
    expect(runningLanes(machine, { proc, now: NOW, but })).toBe(2);
    launch(11);
    expect(runningLanes(machine, { proc, now: NOW })).toBe(2);
  });
});
