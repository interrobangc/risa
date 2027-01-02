// A test tier's seconds against its ceiling (ci/test-times.mjs): the file-to-tier map, the
// ratchets, the breach warnings, and a run's speed against the table, read and refreshed,
// from fictional reports passed through an injected runner.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { testTempDir } from "../loops/test-support/test-temp.mjs";
import { lists, machine, put, repo, vitestReport } from "./test-times-fixture.mjs";
import {
  SPEED_FILES,
  TIER_MARGIN,
  main,
  ratchet,
  ratchetCeiling,
  readTierMap,
  tierBreaches,
  tierMap,
  tierTotals,
  vitestIn,
} from "./test-times.mjs";

describe("tiers", () => {
  const MAP = { "src/a.test.mjs": "core:unit", "src/b.test.mjs": "core:unit", "web/c.test.mjs": "web:unit" };

  it("maps a vitest list's absolute paths to repo-relative paths and their tiers", () => {
    const list = JSON.stringify([
      { file: "/home/sample/repo/src/a.test.mjs", projectName: "core:unit" },
      { file: "/home/sample/repo/web/c.test.mjs", projectName: "web:unit" },
    ]);
    const want = { "src/a.test.mjs": "core:unit", "web/c.test.mjs": "web:unit" };
    expect(tierMap(list, "/home/sample/repo")).toEqual(want);
    expect(() => tierMap(JSON.stringify([{ file: "/x.test.mjs" }]), "/")).toThrow(/projectName/);
  });

  it("a failed vitest list names its cause: readTierMap carries the runner's why, vitestIn a failing pnpm's exit and stderr (RISA-2399)", () => {
    const fail = (/** @type {string} */ why) => ({ root: "/", vitest: () => ({ ok: false, out: "", why }) });
    expect(() => readTierMap(fail("timed out after 300 s"))).toThrow(/failed: timed out after 300 s/);
    expect(() => readTierMap(fail(undefined))).toThrow(/vitest list --filesOnly --json failed$/);
    const dir = testTempDir("test-times-pnpm-");
    writeFileSync(join(dir, "pnpm"), "#!/bin/sh\necho no-config-here >&2\nexit 3\n", { mode: 0o755 });
    vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
    const r = vitestIn(dir)(["list"]);
    vi.unstubAllEnvs();
    expect(r).toMatchObject({ ok: false, why: expect.stringMatching(/exit 3.*no-config-here/s) });
  });

  it("ratchets a ceiling down to the total plus the margin, never up, and seeds an empty tier", () => {
    const totals = tierTotals({ "src/a.test.mjs": 60, "src/b.test.mjs": 40, "web/c.test.mjs": 10 }, MAP);
    expect(totals).toEqual({ "core:unit": 100, "web:unit": 10 });
    const room = Math.ceil(100 * (1 + TIER_MARGIN));
    const table = { ceiling: 120, files: {} };
    const lowered = ratchet({ ...table, tiers: { "core:unit": { ceiling: 500 }, "web:unit": {} } }, totals);
    expect(lowered.tiers).toEqual({
      "core:unit": { ceiling: room },
      "web:unit": { ceiling: Math.ceil(10 * (1 + TIER_MARGIN)) },
    });
    expect(ratchet({ ...table, tiers: { "core:unit": { ceiling: 50 } } }, totals).tiers).toEqual({
      "core:unit": { ceiling: 50 },
    });
    expect(ratchet(table, totals)).toEqual(table);
  });

  it("lowers the per-file ceiling to the slowest file plus the margin", () => {
    const table = { ceiling: 120, files: { "src/a.test.mjs": 50, "src/b.test.mjs": 20 } };
    expect(ratchetCeiling(table).ceiling).toBe(Math.ceil(50 * (1 + TIER_MARGIN)));
    expect(ratchetCeiling({ ceiling: 120, files: {} })).toEqual({ ceiling: 120, files: {} });
  });

  it("never raises the per-file ceiling when the slowest file grows", () => {
    expect(ratchetCeiling({ ceiling: 120, files: { "src/a.test.mjs": 200 } }).ceiling).toBe(120);
  });

  it("names a tier over its ceiling with the files that grew most, and nothing for a table without tiers", () => {
    const files = { "src/a.test.mjs": 30, "src/b.test.mjs": 30, "web/c.test.mjs": 5 };
    const table = {
      ceiling: 120,
      files,
      tiers: { "core:unit": { ceiling: 80 }, "web:unit": { ceiling: 50 } },
    };
    const times = { "src/a.test.mjs": 31, "src/b.test.mjs": 70, "web/c.test.mjs": 40 };
    expect(tierBreaches(table, MAP, times)).toEqual([
      {
        tier: "core:unit",
        total: 101,
        ceiling: 80,
        grew: [
          { file: "src/b.test.mjs", seconds: 70, by: 40 },
          { file: "src/a.test.mjs", seconds: 31, by: 1 },
        ],
      },
    ]);
    expect(tierBreaches({ ceiling: 120, files }, MAP, times)).toEqual([]);
  });

  it("refresh ratchets the tiers through the injected vitest list, and --check on a tier over its ceiling warns, exits 0 and writes nothing", () => {
    const table = {
      ceiling: 120,
      files: { "src/a.test.mjs": 10, "src/b.test.mjs": 10 },
      tiers: { "core:unit": { ceiling: 100 } },
    };
    const root = repo(["src/a.test.mjs", "src/b.test.mjs"], table);
    const list = (/** @type {string} */ dir) => ({
      ok: true,
      out: JSON.stringify(
        ["src/a.test.mjs", "src/b.test.mjs"].map((p) => ({ file: join(dir, p), projectName: "core:unit" })),
      ),
    });
    const fast = testTempDir("test-times-from-");
    put(fast, { "reports/vitest-1.json": vitestReport({ "src/a.test.mjs": 20 }) });
    const ok = machine(root, []);
    expect(main(["refresh", "--from", fast], { ...ok.deps, vitest: () => list(root) })).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "ci/test-times.json"), "utf8")).tiers).toEqual({
      "core:unit": { ceiling: Math.ceil(30 * (1 + TIER_MARGIN)) },
    });

    const before = readFileSync(join(root, "ci/test-times.json"), "utf8");
    const slow = testTempDir("test-times-from-");
    put(slow, { "reports/vitest-1.json": vitestReport({ "src/b.test.mjs": 90 }) });
    const over = machine(root, []);
    expect(main(["refresh", "--from", slow, "--check"], { ...over.deps, vitest: () => list(root) })).toBe(0);
    expect(over.lines.join("\n")).toContain("src/b.test.mjs");
    expect(readFileSync(join(root, "ci/test-times.json"), "utf8")).toBe(before);
  });
});

