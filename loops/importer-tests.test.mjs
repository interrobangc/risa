import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { importerTests } from "./importer-tests.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const CLI = join(import.meta.dirname, "importer-tests.mjs");

const TESTS = [
  { file: "loops/dispatch.test.mjs", text: 'import { tick } from "./dispatch.mjs";\n' },
  { file: "loops/dispatch/tick.test.mjs", text: 'import { tick } from "./tick.ts";\n' },
  { file: "loops/x.test.mjs", text: 'import { x } from "./x.mjs";\n' },
  { file: "loops/y.test.mjs", text: 'import { y } from "../loops.mjs";\n' },
  { file: "loops/dispatch/x.test.mjs", text: 'import { z } from "./z.ts";\n' },
];

describe("importerTests", () => {
  it("takes a change in a folder as a change to the module named like the folder", () => {
    expect(importerTests(["loops/dispatch/tick.ts"], TESTS)).toEqual([
      "loops/dispatch.test.mjs",
      "loops/dispatch/tick.test.mjs",
    ]);
  });

  it("gives a changed test nothing by the folder rule", () => {
    expect(importerTests(["loops/dispatch/x.test.mjs"], TESTS)).toEqual([]);
  });

  it("reads no folder rule for a file one folder down", () => {
    expect(importerTests(["loops/x.mjs"], TESTS)).toEqual(["loops/x.test.mjs"]);
  });

  it("never names a changed test in its own result", () => {
    expect(importerTests(["loops/dispatch/tick.ts", "loops/dispatch/tick.test.mjs"], TESTS)).toEqual([
      "loops/dispatch.test.mjs",
    ]);
  });
});

describe("the CLI", () => {
  it("prints the test importing the module named like a changed file's folder", () => {
    const repo = testTempDir("importer-tests-");
    mkdirSync(join(repo, "loops/dispatch"), { recursive: true });
    writeFileSync(join(repo, "loops/dispatch.mjs"), "export const tick = 1;\n");
    writeFileSync(join(repo, "loops/dispatch/tick.ts"), "export const t = 1;\n");
    writeFileSync(join(repo, "loops/dispatch.test.mjs"), 'import { tick } from "./dispatch.mjs";\n');
    writeFileSync(join(repo, "loops/other.test.mjs"), 'import { o } from "./other.mjs";\n');
    expect(runGroup("git", ["-C", repo, "init", "-q"], { limit: 30 }).status).toBe(0);
    expect(runGroup("git", ["-C", repo, "add", "-A"], { limit: 30 }).status).toBe(0);
    const r = runGroup(process.execPath, [CLI, "--repo", repo], {
      input: "loops/dispatch/tick.ts\n",
      encoding: "utf8",
      limit: 30,
    });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("loops/dispatch.test.mjs");
  });
});
