// The lead lease's rules (lead-rules.ts): who may take, renew and give a lease, with values.
// The machines (galley, pantry) and the project (bakery) are fictional.
import { describe, expect, it } from "vitest";
import { LAPSE_MS, RENEW_MS, giveLead, lapsed, renewLead, takeLead } from "./lead-rules.ts";

const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const who = (/** @type {string} */ machine) => ({ project: "bakery", machine });

describe("the lead lease's rules", () => {
  it("gives the lease to the first machine, and refuses a second until it has lapsed", () => {
    const first = takeLead(null, who("galley"), T0);
    expect(first).toMatchObject({ changed: true, row: { machine: "galley" } });
    const early = takeLead(first.row, who("pantry"), T0 + LAPSE_MS);
    expect(early).toEqual({ row: first.row, changed: false });
    const late = takeLead(first.row, who("pantry"), T0 + LAPSE_MS + 1);
    expect(late).toMatchObject({ changed: true, row: { machine: "pantry" } });
    expect(Date.parse(late.row?.since ?? "")).toBe(T0 + LAPSE_MS + 1);
  });

  it("counts the lapse from the last renewal, not from the take", () => {
    const { row } = takeLead(null, who("galley"), T0);
    const renewed = renewLead(row, "galley", T0 + LAPSE_MS);
    expect(renewed.changed).toBe(true);
    expect(renewed.row?.since).toBe(row?.since);
    expect(takeLead(renewed.row, who("pantry"), T0 + LAPSE_MS + 60_000).changed).toBe(false);
    expect(lapsed(/** @type {any} */ (renewed.row), T0 + 2 * LAPSE_MS + 1)).toBe(true);
  });

  it("moves a fresh lease at once when forced", () => {
    const { row } = takeLead(null, who("galley"), T0);
    expect(takeLead(row, who("pantry"), T0 + 1, { force: true })).toMatchObject({
      changed: true,
      row: { machine: "pantry" },
    });
  });

  it("writes the holder's renewal only once the last one is a minute old", () => {
    const { row } = takeLead(null, who("galley"), T0);
    expect(renewLead(row, "galley", T0 + RENEW_MS - 1)).toEqual({ row, changed: false });
    const renewed = renewLead(row, "galley", T0 + RENEW_MS);
    expect(renewed.changed).toBe(true);
    expect(renewed.row?.renewedAt).toBe(new Date(T0 + RENEW_MS).toISOString());
  });

  it("changes nothing on a renew or a give by a machine that lost the lease", () => {
    const { row } = takeLead(null, who("galley"), T0);
    const moved = takeLead(row, who("pantry"), T0 + 1, { force: true }).row;
    expect(renewLead(moved, "galley", T0 + 5)).toEqual({ row: moved, changed: false });
    expect(giveLead(moved, "galley")).toEqual({ row: moved, changed: false });
    expect(giveLead(moved, "pantry")).toEqual({ row: null, changed: true });
  });
});
