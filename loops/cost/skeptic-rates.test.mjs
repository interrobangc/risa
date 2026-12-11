// The review rates (skeptic-rates.mjs) over fictional skeptic records, and risa
// metrics printing them from a record folder.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { skepticRates } from "./skeptic-rates.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const METRICS = fileURLToPath(new URL("./metrics.mjs", import.meta.url));

const plan = (topic, pass, at = "2026-12-07T10:00:00Z") => ({ kind: "plan", verdict: "go", topic, pass, at });
const override = (at) => ({ kind: "code", verdict: "override", topic: "t", round: null, at });

/** Ten plan topics, the first N of them with a pass-2 record. */
const tenTopics = (n) =>
  Array.from({ length: 10 }, (_, i) => [
    plan(`topic-${i}`, 1),
    ...(i < n ? [plan(`topic-${i}`, 2, "2026-12-08T10:00:00Z")] : []),
  ]).flat();

describe("skepticRates", () => {
  it("two topics in ten with a second pass: a rate of 0.2 and the alarm", () => {
    const r = skepticRates(tenTopics(2));
    expect([r.planTopics, r.secondPass, r.rate, r.alarm]).toEqual([10, 2, 0.2, true]);
  });

  it("one in ten raises no alarm", () => {
    const r = skepticRates(tenTopics(1));
    expect([r.rate, r.alarm]).toEqual([0.1, false]);
  });

  it("overrides a week apart fall in two weeks", () => {
    const r = skepticRates([override("2026-12-07T09:00:00Z"), override("2026-12-14T09:00:00Z")]);
    expect(Object.values(r.overridesByWeek)).toEqual([1, 1]);
  });

  it("leaves out records before since", () => {
    const r = skepticRates([
      plan("old", 1, "2026-12-01T10:00:00Z"),
      plan("old", 2, "2026-12-02T10:00:00Z"),
      override("2026-12-01T10:00:00Z"),
      plan("new", 1, "2026-12-07T10:00:00Z"),
    ]);
    expect([r.planTopics, r.secondPass, Object.keys(r.overridesByWeek).length]).toEqual([1, 0, 0]);
  });
});

describe("metrics --skeptic-dir", () => {
  it("prints the Reviews block from the folder's records", () => {
    const dir = testTempDir("skeptic-rates");
    tenTopics(2).forEach((r, i) =>
      writeFileSync(join(dir, `s${i + 1}.json`), JSON.stringify({ id: `s${i + 1}`, ...r })),
    );
    const empty = join(dir, "none.log");
    const r = runGroup(
      process.execPath,
      [METRICS, "--run-log", empty, "--check-log", empty, "--flake-log", empty, "--skeptic-dir", dir],
      {
        encoding: "utf8",
        env: { ...process.env, RISA_RUN_LOG: "", RISA_CHECK_LOG: "", RISA_BROWSER_FLAKES: "" },
      },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/plan second pass: 2 of 10 topics/);
    expect(r.stdout).toMatch(/ALARM/);
  });
});
