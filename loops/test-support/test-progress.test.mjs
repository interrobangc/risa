import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "./test-temp.mjs";
import ProgressReporter from "./test-progress.mjs";

const reporter = (options = {}) => {
  const lines = [];
  let t = 0;
  const r = new ProgressReporter({
    now: () => t,
    write: (l) => lines.push(l),
    tty: false,
    record: "",
    ...options,
  });
  return { r, lines, at: (ms) => (t = ms) };
};

describe("ProgressReporter", () => {
  it("prints a line as a file ends, at most once a minute", () => {
    const { r, lines, at } = reporter();
    r.onTestRunStart([1, 2, 3, 4]);
    at(30_000);
    r.onTestModuleEnd();
    expect(lines).toEqual([]);
    at(61_000);
    r.onTestModuleEnd();
    at(90_000);
    r.onTestModuleEnd();
    expect(lines).toEqual(["Vitest: 2 of 4 test files done after 1m01s.\n"]);
    at(125_000);
    r.onTestModuleEnd();
    expect(lines.at(-1)).toBe("Vitest: 4 of 4 test files done after 2m05s.\n");
  });

  it("says nothing while no file ends, so a hang is still silence", () => {
    const { r, lines, at } = reporter();
    r.onTestRunStart([1, 2]);
    at(900_000);
    expect(lines).toEqual([]);
  });

  it("says nothing on a terminal", () => {
    const { r, lines, at } = reporter({ tty: true });
    r.onTestRunStart([1]);
    at(120_000);
    r.onTestModuleEnd();
    expect(lines).toEqual([]);
  });

  it("records each ended test file with a record to write (RISA_UNIT_RAN, RISA-4471)", () => {
    const record = join(tempDir("progress-record-"), "unit-ran");
    const { r } = reporter({ record });
    r.onTestRunStart([1, 2]);
    r.onTestModuleEnd({ moduleId: "/repo/loops/a.test.mjs" });
    r.onTestModuleEnd({ moduleId: "/repo/loops/b.test.mjs" });
    expect(readFileSync(record, "utf8")).toBe("/repo/loops/a.test.mjs\n/repo/loops/b.test.mjs\n");
  });
});
