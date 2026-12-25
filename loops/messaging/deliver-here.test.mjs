// Which machine takes a row from the hub (deliver-here.ts), with values: the claim's holder, the machine where
// a session is live, the lead. All machines, sessions and topics are fictional.
import { describe, expect, it } from "vitest";
import {
  SESSION_KEEP_MS,
  STANDING_TELL_MS,
  deliverHere,
  deliverSteps,
  dropDue,
  waitingMail,
} from "./deliver-here.ts";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const ago = (/** @type {number} */ ms) => new Date(NOW - ms).toISOString();
const HOUR = 3_600_000;
const none = /** @type {Set<string>} */ (new Set());

/** Whether MACHINE takes ROW, with the rest of the facts as given. */
const takes = (
  /** @type {any} */ row,
  /** @type {string} */ machine,
  { holder = /** @type {string | null} */ (null), live = none, lead = false } = {},
) => deliverHere({ row, machine, holder, live, lead });

describe("deliverHere", () => {
  const toKiln = { session: "prd-kiln" };

  it("gives a topic's orchestrator's row to the claim's holder and to no other machine, lead or not", () => {
    expect(takes(toKiln, "galley", { holder: "galley" })).toBe(true);
    expect(takes(toKiln, "pantry", { holder: "galley", lead: true })).toBe(false);
    // Not even one where a session of that name is live: the claim says whose topic it is.
    expect(takes(toKiln, "pantry", { holder: "galley", live: new Set(["prd-kiln"]) })).toBe(false);
    // The holder takes it with the session down: its mailbox is read once it starts.
    expect(takes(toKiln, "galley", { holder: "galley", live: none })).toBe(true);
  });

  it("with no claim, gives it to the machine where the session is live", () => {
    expect(takes(toKiln, "pantry", { live: new Set(["prd-kiln"]) })).toBe(true);
    expect(takes(toKiln, "galley", { lead: true })).toBe(false);
  });

  it("gives a backlog's or a coordinator's row to a machine where one is live, and to nobody when none is", () => {
    for (const session of ["backlog", "coordinator"]) {
      expect(takes({ session }, "pantry", { live: new Set([session]) })).toBe(true);
      expect(takes({ session }, "galley", { lead: true })).toBe(false);
      expect(takes({ session }, "pantry")).toBe(false);
    }
  });

  it("gives a row with no address to the lead only", () => {
    expect(takes({}, "galley", { lead: true })).toBe(true);
    expect(takes({ session: null }, "pantry", { live: new Set(["backlog", "prd-kiln"]) })).toBe(false);
  });

  it("gives a keep row to its sender's machine, whatever else holds", () => {
    const row = { keep: true, session: "prd-kiln", from: { machine: "pantry" } };
    expect(takes(row, "pantry")).toBe(true);
    expect(takes(row, "galley", { holder: "galley", lead: true, live: new Set(["prd-kiln"]) })).toBe(false);
  });
});

describe("dropDue", () => {
  const old = ago(SESSION_KEEP_MS + HOUR);

  it("is the lead's, for a named session's row nobody took in a day", () => {
    const row = { session: "prd-kiln", sentAt: old };
    expect(dropDue({ row, lead: true, now: NOW })).toBe(true);
    expect(dropDue({ row, lead: false, now: NOW })).toBe(false);
    expect(dropDue({ row: { ...row, sentAt: ago(HOUR) }, lead: true, now: NOW })).toBe(false);
    expect(
      dropDue({ row: { keep: true, from: { machine: "pantry" }, sentAt: old }, lead: true, now: NOW }),
    ).toBe(true);
  });

  it("never drops a backlog's, a coordinator's or an unaddressed row: it waits for its reader", () => {
    for (const row of [{ session: "backlog" }, { session: "coordinator" }, {}])
      expect(dropDue({ row: { ...row, sentAt: old }, lead: true, now: NOW })).toBe(false);
  });
});

describe("deliverSteps", () => {
  it("decides each row in order, asking the holder only for a named session's", () => {
    /** @type {string[]} */
    const asked = [];
    const where = {
      lead: true,
      holderOf: (/** @type {string} */ session) => (
        asked.push(session),
        session === "prd-kiln" ? "galley" : null
      ),
    };
    const rows = [
      { session: "prd-kiln", sentAt: ago(HOUR) },
      { session: "prd-glaze", sentAt: ago(SESSION_KEEP_MS + HOUR) },
      { session: "backlog", sentAt: ago(SESSION_KEEP_MS + HOUR) },
      { sentAt: ago(HOUR) },
      { session: "prd-slip", sentAt: ago(HOUR) },
    ];
    const live = new Set(["prd-slip"]);
    expect(deliverSteps(rows, { live, now: NOW, machine: "galley", where })).toEqual([
      "copy",
      "drop",
      "leave",
      "copy",
      "copy",
    ]);
    expect(asked).toEqual(["prd-kiln", "prd-glaze", "prd-slip"]);
    // One machine alone (no lease in use, no claims): it leads, and takes what is live here.
    expect(deliverSteps(rows, { live, now: NOW, machine: "galley" })).toEqual([
      "leave",
      "drop",
      "leave",
      "copy",
      "copy",
    ]);
  });
});

describe("waitingMail (RISA-5461)", () => {
  it("counts a standing session's mail once its oldest has waited too long, and nobody else's", () => {
    const old = ago(STANDING_TELL_MS + 1);
    const rows = [
      { id: "late", session: "coordinator", sentAt: ago(1000) },
      { id: "early", session: "coordinator", sentAt: old },
      { session: "backlog", sentAt: ago(STANDING_TELL_MS - 1) },
      { session: "prd-kiln", sentAt: old },
      { session: "coordinator", keep: true, sentAt: ago(9 * HOUR) },
      { sentAt: old },
    ];
    expect(waitingMail(rows, NOW)).toEqual([{ session: "coordinator", since: old, ids: ["early", "late"] }]);
  });
});
