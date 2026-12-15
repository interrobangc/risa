// The per-file test time table's refresh (ci/test-times.mjs refresh and missing): CI's
// Vitest reports become per-file seconds merged into the table, from fictional reports and
// gh output passed through an injected runner.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { testTempDir } from "../loops/test-support/test-temp.mjs";
import { SINCE, STATIC, lists, machine, put, repo, shards, vitestReport } from "./test-times-fixture.mjs";
import { main, mergeTimes, overCeiling, readReports } from "./test-times.mjs";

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

describe("missing", () => {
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
