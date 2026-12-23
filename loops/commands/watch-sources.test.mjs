// What the watch is handed (watch-sources.ts): the usual time of a slice, on fictional logs.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readData, usualTime } from "../cost/metrics.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { watchSources } from "./watch-sources.ts";

it("a slice's usual time is the run log's alone: the same with a check log of a failed and a passed check", () => {
  const loops = join(testTempDir("watch-usual-"), ".loops");
  mkdirSync(loops);
  const runLog = join(loops, "run.jsonl");
  const checkLog = join(loops, "checks.log");
  const event = (/** @type {string} */ time, /** @type {string} */ kind, /** @type {number} */ n) =>
    JSON.stringify({ time, kind, topic: "shelf", name: `shelf-${n}`, branch: `slice/shelf/${n}` });
  writeFileSync(
    runLog,
    [
      event("2026-12-01T10:00:00Z", "slice-start", 1),
      event("2026-12-01T11:00:00Z", "slice-end", 1),
      event("2026-12-01T12:00:00Z", "slice-start", 2),
      event("2026-12-01T12:20:00Z", "slice-end", 2),
    ].join("\n"),
  );
  const check = (/** @type {number} */ exit) =>
    ["2026-12-01T10:30:00Z", "shelf-1", "slice/shelf/1", "quick", "why", 90, 1, 1, exit].join("\t");
  writeFileSync(checkLog, `${check(1)}\n${check(0)}\n`);

  const data = readData({ runLog, checkLog });
  expect(data.checks.map((c) => c.exit)).toEqual([1, 0]);
  const usual = watchSources.usual({ env: { RISA_RUN_LOG: runLog, RISA_CHECK_LOG: checkLog }, loops });
  expect(usual).toEqual(usualTime(data, { kind: "slice", branchKind: "slice" }));
  expect(usual).toMatchObject({ samples: 2, slowestSeconds: 3600 });
});
