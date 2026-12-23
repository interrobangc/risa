// Which undone message the coordinator has left too long (report-hold.ts); the hold itself is read through
// the commands (commands/message-reports.test.mjs).
import { describe, expect, it } from "vitest";
import { UNDONE_MIN, staleUndone, undoneMinOf } from "./report-hold.ts";

describe("staleUndone", () => {
  const T = Date.parse("2026-11-29T03:00:00Z");
  const at = (minsAgo) => new Date(T - minsAgo * 60_000).toISOString();
  it("returns an undone message past the limit, oldest first, and not a done or a younger one", () => {
    const msgs = [
      { id: "m1", sentAt: at(31), doneAt: null },
      { id: "m2", sentAt: at(90), doneAt: at(1) },
      { id: "m3", sentAt: at(29), doneAt: null },
      { id: "m4", sentAt: at(45) },
    ];
    expect(staleUndone(msgs, T, UNDONE_MIN).map((m) => m.id)).toEqual(["m4", "m1"]);
    expect(staleUndone(msgs, T, 60)).toEqual([]);
    expect(staleUndone(msgs, T, 0).map((m) => m.id)).toEqual(["m4", "m1", "m3"]);
  });

  it("the limit is RISA_UNDONE_MIN, else UNDONE_MIN (30)", () => {
    expect(UNDONE_MIN).toBe(30);
    expect(undoneMinOf({})).toBe(30);
    expect(undoneMinOf({ RISA_UNDONE_MIN: "5" })).toBe(5);
    expect(undoneMinOf({ RISA_UNDONE_MIN: "0" })).toBe(0);
    expect(undoneMinOf({ RISA_UNDONE_MIN: "soon" })).toBe(30);
  });
});
