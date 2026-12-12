// isFinal (slice-handoff.mjs): which text is a slice's final hand-off.
import { describe, expect, it } from "vitest";
import { handoffSlice, isFinal } from "./slice-handoff.mjs";

describe("isFinal", () => {
  it("takes its own hand-off line, case and trailing punctuation aside", () => {
    expect(isFinal("Hand-off: slice 2\n\nBuilt the thing.", 2)).toBe(true);
    expect(isFinal("\n  hand-off: SLICE 2.\nmore", 2)).toBe(true);
    expect(isFinal("Hand-off: slice 2", 3)).toBe(false);
    expect(isFinal("Hand-off: slice 22", 2)).toBe(false);
    expect(isFinal("", 2)).toBe(false);
  });

  it("takes a note after the number, not more of a number (RISA-3389)", () => {
    expect(isFinal("Hand-off: slice 6 (CI fix)\n\nFixed it.", 6)).toBe(true);
    expect(isFinal("**Hand-off: slice 6 — fix round**", 6)).toBe(true);
    expect(isFinal("Hand-off: slice 6-2", 6)).toBe(false);
    expect(isFinal("Hand-off: slice 6.1", 6)).toBe(false);
  });

  it("finds the hand-off line after a short preamble, only within five lines (RISA-2464)", () => {
    const preamble = "All done; here is the hand-off:\n\n";
    expect(isFinal(`${preamble}Hand-off: slice 7\n- built it`, 7)).toBe(true);
    expect(isFinal(`${preamble}## **Hand-off: slice 7**\n- built it`, 7)).toBe(true);
    expect(isFinal(`${preamble}Hand-off: slice 8\n- built it`, 7)).toBe(false);
    expect(isFinal("a\nb\n\nc\nd\ne\nHand-off: slice 7", 7)).toBe(false);
    expect(isFinal("a\nb\n\nc\nd\nHand-off: slice 7", 7)).toBe(true);
  });
});

describe("handoffSlice", () => {
  it("reads the number of a hand-off line within five non-blank lines, else null (RISA-3186)", () => {
    expect(handoffSlice("All done:\n\n**Hand-off: slice 302 (fix)**\n- built it")).toBe(302);
    expect(handoffSlice("a\nb\nc\nd\ne\nHand-off: slice 7")).toBeNull();
    expect(handoffSlice("Hand-off: slice 6.1")).toBeNull();
    expect(handoffSlice("PROPOSAL, not the hand-off")).toBeNull();
  });
});
