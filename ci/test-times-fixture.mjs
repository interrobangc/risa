// The fictional CI world the test-times tests share (ci/test-times.mjs): Vitest reports,
// a repo with its table, and a fake gh and git answering run list, view and download.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { testTempDir } from "../loops/test-support/test-temp.mjs";

const CHECKOUT = "/home/runner/work/sample/sample";
export const SINCE = "a".repeat(40);

/** A Vitest JSON report of FILES ({ path: seconds }) under CHECKOUT. */
export const vitestReport = (/** @type {Record<string, number>} */ files) => ({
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
export function put(/** @type {string} */ dir, /** @type {Record<string, any>} */ files) {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), typeof body === "string" ? body : JSON.stringify(body));
  }
}

/** A fictional repo holding the test files PATHS, with its table. */
export function repo(/** @type {string[]} */ paths, /** @type {any} */ table) {
  const root = testTempDir("test-times-repo-");
  put(root, Object.fromEntries(paths.map((p) => [p, "// test\n"])));
  if (table) put(root, { "ci/test-times.json": `${JSON.stringify(table, null, 2)}\n` });
  return root;
}

/**
 * A fake gh and git: RUNS (newest first, each { id, head, jobs, artifacts }) answer
 * run list, run view and run download; HEADS holds the commits containing SINCE.
 */
export function machine(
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
export const shards = (/** @type {number} */ n, conclusion = "success", start = 0, end = 300) =>
  Array.from({ length: n }, (_, i) => ({
    name: `test (${i + 1})`,
    status: "completed",
    conclusion,
    startedAt: new Date(Date.UTC(2030, 0, 1, 0, 0, start + i)).toISOString(),
    completedAt: new Date(Date.UTC(2030, 0, 1, 0, 0, end - i)).toISOString(),
  }));
export const STATIC = { name: "static", status: "completed", conclusion: "success" };

/** A vitest runner listing PATHS under ROOT, all in core:unit (the file-to-tier map). */
export const lists = (/** @type {string} */ root, /** @type {string[]} */ paths) => () => ({
  ok: true,
  out: JSON.stringify(paths.map((p) => ({ file: join(root, p), projectName: "core:unit" }))),
});
