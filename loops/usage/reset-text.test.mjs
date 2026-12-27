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
    expect(at("12pm (UTC)", Date.parse("2026-11-22T13:00:00Z"))).toBe("2026-11-23T12:00:00.000Z");
    // Past midnight there, still the day before here.
    expect(at("1am (Asia/Tokyo)", Date.parse("2026-11-22T15:30:00Z"))).toBe("2026-11-22T16:00:00.000Z");
  });

  it("reads a weekday and a date, over the turn of the year and a change of the clocks", () => {
    expect(at(`Mon 12:00am ${NY}`)).toBe("2026-11-23T05:00:00.000Z");
    expect(at(`Sun 4am ${NY}`)).toBe("2026-11-29T09:00:00.000Z");
    expect(at(`Nov 25, 4am ${NY}`)).toBe("2026-11-25T09:00:00.000Z");
    expect(at("January 2 at 9:30am (UTC)", Date.parse("2026-12-28T12:00:00Z"))).toBe(
      "2027-01-02T09:30:00.000Z",
    );
    // The clocks there go back an hour on 1 November.
    expect(at(`Sun 4am ${NY}`, Date.parse("2026-10-31T12:00:00Z"))).toBe("2026-11-01T09:00:00.000Z");
  });

  it("finds the next of a repeated hour's two, and a time the clocks leave out", () => {
    // 1am comes at 05:00Z and again at 06:00Z.
    const on = (/** @type {string} */ now) => at(`1am ${NY}`, Date.parse(now));
    expect(on("2026-11-01T04:30:00Z")).toBe("2026-11-01T05:00:00.000Z");
    expect(on("2026-11-01T05:30:00Z")).toBe("2026-11-01T06:00:00.000Z");
    expect(on("2026-11-01T06:30:00Z")).toBe("2026-11-02T06:00:00.000Z");
    expect(at("1am (Europe/London)", Date.parse("2026-10-25T00:30:00Z"))).toBe("2026-10-25T01:00:00.000Z");
    // 2:30am on 14 March 2027 is never shown: the clocks go from 2 to 3.
    expect(at(`2:30am ${NY}`, Date.parse("2027-03-14T05:00:00Z"))).toBe("2027-03-14T07:30:00.000Z");
  });

  it("takes a time just past for that one, not its next (RISA-5644)", () => {
    const soon = Date.parse("2026-11-23T09:00:20Z");
    for (const text of ["4am", "Mon 4am", "Nov 23, 4am"])
      expect(at(`${text} ${NY}`, soon), text).toBe("2026-11-23T09:00:00.000Z");
    // Just before midnight, read just after it.
    expect(at("11:59pm (UTC)", Date.parse("2026-11-23T00:01:00Z"))).toBe("2026-11-22T23:59:00.000Z");
    expect(at("12pm (UTC)")).toBe("2026-11-22T12:00:00.000Z");
    // Ten minutes past still counts; longer, it is the next one.
    expect(at("4am (UTC)", Date.parse("2026-11-23T04:10:00Z"))).toBe("2026-11-23T04:00:00.000Z");
    expect(at("4am (UTC)", Date.parse("2026-11-23T04:10:01Z"))).toBe("2026-11-24T04:00:00.000Z");
    expect(at(`4am ${NY}`, Date.parse("2026-11-23T09:15:00Z"))).toBe("2026-11-24T09:00:00.000Z");
  });

  it("gives no answer further on than a weekly limit lasts (RISA-5644)", () => {
    expect(at("Nov 30, 11am (UTC)")).toBe("2026-11-30T11:00:00.000Z");
    for (const text of ["Nov 30, 1pm (UTC)", "Dec 30, 4am", "Nov 21, 4am"]) expect(at(text), text).toBeNull();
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
