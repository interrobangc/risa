// The affected tests that fill a capped slice check's places left (RISA-3746): which, and how
// many. check-hook-cap.test.mjs proves the hook hands them the cap's places and the bound.
import { describe, expect, it } from "vitest";
import { fillTests } from "./fill-tests.ts";

// direct imports core.mjs; able and cheap reach it through one module, deep through two.
const importing = (/** @type {string} */ file, /** @type {string} */ from) => ({
  file: `src/${file}`,
  text: `import { core } from "./${from}";\n`,
});
const SOURCES = {
  tests: [
    importing("direct.test.mjs", "core.mjs"),
    importing("cheap.test.mjs", "one.mjs"),
    importing("able.test.mjs", "one.mjs"),
    importing("deep.test.mjs", "two.mjs"),
    { file: "src/z.test.mjs", text: "// core.mjs, mentioned only\n" },
  ],
  modules: [importing("one.mjs", "core.mjs"), importing("two.mjs", "one.mjs")],
};
const [ABLE, CHEAP, DEEP, Z] = ["able", "cheap", "deep", "z"].map((n) => `src/${n}.test.mjs`);
const REST = [ABLE, CHEAP, DEEP, Z];
const seconds = { [ABLE]: 9, [CHEAP]: 5, [DEEP]: 1 };
const fill = (/** @type {{ cap?: number, bound?: number, room: number }} */ limits) =>
  fillTests(["src/core.mjs"], REST, SOURCES, { cap: 40, bound: 12, seconds, ...limits });

describe("fillTests", () => {
  it("fills the places left with the nearest the change, then the cheapest", () => {
    expect(fill({ room: 1 })).toEqual([CHEAP]);
    expect(fill({ room: 2 })).toEqual([ABLE, CHEAP]);
    expect(fill({ room: 3 })).toEqual([ABLE, CHEAP, DEEP]);
  });

  it("offers no test that no import chain reaches", () => {
    expect(fill({ room: 4 })).not.toContain(Z);
  });

  it("offers only what a changed file's direct importers leave of the bound", () => {
    expect(fill({ room: 2, bound: 2 })).toEqual([CHEAP]);
    expect(fill({ room: 2, bound: 1 })).toEqual([]);
  });

  it("offers none of a module whose direct importers alone pass the cap (RISA-1576)", () => {
    expect(fill({ room: 2, cap: 0 })).toEqual([]);
  });
});
