// What tidy says of the simulators left up on a machine (tidy-machine.ts).
import { describe, expect, it } from "vitest";
import { tidy } from "./tidy.ts";

describe("simulators left up (RISA-6174)", () => {
  const up = (/** @type {number} */ hours, outlived = true) =>
    tidy({ simulators: [{ device: "LAMP-1", bootedMs: Date.now() - hours * 3_600_000, outlived }] });

  it("one older than every session, or up over a day, is asked about with the command that ends it, never safe", () => {
    for (const { safe, ask } of [up(2), up(25, false), up(25)]) {
      expect(safe).toEqual([]);
      expect(ask.map((f) => f.target)).toEqual(["LAMP-1"]);
      expect(ask[0]?.how).toContain("xcrun simctl shutdown LAMP-1");
    }
  });

  it("one a running session may have booted, or booted just now, is left", () => {
    expect([up(23, false).ask, up(0.5).ask]).toEqual([[], []]);
  });
});
