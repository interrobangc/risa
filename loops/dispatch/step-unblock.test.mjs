// What the unblock pass says (step-unblock.ts). Items are fictional.
import { describe, expect, it } from "vitest";
import { unblockWords } from "./step-unblock.ts";

describe("the unblock pass", () => {
  const items = [
    { id: "BAK-1", flipped: true, note: "unblocked: the oven shipped" },
    { id: "BAK-2", flipped: false, note: "still waits" },
    { id: "BAK-3", flipped: false, note: null },
  ];

  it("names each item flipped, then its warning and its tell", () => {
    expect(unblockWords({ items, warning: "one left", told: "bakery told" }, false)).toEqual([
      "unblock: BAK-1 unblocked: the oven shipped",
      "unblock: one left",
      "unblock: bakery told",
    ]);
  });

  it("on a dry run names each it would flip, and says nothing with none", () => {
    expect(unblockWords({ items }, true).map((l) => l.split(" ")[1])).toEqual(["BAK-1", "BAK-2"]);
    expect(unblockWords({}, true)).toEqual([]);
  });
});
