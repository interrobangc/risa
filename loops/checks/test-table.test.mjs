// The durations table as a check reads it and the small-check rule (./test-table.ts), and a check's
// own reading of the load gate by them (./check-gate.ts), on a stubbed load.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { TABLE_FILE as CI_TABLE_FILE } from "../../ci/test-times.mjs";
import { TEST_TIMES } from "../landing/codex-review.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { checkGate } from "./check-gate.ts";
import { SMALL_CHECK_SECS, TABLE_FILE, estimateSeconds, smallCheck } from "./test-table.ts";

const HERE = import.meta.dirname;

describe("a small check (RISA-2714)", () => {
  it("is one whose estimate is at most the bound", () => {
    const small = (estimate, smallSecs) => smallCheck({ estimate, expected: null, smallSecs });
    expect([small(3.5), small(SMALL_CHECK_SECS), small(SMALL_CHECK_SECS + 1)]).toEqual([true, true, false]);
    expect(small(61, 100)).toBe(true);
    expect(small(null)).toBe(false);
  });
  it("estimates from the table, and a file it lacks gives none", () => {
    const table = { "a.test.mjs": 2, "b.test.mjs": 10.5 };
    expect(estimateSeconds(["a.test.mjs", "./b.test.mjs"], table)).toBe(12.5);
    expect(estimateSeconds(["a.test.mjs", "new.test.mjs"], table)).toBeNull();
    expect(estimateSeconds(["a.test.mjs"], undefined)).toBeNull();
  });
  it("an empty list is unknown, never small: the check still runs eslint and the type check (RISA-2762)", () => {
    expect(estimateSeconds([], { "a.test.mjs": 2 })).toBeNull();
    expect(smallCheck({ estimate: estimateSeconds([], {}), expected: null })).toBe(false);
  });
  it("with no table estimate, a check expected under the short lease's bound is small; a table's wins (RISA-3322)", () => {
    const small = (expected, estimate = null) => smallCheck({ estimate, expected, shortSecs: 180 });
    expect([small(70), small(600), small(70, SMALL_CHECK_SECS + 1)]).toEqual([true, false, false]);
    // No bound from lease.sh: no pass on the expected time alone.
    expect(smallCheck({ estimate: null, expected: 70 })).toBe(false);
  });
  it("names the checkout's real table, the one ci/test-times.mjs and landing/codex-review.ts read (RISA-2781)", () => {
    expect(existsSync(join(HERE, "../..", TABLE_FILE))).toBe(true);
    expect([CI_TABLE_FILE, TEST_TIMES]).toEqual([TABLE_FILE, TABLE_FILE]);
  });
});

describe("a check's own gate", () => {
  it("reads RISA_LOAD_CHECK_LIST against the checkout's ci/test-times.json", () => {
    const dir = testTempDir("check-gate");
    const repo = join(dir, "repo");
    mkdirSync(join(repo, "ci"), { recursive: true });
    writeFileSync(join(repo, TABLE_FILE), JSON.stringify({ files: { "s.test.mjs": 4, "l.test.mjs": 400 } }));
    writeFileSync(join(dir, "load"), "40 41.2 40\n");
    writeFileSync(join(dir, "small"), "s.test.mjs\n");
    writeFileSync(join(dir, "large"), "s.test.mjs\nl.test.mjs\n");
    writeFileSync(join(dir, "empty"), "\n");
    const env = { RISA_LOAD_FILE: join(dir, "load"), RISA_LOAD_LANE: "light" };
    expect(checkGate({ ...env, RISA_LOAD_CHECK_LIST: join(dir, "small") }, repo)).toMatchObject({
      busy: false,
      expected: 4,
    });
    expect(checkGate({ ...env, RISA_LOAD_CHECK_LIST: join(dir, "large") }, repo).busy).toBe(true);
    // No test files (eslint and the type check alone) is no estimate: it waits (RISA-2762).
    expect(checkGate({ ...env, RISA_LOAD_CHECK_LIST: join(dir, "empty") }, repo)).toMatchObject({
      busy: true,
      expected: null,
    });
    expect(checkGate({ ...env, RISA_LOAD_CHECK_LIST: join(dir, "small") }, dir).busy).toBe(true);
  });

  it("says that a table it can't read gives no estimate, and nothing of one a project hasn't (RISA-4845)", () => {
    const dir = testTempDir("check-gate");
    writeFileSync(join(dir, "list"), "s.test.mjs\n");
    const env = { RISA_LOAD_CHECK_LIST: join(dir, "list") };
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(checkGate(env, dir).expected).toBeNull();
      expect(said).not.toHaveBeenCalled();
      mkdirSync(join(dir, "ci"));
      writeFileSync(join(dir, TABLE_FILE), "{ cut off");
      expect(checkGate(env, dir).expected).toBeNull();
      expect(said).toHaveBeenCalledWith(expect.stringContaining("no estimate of this check's seconds"));
    } finally {
      said.mockRestore();
    }
  });

  it("takes the check's expected seconds and bounds from its settings, and prints the gate's line", () => {
    const dir = testTempDir("check-gate");
    writeFileSync(join(dir, "load"), "40 41.2 40\n");
    const env = { RISA_LOAD_FILE: join(dir, "load"), RISA_LOAD_BUSY: "20", RISA_LOAD_CHECK_EXPECT: "70" };
    expect(checkGate(env, dir)).toMatchObject({ busy: true, expected: 70 });
    expect(checkGate({ ...env, RISA_LOAD_CHECK_SHORT: "180" }, dir)).toMatchObject({
      busy: false,
      small: true,
    });
    writeFileSync(join(dir, "list"), "s.test.mjs\n");
    mkdirSync(join(dir, "ci"));
    writeFileSync(join(dir, TABLE_FILE), JSON.stringify({ files: { "s.test.mjs": 90 } }));
    const listed = { ...env, RISA_LOAD_CHECK_LIST: join(dir, "list") };
    expect(checkGate(listed, dir).busy).toBe(true);
    expect(checkGate({ ...listed, RISA_LOAD_SMALL_SECS: "100" }, dir).busy).toBe(false);
    const r = runGroup(process.execPath, [join(HERE, "check-gate.ts")], {
      cwd: dir,
      env: { ...process.env, ...listed, RISA_LOAD_SMALL_SECS: "100", RISA_LOAD_GATE: "" },
      encoding: "utf8",
    });
    expect(r.stdout, r.stderr).toMatch(/^ok 41.2 20 \d+\n$/);
  });
});
