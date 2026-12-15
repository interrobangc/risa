// The per-file test time table (ci/test-times.mjs): CI's Vitest reports become per-file
// seconds, merged into the table, and the walls of the test job, all from fictional
// reports and gh output passed through an injected runner.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { testTempDir } from "../loops/test-support/test-temp.mjs";
import {
  SPEED_FILES,
  TIER_MARGIN,
  main,
  mergeTimes,
  overCeiling,
  ratchet,
  ratchetCeiling,
  readReports,
  readTierMap,
  tierBreaches,
  tierMap,
  tierTotals,
  vitestIn,
} from "./test-times.mjs";

const CHECKOUT = "/home/runner/work/sample/sample";
const SINCE = "a".repeat(40);

/** A Vitest JSON report of FILES ({ path: seconds }) under CHECKOUT. */
const vitestReport = (/** @type {Record<string, number>} */ files) => ({
  numTotalTests: 1,
  testResults: Object.entries(files).map(([path, s], i) => ({
    name: `${CHECKOUT}/${path}`,
    startTime: 1_000_000 + i,
    endTime: 1_000_000 + i + s * 1000,
    status: "passed",
    assertionResults: [],
  })),
});

/** Writes FILES under DIR (path: JSON value or text). */
function put(/** @type {string} */ dir, /** @type {Record<string, any>} */ files) {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), typeof body === "string" ? body : JSON.stringify(body));
  }
}

/** A fictional repo holding the test files PATHS, with its table. */
function repo(/** @type {string[]} */ paths, /** @type {any} */ table) {
  const root = testTempDir("test-times-repo-");
  put(root, Object.fromEntries(paths.map((p) => [p, "// test\n"])));
  if (table) put(root, { "ci/test-times.json": `${JSON.stringify(table, null, 2)}\n` });
  return root;
}

/**
 * A fake gh and git: RUNS (newest first, each { id, head, jobs, artifacts }) answer
 * run list, run view and run download; HEADS holds the commits containing SINCE.
 */
function machine(
  /** @type {string} */ root,
  /** @type {{ id: number, head: string, jobs: any[], artifacts?: Record<string, any> }[]} */ runs,
  heads = new Set(runs.map((r) => r.head)),
) {
  /** @type {string[]} */
  const lines = [];
  /** @type {string[][]} */
  const calls = [];
  return {
    lines,
    calls,
    deps: {
      root,
      log: (/** @type {string} */ line) => lines.push(line),
      git: (/** @type {string[]} */ args) => {
        calls.push(["git", ...args]);
        if (args[0] === "cat-file") return { ok: true, out: "" };
        if (args[0] === "merge-base") return { ok: args[2] === SINCE && heads.has(args[3]), out: "" };
        return { ok: true, out: "" };
      },
      gh: (/** @type {string[]} */ args) => {
        calls.push(["gh", ...args]);
        if (args[1] === "list") {
          const list = runs.map((r, i) => ({
            databaseId: r.id,
            headSha: r.head,
            headBranch: `ci/unit/b${r.id}`,
            status: "completed",
            conclusion: "success",
            createdAt: `2030-01-01T00:${String(59 - i).padStart(2, "0")}:00Z`,
            workflowName: "CI",
          }));
          return { ok: true, out: JSON.stringify(list) };
        }
        const run = runs.find((r) => String(r.id) === args[2]);
        if (!run) return { ok: false, out: "" };
        if (args[1] === "view")
          return { ok: true, out: JSON.stringify({ jobs: run.jobs, headSha: run.head }) };
        if (args[1] === "download") {
          put(args[args.indexOf("--dir") + 1], run.artifacts ?? {});
          return { ok: true, out: "" };
        }
        return { ok: false, out: "" };
      },
    },
  };
}

/** Test jobs of N shards, each from START + its offset to END minus its offset (seconds). */
const shards = (/** @type {number} */ n, conclusion = "success", start = 0, end = 300) =>
  Array.from({ length: n }, (_, i) => ({
    name: `test (${i + 1})`,
    status: "completed",
    conclusion,
    startedAt: new Date(Date.UTC(2030, 0, 1, 0, 0, start + i)).toISOString(),
    completedAt: new Date(Date.UTC(2030, 0, 1, 0, 0, end - i)).toISOString(),
  }));
const STATIC = { name: "static", status: "completed", conclusion: "success" };

