// caseClashes (RISA-2364): paths, or their folders, equal but for case.
import { describe, expect, it } from "vitest";
import { caseClashes } from "./case-clash.ts";

describe("caseClashes", () => {
  it("finds two files equal but for case", () => {
    expect(caseClashes(["a/PeopleStack.ts", "a/peopleStack.ts", "a/other.ts"])).toEqual([
      ["a/PeopleStack.ts", "a/peopleStack.ts"],
    ]);
  });

  it("finds a folder clash, once, though the files under it differ or match", () => {
    expect(caseClashes(["Oven/x", "oven/y"])).toEqual([["Oven", "oven"]]);
    expect(caseClashes(["Oven/x", "oven/x"])).toEqual([["Oven", "oven"]]);
  });

  it("returns none for distinct paths and for one path listed once", () => {
    expect(caseClashes(["oven/heat.txt", "oven/cool.txt", "dough.txt"])).toEqual([]);
    expect(caseClashes(["oven/heat.txt"])).toEqual([]);
  });
});
