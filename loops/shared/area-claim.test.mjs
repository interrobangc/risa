// The claim of a whole area in a hot list (area-claim.ts, RISA-1908).
import { describe, expect, it } from "vitest";
import { claimedArea, claimsArea, hotAsPaths } from "./area-claim.ts";

describe("a hot list's claims", () => {
  it("tells a list claiming an area from one of paths only", () => {
    expect(claimsArea(["loops/a.mjs", "context:gone"])).toBe(true);
    expect(claimsArea(["loops/a.mjs", "docs/context.md"])).toBe(false);
    expect([claimedArea("context:store"), claimedArea("web/")]).toEqual(["store", undefined]);
  });

  it("gives an area's paths in its place, none for one not known, and each path once", () => {
    const pathsOf = (/** @type {string} */ a) => (a === "store" ? ["loops/store/", "web/"] : undefined);
    expect(hotAsPaths(["web/", "context:store", "context:gone"], pathsOf)).toEqual(["web/", "loops/store/"]);
  });
});