describe("readReports and mergeTimes", () => {
  it("reads two shards' reports into per-file seconds, repo-relative, skipping a reruns/ report", () => {
    const dir = testTempDir("test-times-reports-");
    put(dir, {
      "reports-1/reports/vitest-1.json": vitestReport({ "src/a.test.mjs": 12.34 }),
      "reports-2/reports/vitest-2.json": vitestReport({ "src/b.test.mjs": 3, "lib/c.test.mjs": 0.5 }),
      "reports-2/reruns/vitest-2.json": vitestReport({ "src/b.test.mjs": 99 }),
      "reports-static/static/static.log": "static checks exit code: 0\n",
    });
    expect(readReports(dir, "/elsewhere").times).toEqual({
      "src/a.test.mjs": 12.3,
      "src/b.test.mjs": 3,
      "lib/c.test.mjs": 0.5,
    });
  });

  it("keeps the newest time per file and drops a file no longer in the repo", () => {
    const table = {
      ceiling: 120,
      files: { "src/a.test.mjs": 10, "src/gone.test.mjs": 5, "src/b.test.mjs": 7 },
    };
    const merged = mergeTimes(table, { "src/a.test.mjs": 20 }, (p) => p !== "src/gone.test.mjs");
    expect(merged).toEqual({ ceiling: 120, files: { "src/a.test.mjs": 20, "src/b.test.mjs": 7 } });
    expect(overCeiling({ ceiling: 8, files: merged.files })).toEqual([["src/a.test.mjs", 20]]);
  });
});

describe("refresh", () => {
  it("writes the table, then warns and exits 0 when a file is over the ceiling", () => {
    const root = repo(["src/a.test.mjs", "src/b.test.mjs"], { ceiling: 120, files: { "src/b.test.mjs": 4 } });
    const dir = testTempDir("test-times-from-");
    put(dir, { "reports/vitest-1.json": vitestReport({ "src/a.test.mjs": 130 }) });
    const m = machine(root, []);
    expect(main(["refresh", "--from", dir], m.deps)).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "ci/test-times.json"), "utf8"))).toEqual({
      ceiling: 120,
      files: { "src/a.test.mjs": 130, "src/b.test.mjs": 4 },
    });
    expect(m.lines.join("\n")).toContain("src/a.test.mjs");
  });

  it("exits 1 on an unreadable report and leaves the table as it was", () => {
    const root = repo(["src/a.test.mjs"], { ceiling: 120, files: { "src/a.test.mjs": 4 } });
    const before = readFileSync(join(root, "ci/test-times.json"), "utf8");
    const dir = testTempDir("test-times-from-");
    put(dir, {
      "reports/vitest-1.json": vitestReport({ "src/a.test.mjs": 9 }),
      "reports/vitest-2.json": "{ not json",
    });
    expect(main(["refresh", "--from", dir], machine(root, []).deps)).toBe(1);
    expect(readFileSync(join(root, "ci/test-times.json"), "utf8")).toBe(before);
  });

  it("--check reports a file over the ceiling with exit 0 and leaves the table byte for byte", () => {
    const root = repo(["src/a.test.mjs"], { ceiling: 120, files: { "src/a.test.mjs": 4 } });
    const before = readFileSync(join(root, "ci/test-times.json"), "utf8");
    const dir = testTempDir("test-times-from-");
    put(dir, { "reports/vitest-1.json": vitestReport({ "src/a.test.mjs": 200 }) });
    const m = machine(root, []);
    expect(main(["refresh", "--from", dir, "--check"], m.deps)).toBe(0);
    expect(m.lines.join("\n")).toContain("200s  src/a.test.mjs");
    expect(m.lines).toContain("per-file ceiling: 120 → 120 s");
    expect(readFileSync(join(root, "ci/test-times.json"), "utf8")).toBe(before);
  });

  it("--run on a run with only reports-static exits 1 and leaves the table as it was", () => {
    const root = repo(["src/a.test.mjs"], { ceiling: 120, files: { "src/a.test.mjs": 4 } });
    const before = readFileSync(join(root, "ci/test-times.json"), "utf8");
    const m = machine(root, [
      {
        id: 7,
        head: "b".repeat(40),
        jobs: [STATIC, ...shards(2)],
        artifacts: { "reports-static/static/static.log": "ok\n" },
      },
    ]);
    expect(main(["refresh", "--run", "7"], m.deps)).toBe(1);
    expect(m.lines.join("\n")).toContain("run 7");
    expect(readFileSync(join(root, "ci/test-times.json"), "utf8")).toBe(before);
  });

  it("--run on a run whose test job was skipped exits 1 without downloading", () => {
    const root = repo(["src/a.test.mjs"], { ceiling: 120, files: {} });
    const m = machine(root, [{ id: 8, head: "c".repeat(40), jobs: [STATIC, ...shards(1, "skipped")] }]);
    expect(main(["refresh", "--run", "8"], m.deps)).toBe(1);
    expect(m.calls.some((c) => c[2] === "download")).toBe(false);
  });

  it("--latest picks the newest run with test reports, and with --since skips a newer run lacking that commit", () => {
    const root = repo(["src/a.test.mjs"], { ceiling: 120, files: {} });
    const run = (
      /** @type {number} */ id,
      /** @type {string} */ head,
      /** @type {number} */ s,
      jobs = shards(2),
    ) => ({
      id,
      head,
      jobs: [STATIC, ...jobs],
      artifacts: { "reports-1/reports/vitest-1.json": vitestReport({ "src/a.test.mjs": s }) },
    });
    const runs = [
      run(30, "d".repeat(40), 1, shards(2, "cancelled")),
      run(20, "e".repeat(40), 2),
      run(10, "f".repeat(40), 3),
    ];
    const latest = machine(root, runs);
    expect(main(["refresh", "--latest"], latest.deps)).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "ci/test-times.json"), "utf8")).files).toEqual({
      "src/a.test.mjs": 2,
    });

    const since = machine(root, runs, new Set(["f".repeat(40)]));
    expect(main(["refresh", "--latest", "--since", SINCE], since.deps)).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "ci/test-times.json"), "utf8")).files).toEqual({
      "src/a.test.mjs": 3,
    });
  });
});

