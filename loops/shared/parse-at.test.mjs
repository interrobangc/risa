// A time as someone types it (parse-at.ts).
import { describe, expect, it } from "vitest";
import { parseAt } from "./parse-at.ts";

describe("parseAt", () => {
  const now = new Date(2026, 5, 1, 12, 30, 0);
  it("reads +<n>m, HH:MM today or tomorrow, and an ISO time", () => {
    expect(parseAt("+0m", now)).toBe(now.toISOString());
    expect(parseAt("+15m", now)).toBe(new Date(2026, 5, 1, 12, 45).toISOString());
    expect(parseAt("13:05", now)).toBe(new Date(2026, 5, 1, 13, 5).toISOString());
    expect(parseAt("9:00", now)).toBe(new Date(2026, 5, 2, 9, 0).toISOString());
    expect(parseAt("2026-06-03T08:00:00Z", now)).toBe("2026-06-03T08:00:00.000Z");
  });
  it("is null for junk", () => {
    for (const junk of ["", "soon", "+5", "+5h", "25:00", "12:61", "tomorrow", "2026-13-40T99:00"])
      expect(parseAt(junk, now)).toBeNull();
  });
});
