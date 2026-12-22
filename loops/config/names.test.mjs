// The names each area declares (names.ts, RISA-4803).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { namesIn, namesOf } from "./names.ts";

describe("names", () => {
  it("joins the lists the areas declare, and passes over a folder with none", () => {
    const loops = testTempDir("risa-names-");
    for (const [area, lists] of Object.entries({
      a: { kinds: ["x"] },
      b: { kinds: ["y"], more: ["z"] },
      c: null,
    })) {
      mkdirSync(join(loops, area));
      if (lists) writeFileSync(join(loops, area, "names.json"), JSON.stringify(lists));
    }
    expect(namesIn(loops)).toEqual({ kinds: ["x", "y"], more: ["z"] });
  });

  it("throws on a list no area declares", () => {
    expect(() => namesOf("nothing")).toThrow(/declares "nothing"/);
  });
});
