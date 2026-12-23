// The usual time of a check (./usual-time.ts), on values: runs as the check log's reader gives them.
import { describe, expect, it } from "vitest";
import "../test-support/config-fixture.mjs";
import { usualCheck, usualOfLast } from "./usual-time.ts";

const NONE = { samples: 0, medianSeconds: null, slowestSeconds: null };

/** A run of MODE on BRANCH, SECONDS long, started MINUTE minutes in; EXIT 0 passed. */
const run = (
  /** @type {number} */ minute,
  /** @type {string} */ branch,
  /** @type {string} */ mode,
  /** @type {number} */ seconds,
  exit = 0,
) =>
  /** @type {import("./check-times.ts").Run} */ ({
    start: new Date(Date.UTC(2026, 2, 1, 9, minute)).toISOString(),
    branch,
    mode,
    seconds,
    exit,
  });

const RUNS = [
  run(0, "slice/garden/1", "slice", 120),
  run(1, "slice/garden/1", "slice", 240),
  run(2, "slice/garden/2", "slice", 600, 1),
  run(3, "prd/garden", "quick", 900),
  run(4, "prd/garden", "quick", 300),
  run(5, "main", "full", 1800),
];

describe("usualCheck", () => {
  it("takes the passing runs, by mode and by branch kind", () => {
    expect(usualCheck(RUNS, { mode: "slice", branchKind: "slice" })).toEqual({
      samples: 2,
      medianSeconds: 180,
      slowestSeconds: 240,
    });
    expect(usualCheck(RUNS, { mode: "quick", branchKind: "prd" })).toEqual({
      samples: 2,
      medianSeconds: 600,
      slowestSeconds: 900,
    });
    expect(usualCheck(RUNS, { branchKind: "other" })).toMatchObject({ samples: 1, medianSeconds: 1800 });
    expect(usualCheck(RUNS).samples).toBe(5);
  });

  it("gives none with no sample", () => {
    expect(usualCheck(RUNS, { mode: "quick", branchKind: "slice" })).toEqual(NONE);
    expect(usualCheck([])).toEqual(NONE);
  });

  it("takes the last samples by their start, twenty when unsaid, whatever the log's order", () => {
    const many = Array.from({ length: 25 }, (_, i) => run(i, "slice/g/1", "slice", (i + 1) * 10)).reverse();
    expect(usualCheck(many, { mode: "slice" })).toEqual({
      samples: 20,
      medianSeconds: 155,
      slowestSeconds: 250,
    });
    expect(usualCheck(many, { last: 2 })).toEqual({ samples: 2, medianSeconds: 245, slowestSeconds: 250 });
  });
});

describe("usualOfLast", () => {
  it("is the median and the slowest of the last samples, and none of none", () => {
    expect(usualOfLast([900, 10, 30, 20], 3)).toEqual({ samples: 3, medianSeconds: 20, slowestSeconds: 30 });
    expect(usualOfLast([])).toEqual(NONE);
  });
});