describe("walls", () => {
  it("prints each run's test wall, skipping a skipped or cancelled test job, and exits 1 with fewer than n", () => {
    const root = repo([], null);
    const runs = [
      { id: 4, head: "1".repeat(40), jobs: [STATIC, ...shards(4, "success", 0, 200)] },
      { id: 3, head: "2".repeat(40), jobs: [STATIC, ...shards(4, "skipped")] },
      { id: 2, head: "3".repeat(40), jobs: [STATIC, ...shards(4, "cancelled")] },
      { id: 1, head: "4".repeat(40), jobs: [STATIC, ...shards(2, "failure", 10, 250)] },
    ];
    const two = machine(root, runs);
    expect(main(["walls", "--runs", "2"], two.deps)).toBe(0);
    expect(two.lines).toEqual([
      expect.stringMatching(/^run 4 .* 200s$/),
      expect.stringMatching(/^run 1 .* 240s$/),
    ]);

    const three = machine(root, runs);
    expect(main(["walls", "--runs", "3"], three.deps)).toBe(1);
    expect(three.lines).toHaveLength(3);
  });

  it("with --since counts only runs whose head contains the commit, fetching a missing head", () => {
    const root = repo([], null);
    const runs = [
      { id: 2, head: "5".repeat(40), jobs: shards(1) },
      { id: 1, head: "6".repeat(40), jobs: shards(1) },
    ];
    const m = machine(root, runs, new Set(["6".repeat(40)]));
    m.deps.git = ((git) => (/** @type {string[]} */ args) => {
      if (args[0] === "cat-file" && args[2].startsWith("5")) return { ok: false, out: "" };
      return git(args);
    })(m.deps.git);
    expect(main(["walls", "--runs", "1", "--since", SINCE], m.deps)).toBe(0);
    expect(m.lines).toEqual([expect.stringMatching(/^run 1 /)]);
    expect(m.calls).toContainEqual(["git", "fetch", "--quiet", "origin", "5".repeat(40)]);
  });

  it("with --since reads no run older than the commit, and says how to get runs", () => {
    const root = repo([], null);
    const old = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, head: "7".repeat(40), jobs: shards(1) }));
    // The fake's runs are created in 2030-01-01's first hour; the commit is made at :30.
    const committed = Date.UTC(2030, 0, 1, 0, 30) / 1000;
    const since = (/** @type {ReturnType<typeof machine>} */ m) => {
      const git = m.deps.git;
      m.deps.git = (args) => (args[0] === "log" ? { ok: true, out: `${committed}\n` } : git(args));
      return main(["walls", "--runs", "3", "--since", SINCE], m.deps);
    };
    // All 100 moved to the day before it.
    const stale = machine(root, old);
    stale.deps.gh = ((gh) => (/** @type {string[]} */ args) => {
      const r = gh(args);
      if (args[1] !== "list") return r;
      const list = JSON.parse(r.out).map((/** @type {any} */ x) => ({
        ...x,
        createdAt: "2029-12-31T00:00:00Z",
      }));
      return { ok: true, out: JSON.stringify(list) };
    })(stale.deps.gh);
    expect(since(stale)).toBe(1);
    expect(stale.calls.filter((c) => c[0] === "gh").map((c) => c[2])).toEqual(["list"]);
    expect(stale.calls.some((c) => c[1] === "fetch")).toBe(false);
    expect(stale.lines).toEqual([expect.stringContaining("risa ci run unit --ref main --wait")]);

    const fresh = machine(root, old.slice(0, 3));
    expect(since(fresh)).toBe(0);
    expect(fresh.lines).toEqual([
      expect.stringMatching(/^run 1 /),
      expect.stringMatching(/^run 2 /),
      expect.stringMatching(/^run 3 /),
    ]);
  });
});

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

  it("lowers no ceiling after a fast run, nor after the usual run that follows it", () => {
    const w = world(N, 20 * N * 10);
    const root = repo(paths(N), w.table);
    const vitest = () => ({
      ok: true,
      out: JSON.stringify(paths(N).map((p) => ({ file: join(root, p), projectName: "core:unit" }))),
    });
    const refresh = (/** @type {number} */ speed) => {
      const dir = testTempDir("test-times-from-");
      put(dir, { "reports/vitest-1.json": vitestReport(w.ran(speed)) });
      const m = machine(root, []);
      expect(main(["refresh", "--from", dir], { ...m.deps, vitest })).toBe(0);
      const { ceiling, tiers } = JSON.parse(readFileSync(join(root, "ci/test-times.json"), "utf8"));
      return { ceiling, tiers, lines: m.lines.join("\n") };
    };
    const usual = refresh(1);
    const fast = refresh(0.5);
    const after = refresh(1);
    expect(fast.lines).toContain("0.50x");
    for (const r of [fast, after]) {
      expect(r.tiers).toEqual(usual.tiers);
      expect(r.ceiling).toBe(usual.ceiling);
    }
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

describe("missing", () => {
  /** A vitest runner listing PATHS under ROOT, all in one tier. */
  const lists = (/** @type {string} */ root, /** @type {string[]} */ paths) => () => ({
    ok: true,
    out: JSON.stringify(paths.map((p) => ({ file: join(root, p), projectName: "core:unit" }))),
  });

  it("names a test file without a row and exits 0, names none when all have rows, and exits 1 on a failed list", () => {
    const root = repo(["src/a.test.mjs", "src/new.test.mjs"], {
      ceiling: 120,
      files: { "src/a.test.mjs": 1 },
    });
    const lacking = machine(root, []);
    const all = ["src/a.test.mjs", "src/new.test.mjs"];
    expect(main(["missing"], { ...lacking.deps, vitest: lists(root, all) })).toBe(0);
    expect(lacking.lines.join("\n")).toMatch(/warning: 1 test file\(s\).*src\/new\.test\.mjs/);

    const covered = machine(root, []);
    expect(main(["missing"], { ...covered.deps, vitest: lists(root, ["src/a.test.mjs"]) })).toBe(0);
    expect(covered.lines.join("\n")).not.toContain("warning");

    const broken = machine(root, []);
    expect(main(["missing"], { ...broken.deps, vitest: () => ({ ok: false, out: "" }) })).toBe(1);
  });
});

describe("refresh of a narrowed run", () => {
  it("changes only the listed file's seconds and adds an untimed file, leaving every other row", () => {
    const paths = ["src/a.test.mjs", "src/b.test.mjs", "src/new.test.mjs"];
    const root = repo(paths, { ceiling: 120, files: { "src/a.test.mjs": 10, "src/b.test.mjs": 20 } });
    const m = machine(root, [
      {
        id: 7,
        head: "c".repeat(40),
        jobs: [STATIC, ...shards(1)],
        artifacts: {
          "reports-1/vitest.json": vitestReport({
            "src/a.test.mjs": 11,
            "src/b.test.mjs": 99,
            "src/new.test.mjs": 3,
          }),
        },
      },
    ]);
    const git = m.deps.git;
    const deps = {
      ...m.deps,
      narrowedFile: ".ci-narrowed.json",
      git: (/** @type {string[]} */ args) =>
        args[0] === "show" && args[1] === `${"c".repeat(40)}:.ci-narrowed.json`
          ? { ok: true, out: JSON.stringify({ target: "d".repeat(40), files: ["src/a.test.mjs"] }) }
          : git(args),
    };
    expect(main(["refresh", "--run", "7"], deps)).toBe(0);
    expect(JSON.parse(readFileSync(join(root, "ci/test-times.json"), "utf8")).files).toEqual({
      "src/a.test.mjs": 11,
      "src/b.test.mjs": 20,
      "src/new.test.mjs": 3,
    });
    expect(m.lines).toContain("narrowed run: 2 file(s) refreshed");
  });
});