describe("a run's speed", () => {
  const paths = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => `src/t${i}.test.mjs`);
  /** N files of 20 s in a tier with CEILING; `ran` is a run of them SPEED times slower. */
  const world = (/** @type {number} */ n, /** @type {number} */ ceiling) => {
    const files = Object.fromEntries(paths(n).map((p) => [p, 20]));
    return {
      table: { ceiling: 120, tiers: { "core:unit": { ceiling } }, files },
      map: Object.fromEntries(paths(n).map((p) => [p, "core:unit"])),
      ran: (/** @type {number} */ speed) =>
        Object.fromEntries(paths(n).map((p) => [p, Math.round(200 * speed) / 10])),
    };
  };
  const N = SPEED_FILES;
  const [first] = paths(1);

  it("reads a run 1.1x slower in every file as no growth: over only when the total at the table's speed is", () => {
    const under = world(N, 20 * N);
    expect(tierBreaches(under.table, under.map, under.ran(1.1))).toEqual([]);
    const over = world(N, 20 * N - 1);
    expect(tierBreaches(over.table, over.map, over.ran(1.1))).toEqual([
      { tier: "core:unit", total: 20 * N, ceiling: 20 * N - 1, speed: expect.closeTo(1.1), grew: [] },
    ]);
  });

  it("names only the file that doubled in a run 1.1x slower", () => {
    const w = world(N, 20 * N);
    const [breach] = tierBreaches(w.table, w.map, { ...w.ran(1.1), [first]: 44 });
    expect(breach.grew).toEqual([{ file: first, seconds: 40, by: 20 }]);
  });

  it("reads a run 0.7x the table in every file as no growth, even with the table's own total over the ceiling (RISA-3999)", () => {
    const w = world(N, 20 * N - 1);
    expect(tierBreaches(w.table, w.map, w.ran(0.7))).toEqual([]);
  });

  it("names only the file that tripled in a run 1.5x slower (RISA-3999)", () => {
    const w = world(N, 20 * N);
    expect(tierBreaches(w.table, w.map, { ...w.ran(1.5), [first]: 90 })).toEqual([
      {
        tier: "core:unit",
        total: 20 * N + 40,
        ceiling: 20 * N,
        speed: expect.closeTo(1.5),
        grew: [{ file: first, seconds: 60, by: 40 }],
      },
    ]);
  });

  it("compares a run as it is when it shares too few files with the table", () => {
    const w = world(N - 1, 20 * (N - 1));
    const [breach] = tierBreaches(w.table, w.map, { ...w.ran(1.1), [first]: 44 });
    expect(breach.total).toBe(22 * N);
    expect(breach).not.toHaveProperty("speed");
  });

  /** Refreshes a fresh repo of W's table from W's run at SPEED: the table written and the lines. */
  const refreshAt = (/** @type {ReturnType<typeof world>} */ w, /** @type {number} */ speed) => {
    const root = repo(paths(N), w.table);
    const dir = testTempDir("test-times-from-");
    put(dir, { "reports/vitest-1.json": vitestReport(w.ran(speed)) });
    const m = machine(root, []);
    expect(main(["refresh", "--from", dir], { ...m.deps, vitest: lists(root, paths(N)) })).toBe(0);
    return {
      table: JSON.parse(readFileSync(join(root, "ci/test-times.json"), "utf8")),
      lines: m.lines.join("\n"),
    };
  };

  it("a refresh from a run 0.7x the table in every file lowers those rows and the tier's ceiling (RISA-4004)", () => {
    const w = { ...world(N, 20 * N), table: { ...world(N, 20 * N).table, ceiling: 25 } };
    const fast = refreshAt(w, 0.7);
    expect(fast.table.files).toEqual(Object.fromEntries(paths(N).map((p) => [p, 14])));
    expect(fast.table.tiers).toEqual({ "core:unit": { ceiling: Math.ceil(14 * N * (1 + TIER_MARGIN)) } });
    expect(fast.table.ceiling).toBe(Math.ceil(14 * (1 + TIER_MARGIN)));
    expect(fast.lines).toContain("0.70x");
  });

  it("a refresh from a run 1.5x slower in every file moves no row and no ceiling", () => {
    const w = { ...world(N, 20 * N), table: { ...world(N, 20 * N).table, ceiling: 25 } };
    const slow = refreshAt(w, 1.5);
    expect(slow.table).toEqual(w.table);
    expect(slow.lines).toContain("1.50x");
  });
});

