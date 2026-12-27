// The reset in a limit's own words (reset-text.ts). Every message is made up on the forms Claude Code shows.
import { describe, expect, it } from "vitest";
import { resetInText } from "./reset-text.ts";

// A Sunday, 07:00 in New York.
const NOW = Date.parse("2026-11-22T12:00:00Z");
const NY = "(America/New_York)";
const at = (/** @type {string} */ text, now = NOW) => {
  const t = resetInText(text, now);
  return t === null ? null : new Date(t).toISOString();
};

describe("resetInText", () => {
  it("reads a time as its next one in the zone it names", () => {
    expect(at(`4am ${NY}`)).toBe("2026-11-23T09:00:00.000Z");
    expect(at(`3:45pm ${NY}`)).toBe("2026-11-22T20:45:00.000Z");
    expect(at("12am (UTC)")).toBe("2026-11-23T00:00:00.000Z");
    expect(at("12pm (UTC)")).toBe("2026-11-23T12:00:00.000Z");
    // Past midnight there, still the day before here.
    expect(at("1am (Asia/Tokyo)", Date.parse("2026-11-22T15:30:00Z"))).toBe("2026-11-22T16:00:00.000Z");
  });

  it("reads a weekday and a date, over the turn of the year and a change of the clocks", () => {
    expect(at(`Mon 12:00am ${NY}`)).toBe("2026-11-23T05:00:00.000Z");
    expect(at(`Sun 4am ${NY}`)).toBe("2026-11-29T09:00:00.000Z");
    expect(at(`Nov 25, 4am ${NY}`)).toBe("2026-11-25T09:00:00.000Z");
    expect(at("January 2 at 9:30am (UTC)")).toBe("2027-01-02T09:30:00.000Z");
    // The clocks there go back an hour on 1 November.
    expect(at(`Sun 4am ${NY}`, Date.parse("2026-10-31T12:00:00Z"))).toBe("2026-11-01T09:00:00.000Z");
  });

  it("takes this machine's zone when none is named", () => {
    const t = new Date(/** @type {number} */ (resetInText("4am", NOW)));
    expect([t.getHours(), t.getMinutes()]).toEqual([4, 0]);
  });

  it("gives no answer for what it can't read", () => {
    for (const text of [
      "Dec 3",
      "4am (Nowhere/Atoll)",
      "13pm",
      "4:75am",
      "in 3 hours",
      "Feb 30, 4am",
      "",
      null,
    ])
      expect(resetInText(text, NOW), String(text)).toBeNull();
  });
});
