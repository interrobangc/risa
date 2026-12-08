// The core's copy of the lists parser: the quarantine, with the project's backlog
// ids, and the fixture project's list (paths.quarantine) through it; the configured
// project's own list is the project-data check's (project-check.mjs).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { backlogIds, loadConfig } from "../loops/config.mjs";
import { isQuarantined, namesTest, parseQuarantine, staleQuarantine } from "./ci-lists.mjs";

const FIXTURE_PROJECT = fileURLToPath(new URL("../loops/fixture-project/risa.json", import.meta.url));
const id = backlogIds().id(1);
const entry = { file: "a/b.test.ts", name: "suite breaks", item: id };

describe("the quarantine", () => {
  it("reads tab-separated lines and refuses a broken one", () => {
    expect(parseQuarantine(`# header\n\na/b.test.ts\tsuite breaks\t${id}\n`)).toEqual([entry]);
    expect(() => parseQuarantine("a/b.test.ts\tno item")).toThrow(/needs/);
    expect(() => parseQuarantine("a/b.test.ts\tname\tnot-an-item")).toThrow(/needs/);
  });

  it("takes the items' ids from the project's prefix", () => {
    const ids = backlogIds({ backlog: { idPrefix: "RISA" } });
    expect(parseQuarantine("a.test.ts\tname\tRISA-7", ids)).toEqual([
      { file: "a.test.ts", name: "name", item: "RISA-7" },
    ]);
    expect(() => parseQuarantine("a.test.ts\tname\tB-7", ids)).toThrow(/<RISA-n>/);
    expect(() => parseQuarantine("a.test.ts\tname\trisa-7", ids)).toThrow(/needs/);
  });

  it("matches a test by file and full name, from a relative or absolute path", () => {
    expect(isQuarantined([entry], "a/b.test.ts", "suite breaks")).toBe(true);
    expect(isQuarantined([entry], "/repo/a/b.test.ts", "suite breaks")).toBe(true);
    expect(isQuarantined([entry], "/repo/xa/b.test.ts", "suite breaks")).toBe(false);
    expect(isQuarantined([entry], "a/b.test.ts", "suite other")).toBe(false);
  });

  it("reads the fixture project's list", () => {
    const { root, config } = loadConfig({ path: FIXTURE_PROJECT });
    const text = readFileSync(join(root, config.paths.quarantine), "utf8");
    expect(() => parseQuarantine(text)).not.toThrow();
  });
});

// RISA-2702: the stale-entry check, which CI's filing runs on an entry before listing it.
describe("the stale-entry check", () => {
  const source = `describe("suite", () => {
  it("breaks", () => {});
  it.each([["a", 1]])("counts %s to $n", () => {});
  test(\`waits \${"long"}\`, () => {});
});
describe.each(["a"] as const)("table %s", () => {
  it("holds", () => {});
});
`;

  it("builds a name from the file's titles, placeholders and an as-const table's title matching any text", () => {
    expect(namesTest("suite breaks", source)).toBe(true);
    expect(namesTest("suite counts a to 1", source)).toBe(true);
    expect(namesTest("suite waits a while", source)).toBe(true);
    expect(namesTest("table b holds", source)).toBe(true);
    expect(namesTest("suite mends", source)).toBe(false);
    expect(namesTest("suite", "no tests here")).toBe(false);
  });

  it("matches a test under a suite it can't read: a variable title, a called modifier", () => {
    const flavors = `describe("every pack", () => {
  for (const flavor of FLAVORS)
    describe(flavor, () => {
      it("has an address, and every role a pool of single-word names no other role holds", () => {});
    });
});`;
    const name =
      "every pack starfleet has an address, and every role a pool of single-word names no other role holds";
    expect(namesTest(name, flavors)).toBe(true);
    const hub = `describe.skipIf(inCi)('openPgliteHub', () => {
  it.concurrent('serves a query', () => {});
});`;
    expect(namesTest("openPgliteHub serves a query", hub)).toBe(true);
    expect(namesTest("openPgliteHub mends", hub)).toBe(false);
    expect(namesTest("anything at all", "it(name, () => {});")).toBe(true);
  });

  it("flags an entry whose file is gone or names no such test, and not a good one", () => {
    const read = (/** @type {string} */ f) => (f === "a/b.test.ts" ? source : null);
    const good = { file: "a/b.test.ts", name: "suite breaks" };
    const renamed = { file: "a/b.test.ts", name: "suite renamed" };
    const gone = { file: "a/gone.test.ts", name: "suite breaks" };
    expect(staleQuarantine([good, renamed, gone], read)).toEqual([renamed, gone]);
  });
});