describe("a tier with no speed of its own", () => {
  const paths = Array.from({ length: 20 }, (_, i) => `src/t${i}.test.mjs`);
  const table = {
    ceiling: 120,
    tiers: { "core:unit": { ceiling: 10 } },
    files: Object.fromEntries(paths.map((p) => [p, 0.5])),
  };
  /** Every file 0.1 or 0.2 s over its row: 13 s in all, as a slow runner gives. */
  const noisy = Object.fromEntries(paths.map((p, i) => [p, i % 2 ? 0.6 : 0.7]));
  const extra = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/new${i}.test.mjs`, 0.2]));
  const [first] = paths;

  /** Refreshes TABLE's repo from a run of TIMES: the printed lines and the table written. */
  const refresh = (/** @type {Record<string, number>} */ times, /** @type {any} */ from = table) => {
    const all = [...new Set([...paths, ...Object.keys(times)])];
    const root = repo(all, from);
    const dir = testTempDir("test-times-from-");
    put(dir, { "reports/vitest-1.json": vitestReport(times) });
    const m = machine(root, []);
    const vitest = () => ({
      ok: true,
      out: JSON.stringify(all.map((p) => ({ file: join(root, p), projectName: "core:unit" }))),
    });
    expect(main(["refresh", "--from", dir], { ...m.deps, vitest })).toBe(0);
    return {
      lines: m.lines.join("\n"),
      table: JSON.parse(readFileSync(join(root, "ci/test-times.json"), "utf8")),
    };
  };

  it("is no breach when each file is off by tenths, its line saying why, and no run moves its rows or ceiling", () => {
    const slow = refresh(noisy);
    expect(slow.lines).toMatch(/^tier core:unit: 13s of a 10s ceiling \(.*no breach: 10s/m);
    expect(slow.lines).not.toContain("warning");
    const fast = refresh(Object.fromEntries(paths.map((p) => [p, 0.2])));
    for (const r of [slow, fast]) {
      expect(r.table.files).toEqual(table.files);
      expect(r.table.tiers).toEqual(table.tiers);
    }
  });

  it("is no breach when the rows alone sum over the ceiling but the run is over it only on noise; a run at those rows is one (RISA-6351)", () => {
    const high = { ...table, files: Object.fromEntries(paths.map((p) => [p, 0.8])) };
    /** Three files 0.8 s over their rows, the rest under: 11.6 s as run, 9.2 s without that noise. */
    const ran = Object.fromEntries(paths.map((p, i) => [p, i < 3 ? 1.6 : 0.4]));
    const map = Object.fromEntries(paths.map((p) => [p, "core:unit"]));
    expect(tierBreaches(high, map, ran)).toEqual([]);
    expect(refresh(ran, high).lines).not.toContain("warning");
    const atRows = Object.fromEntries(paths.map((p) => [p, 0.8]));
    expect(tierBreaches(high, map, atRows)).toMatchObject([{ tier: "core:unit", total: 16 }]);
  });

  it("is a breach when one file grew by 3 s, naming it first", () => {
    const { lines } = refresh({ ...noisy, [first]: 3.5 });
    expect(lines).toMatch(
      /warning: tier core:unit over its 10s ceiling at 15\.8s; grew most:\n {2}\+3s .*t0\.test/,
    );
  });

  it("is a breach when many small files are new, and still once the table has their rows", () => {
    const added = refresh({ ...noisy, ...extra });
    expect(added.lines).toContain("warning: tier core:unit over its 10s ceiling at 15.4s");
    const later = refresh({ ...noisy, ...extra }, added.table);
    expect(later.lines).toContain("warning: tier core:unit over its 10s ceiling at 15.4s");
  });
});
