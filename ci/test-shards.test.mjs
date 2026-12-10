// Risa's own CI shards (ci/test-shards.mjs): fictional per-file seconds split into shards
// balanced by time, and a shard's files run longest first, from a fictional table.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { testTempDir } from "../loops/test-support/test-temp.mjs";
import { TimedSequencer, assignShards, readSeconds } from "./test-shards.mjs";

/** Fictional seconds: one slow file, a few middling ones and many quick ones. */
const SECONDS = {
  "loops/slow.test.mjs": 150,
  "loops/mid-a.test.mjs": 90,
  "loops/mid-b.test.mjs": 80,
  "backlog/mid-c.test.mjs": 70,
  ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`ci/quick-${i}.test.mjs`, (i % 7) + 1])),
};
const FILES = Object.keys(SECONDS);
const load = (/** @type {string[]} */ shard, /** @type {Record<string, number>} */ s) =>
  shard.reduce((sum, f) => sum + s[f], 0);

describe("assignShards", () => {
  it("splits files into shards within one longest file of each other, each file in exactly one", () => {
    const shards = assignShards(FILES, SECONDS, 4);
    expect(shards).toHaveLength(4);
    expect(shards.flat().sort()).toEqual([...FILES].sort());
    const loads = shards.map((s) => load(s, SECONDS));
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(150);
  });

  it("gives the same split for the same files in any order", () => {
    const tied = Object.fromEntries(FILES.map((f) => [f, 5]));
    for (const seconds of [SECONDS, tied])
      expect(assignShards([...FILES].reverse(), seconds, 6)).toEqual(assignShards(FILES, seconds, 6));
  });

  it("counts a file missing from the table as the table's median", () => {
    const seconds = { "a.test.mjs": 10, "b.test.mjs": 20, "c.test.mjs": 30, "d.test.mjs": 100 };
    // The median is 25: the new file goes after b (20) and c (30) take shards 1 and 2, on b's.
    const [first, second] = assignShards([...Object.keys(seconds), "new.test.mjs"], seconds, 2);
    expect(first).toEqual(["d.test.mjs"]);
    expect(second).toEqual(["c.test.mjs", "new.test.mjs", "b.test.mjs", "a.test.mjs"]);
  });
});

describe("the durations table", () => {
  it("is refused when missing or unreadable, failing the run", () => {
    const dir = testTempDir("test-shards");
    expect(() => readSeconds(join(dir, "missing.json"))).toThrow(/unreadable table/);
    writeFileSync(join(dir, "broken.json"), "{ not json");
    expect(() => readSeconds(join(dir, "broken.json"))).toThrow(/unreadable table/);
    writeFileSync(join(dir, "empty.json"), JSON.stringify({ ceiling: 120 }));
    expect(() => readSeconds(join(dir, "empty.json"))).toThrow(/unreadable table/);
  });
});

describe("TimedSequencer", () => {
  const ROOT = "/work/sample";
  /** A Vitest spec of PATH in the one project. */
  const spec = (/** @type {string} */ path) => ({
    moduleId: `${ROOT}/${path}`,
    project: { name: "unit", config: { sequence: { groupOrder: 0 } } },
  });
  /** The sequencer under --shard=INDEX/COUNT, over a fictional table. */
  function sequencer(/** @type {number} */ index, /** @type {number} */ count) {
    const table = join(testTempDir("test-shards"), "test-times.json");
    writeFileSync(table, JSON.stringify({ ceiling: 120, files: SECONDS }));
    const ctx = /** @type {any} */ ({ config: { root: ROOT, shard: { index, count } } });
    return new TimedSequencer(ctx, table);
  }
  const paths = (/** @type {{ moduleId: string }[]} */ specs) =>
    specs.map((s) => s.moduleId.slice(ROOT.length + 1));

  it("keeps this shard's files and runs them longest first", async () => {
    const specs = /** @type {any[]} */ (FILES.map(spec));
    const shards = await Promise.all(
      [1, 2, 3].map(async (i) => {
        const seq = sequencer(i, 3);
        return paths(await seq.sort(await seq.shard(specs)));
      }),
    );
    expect(shards).toEqual(
      assignShards(FILES, SECONDS, 3).map((s) =>
        [...s].sort((a, b) => SECONDS[b] - SECONDS[a] || (a < b ? -1 : 1)),
      ),
    );
    expect(shards[0][0]).toBe("loops/slow.test.mjs");
  });
});
