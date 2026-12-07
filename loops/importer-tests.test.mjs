import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cappedImporters, importerTests } from "./importer-tests.mjs";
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

// A hub with its own test and five more importing it, and a module two tests import.
const HUB = [
  { file: "src/hub.test.mjs", text: 'import { h } from "./hub.mjs";\n' },
  ...["a", "b", "c", "d", "e"].map((n) => ({
    file: `src/${n}.test.mjs`,
    text: 'import { h } from "./hub.mjs";\n',
  })),
  ...["f", "g"].map((n) => ({ file: `src/${n}.test.mjs`, text: 'import { f } from "./few.mjs";\n' })),
];
const SECONDS = {
  "src/hub.test.mjs": 90,
  "src/a.test.mjs": 50,
  "src/b.test.mjs": 1,
  "src/c.test.mjs": 40,
  "src/d.test.mjs": 2,
};

describe("cappedImporters past the bound (RISA-2597)", () => {
  it("keeps a widely imported module's own test and the cheapest importers up to the bound, naming the rest", () => {
    expect(cappedImporters(["src/hub.mjs"], HUB, 40, 3, SECONDS)).toEqual({
      tests: ["src/b.test.mjs", "src/d.test.mjs", "src/hub.test.mjs"],
      dropped: 0,
      skipped: ["src/a.test.mjs", "src/c.test.mjs", "src/e.test.mjs"],
    });
  });

  it("selects as before for a module within the bound, beside a bounded one", () => {
    const r = cappedImporters(["src/few.mjs", "src/hub.mjs"], HUB, 40, 3, SECONDS);
    expect(r.tests).toEqual(expect.arrayContaining(["src/f.test.mjs", "src/g.test.mjs"]));
    expect(r.tests).toHaveLength(5);
  });

  it("leaves a pure move's new path whole", () => {
    expect(cappedImporters(["src/hub.mjs"], HUB, 40, 3, SECONDS, ["src/hub.mjs"])).toEqual({
      tests: [
        "src/a.test.mjs",
        "src/b.test.mjs",
        "src/c.test.mjs",
        "src/d.test.mjs",
        "src/e.test.mjs",
        "src/hub.test.mjs",
      ],
      dropped: 0,
      skipped: [],
    });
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

  it("bounds by the repo's test times and lists a pure move's new path (RISA-2597)", () => {
    const repo = testTempDir("importer-tests-");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(join(repo, "ci"), { recursive: true });
    writeFileSync(join(repo, "ci/test-times.json"), JSON.stringify({ files: SECONDS }));
    writeFileSync(join(repo, "src/hub.mjs"), "export const h = 1;\n");
    for (const t of HUB) writeFileSync(join(repo, t.file), t.text);
    const git = (/** @type {string[]} */ ...a) =>
      expect(runGroup("git", ["-C", repo, ...a], { limit: 30 }).status).toBe(0);
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
    const run = (/** @type {string[]} */ args, /** @type {string} */ input) =>
      runGroup(process.execPath, [CLI, "--repo", repo, ...args], { input, encoding: "utf8", limit: 30 });
    const bounded = run(
      ["--cap", "40", "--bound", "3", "--named", "src/a.test.mjs src/hub.test.mjs"],
      "src/hub.mjs\n",
    );
    expect(bounded.status).toBe(0);
    expect(bounded.stdout.split("\n").slice(0, 5)).toEqual([
      "src/b.test.mjs src/d.test.mjs src/hub.test.mjs",
      "0",
      "src/a.test.mjs src/c.test.mjs src/e.test.mjs",
      "src/a.test.mjs src/hub.test.mjs",
      "",
    ]);
    git("checkout", "-qb", "move");
    git("mv", "src/hub.mjs", "src/core.mjs");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "move");
    const targets = run(["--moves", "main", "--targets"], "src/core.mjs\nsrc/hub.mjs\n");
    expect(targets.stdout.trim()).toBe("src/core.mjs");
  });
});
