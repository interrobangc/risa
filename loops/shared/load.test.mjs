// The load's text read (./load.ts).
import { describe, expect, it } from "vitest";
import { parseLoad, positive } from "./load.ts";

describe("parseLoad", () => {
  it("takes the 5-minute field, or a lone number", () => {
    expect(parseLoad("1.5 2.5 3.5\n")).toBe(2.5);
    expect(parseLoad("{ 1.5 2.5 3.5 }")).toBe(2.5);
    expect(parseLoad("0.52, 0.58, 0.59")).toBe(0.58);
    expect(parseLoad("7")).toBe(7);
  });
  it("reads nothing from junk", () => {
    for (const t of ["", "  \n", "high", "1 two 3", "-1 -1 -1"]) expect(parseLoad(t)).toBeNull();
  });
});

describe("positive", () => {
  it("takes a number above 0, and nothing else", () => {
    expect(positive("5.5")).toBe(5.5);
    for (const s of [undefined, "", "0", "-3", "lots", "Infinity"]) expect(positive(s)).toBeNull();
  });
});
