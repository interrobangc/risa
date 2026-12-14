// The affected tests that fill a capped slice check's places left (RISA-3746): which, and how
// many. check-hook-cap.test.mjs proves the hook hands them the cap's places and the bound.
import { describe, expect, it } from "vitest";
import { changedOrder, fillTests, nearestOrder, nearestTests, onlySpecifiers } from "./fill-tests.ts";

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

describe("nearestTests (RISA-3535)", () => {
  const DIRECT = "src/direct.test.mjs";
  const nearest = (/** @type {number} */ room, /** @type {string[]} */ named = []) =>
    nearestTests(["src/core.mjs"], [...REST, DIRECT], SOURCES, { room, seconds, named });

  it("keeps the nearest the change, the direct importers first, one nothing reaches last", () => {
    expect(nearest(1)).toEqual([DIRECT]);
    expect(nearest(2)).toEqual([CHEAP, DIRECT]);
    expect(nearest(4)).not.toContain(Z);
    expect(nearest(5)).toContain(Z);
  });

  it("ranks a test naming a changed script as a direct importer", () => {
    expect(nearest(2, [Z])).toEqual([DIRECT, Z]);
  });

  it("puts a changed file's own test first, though no import reaches it", () => {
    const rest = [DIRECT, "src/run.test.mjs"];
    const changed = ["src/core.mjs", "src/run.sh"];
    expect(nearestTests(changed, rest, SOURCES, { room: 1, seconds })).toEqual(["src/run.test.mjs"]);
  });
});

describe("nearestOrder (RISA-3839)", () => {
  it("is every test nearest first, the order nearestTests keeps them in", () => {
    const rest = [...REST, "src/direct.test.mjs"];
    const order = nearestOrder(["src/core.mjs"], rest, SOURCES, { seconds });
    expect(order).toEqual(["src/direct.test.mjs", CHEAP, ABLE, DEEP, Z]);
    for (const room of [1, 2, 3, 5])
      expect(nearestTests(["src/core.mjs"], rest, SOURCES, { room, seconds })).toEqual(
        order.slice(0, room).sort(),
      );
  });
});

describe("onlySpecifiers (RISA-3535)", () => {
  it.each([
    ["an import's path", 'import { a } from "./a.mjs";', 'import { a } from "./a.ts";', true],
    ["a mock's path", 'vi.mock("./a.mjs", () => ({ a: 1 }));', 'vi.mock("./a.ts", () => ({ a: 1 }));', true],
    [
      "a dynamic import's path",
      'const a = await import("./a.mjs");',
      'const a = await import("./a.ts");',
      true,
    ],
    ["a mock's body", 'vi.mock("./a.mjs", () => ({ a: 1 }));', 'vi.mock("./a.ts", () => ({ a: 2 }));', false],
    ["a multi-line import's path line", '} from "./a.mjs";', '} from "./a.ts";', true],
    ["an imported name", 'import { a } from "./a.mjs";', 'import { b } from "./a.mjs";', false],
    ["another string", 'run("./a.mjs");', 'run("./a.ts");', false],
  ])("tells a change to %s", (_what, was, is, only) => {
    expect(onlySpecifiers({ removed: [was], added: [is] })).toBe(only);
  });
});

describe("changedOrder (RISA-3892)", () => {
  it("runs a test whose statement only moved before one whose import path changed", () => {
    const [MOVED, REWRITTEN] = ["src/moved.test.mjs", "src/a-rewritten.test.mjs"];
    const diff = [
      `diff --git ${MOVED} ${MOVED}`,
      `--- ${MOVED}`,
      `+++ ${MOVED}`,
      "@@ -3 +2,0 @@",
      "-setup();",
      "@@ -5,0 +5 @@",
      "+setup();",
      `diff --git ${REWRITTEN} ${REWRITTEN}`,
      `--- ${REWRITTEN}`,
      `+++ ${REWRITTEN}`,
      "@@ -1 +1 @@",
      '-import { a } from "./a.mjs";',
      '+import { a } from "./a.ts";',
      "",
    ].join("\n");
    // Cheaper and first by name, so only the kind of change puts the rewritten one last.
    const seconds = { [MOVED]: 9, [REWRITTEN]: 1 };
    expect(changedOrder([REWRITTEN, MOVED], diff, seconds)).toEqual([MOVED, REWRITTEN]);
  });
});
