// Which machine takes a row from the hub (deliver-here.ts), with values: the claim's holder, the machine where
// a session is live, the lead. All machines, sessions and topics are fictional.
import { describe, expect, it } from "vitest";
import {
  SESSION_KEEP_MS,
  UNTAKEN_TELL_MS,
  deliverHere,
  deliverSteps,
  dropDue,
  forReader,
  untakenLong,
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

describe("forReader (RISA-1426)", () => {
  const kept = { session: "backlog", keep: true, from: { machine: "pantry" } };

  it("gives a shared project's backlog row to its coordinator, wherever it was sent", () => {
    const row = forReader(kept, { shared: true });
    expect(takes(row, "galley", { live: new Set(["coordinator"]) })).toBe(true);
    expect(takes(row, "pantry", { live: new Set(["backlog"]) })).toBe(false);
    expect(dropDue({ row: { ...row, sentAt: ago(9 * SESSION_KEEP_MS) }, lead: true, now: NOW })).toBe(false);
  });

  it("leaves every other row, and every row of a project that isn't shared, as it is", () => {
    expect(forReader(kept, { shared: false })).toBe(kept);
    for (const row of [{ ...kept, session: "prd-kiln" }, { session: "coordinator" }, {}])
      expect(forReader(row, { shared: true })).toBe(row);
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

  it("keeps an open lead's row, and any while the leads are unread; a closed one's goes after a day (RISA-1427)", () => {
    const row = { session: "lead-tides", sentAt: ago(48 * HOUR) };
    const due = (/** @type {boolean | null} */ open) =>
      dropDue({ row, lead: true, now: NOW, leadOpen: () => open && "r1" });
    expect([due(true), due(null), due(false)]).toEqual([false, false, true]);
    const leadOpen = (/** @type {string} */ s) => s === "lead-tides" && "r1";
    const where = { lead: true, holderOf: () => null, shared: false, leadOpen };
    const rows = [row, { ...row, session: "lead-old" }];
    expect(deliverSteps(rows, { live: none, now: NOW, machine: "galley", where })).toEqual(["leave", "drop"]);
  });

  it("gives a row to the lead it was for alone, never to a later one of the area (RISA-1427)", () => {
    const live = new Set(["lead-tides"]);
    const row = { session: "lead-tides", sentAt: ago(HOUR), lead: "r1" };
    const step = (/** @type {string | false | null} */ open, given = { live, lead: true }) => {
      const where = { lead: given.lead, holderOf: () => null, shared: false, leadOpen: () => open };
      return deliverSteps([row], { live: given.live, now: NOW, machine: "galley", where })[0];
    };
    // Closed with no other open, it is still up, and reads that it was closed.
    expect([step("r1"), step(false), step("r2"), step(null)]).toEqual(["copy", "copy", "drop", "leave"]);
    expect(step("r2", { live: none, lead: true })).toBe("drop");
    expect(step("r2", { live: none, lead: false })).toBe("leave");
  });

  it("gives a closed lead still up here none of its replacement's mail (RISA-5970)", () => {
    const live = new Set(["lead-tides", "prd-kiln"]);
    /** ROW's step where the lead OPEN is the area's, and the one up here is HERE's. */
    const step = (
      /** @type {object} */ row,
      /** @type {string | false | null} */ open,
      /** @type {string | null} */ here,
    ) => {
      const where = {
        ...{ lead: true, holderOf: () => null, shared: false, leadOpen: () => open },
        leadHere: (/** @type {string} */ s) => (s === "lead-tides" ? here : undefined),
      };
      const sent = { session: "lead-tides", sentAt: ago(48 * HOUR), ...row };
      return deliverSteps([sent], { live, now: NOW, machine: "galley", where })[0];
    };
    expect([step({ lead: "r2" }, "r2", "r1"), step({ lead: "r2" }, "r2", "r2")]).toEqual(["leave", "copy"]);
    // One that names no lead is the open one's; with none open it goes by the name, and with that unread it waits.
    expect([step({}, "r2", "r1"), step({}, "r2", "r2")]).toEqual(["leave", "copy"]);
    expect([step({}, false, "r1"), step({}, null, "r1")]).toEqual(["copy", "leave"]);
    // One kept for its sender's machine, a console's, goes where its lead is too, whichever machine sent it.
    const kept = (/** @type {string} */ machine) => ({ keep: true, from: { machine } });
    expect([step(kept("galley"), "r2", "r1"), step(kept("pantry"), "r2", "r2")]).toEqual(["leave", "copy"]);
    // But a wait's word is the session's here that declared it.
    expect(step({ ...kept("galley"), via: "wait" }, "r2", "r1")).toBe("copy");
    // What is up under the name is no lead at all.
    expect(step({ lead: "r2" }, "r2", null)).toBe("leave");
    // Its own, closed as it is, still reaches it; and no other session is asked about.
    expect([step({ lead: "r1" }, false, "r1"), step({ session: "prd-kiln" }, false, "r1")]).toEqual([
      "copy",
      "copy",
    ]);
  });

  it("never drops a backlog's, a coordinator's or an unaddressed row: it waits for its reader", () => {
    for (const row of [{ session: "backlog" }, { session: "coordinator" }, {}])
      expect(dropDue({ row: { ...row, sentAt: old }, lead: true, now: NOW })).toBe(false);
  });
});

describe("deliverSteps", () => {
  it("neither takes nor drops a row whose session can't be told live here (RISA-6127)", () => {
    const live = {
      has: () => false,
      unsure: (/** @type {string} */ s) => (s === "prd-glaze" ? null : "no answer"),
    };
    const where = { lead: true, holderOf: () => null, shared: false };
    const sentAt = ago(SESSION_KEEP_MS + HOUR);
    const rows = ["coordinator", "prd-kiln", "prd-glaze"].map((session) => ({ session, sentAt }));
    const steps = deliverSteps(rows, { live, now: NOW, machine: "galley", where });
    expect(steps).toEqual(["leave", "leave", "drop"]);
  });

  it("leaves a backlog's row alone while whether the project shares the chat isn't known", () => {
    const where = { lead: true, holderOf: () => null, shared: null };
    const rows = [
      { session: "backlog", keep: true, from: { machine: "galley" } },
      { session: "coordinator" },
    ];
    const live = new Set(["backlog", "coordinator"]);
    expect(deliverSteps(rows, { live, now: NOW, machine: "galley", where })).toEqual(["leave", "copy"]);
  });

  it("decides each row in order, asking the holder only for a named session's", () => {
    /** @type {string[]} */
    const asked = [];
    const where = {
      lead: true,
      holderOf: (/** @type {string} */ session) => (
        asked.push(session),
        session === "prd-kiln" ? "galley" : null
      ),
      shared: false,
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

describe("a role's mail goes by its seat (lead-handover)", () => {
  const MACHINES = ["galley", "pantry", "larder"];
  const OLD = ago(SESSION_KEEP_MS + HOUR);
  /**
   * Each machine's step for ROW where SEATS says who sits in what (absent: nobody; null: unread), with every role
   * live on every machine, as just after a takeover.
   */
  const steps = (
    /** @type {any} */ row,
    /** @type {Record<string, { on: string, beats?: boolean } | null>} */ seats,
    { lead = "larder", live = new Set(["backlog", "coordinator", "tender"]) } = {},
  ) =>
    MACHINES.map((machine) => {
      const where = {
        ...{ lead: machine === lead, holderOf: () => null, shared: false },
        seat: (/** @type {string} */ role) => {
          const s = seats[role];
          if (s === null) return null;
          return s ? { here: s.on === machine, beats: s.beats !== false } : /** @type {const} */ ("none");
        },
      };
      return deliverSteps([{ sentAt: ago(HOUR), ...row }], { live, now: NOW, machine, where })[0];
    });

  it("to the one machine whose seat it is, by liveness while nobody sits, and nowhere while that is unread", () => {
    for (const session of ["backlog", "coordinator", "tender"]) {
      const at = (/** @type {any} */ seat) => steps({ session }, { [session]: seat });
      expect(at({ on: "pantry" })).toEqual(["leave", "copy", "leave"]);
      // Nobody else may take it while its holder is only quiet.
      expect(at({ on: "pantry", beats: false })).toEqual(["leave", "copy", "leave"]);
      expect(at(undefined)).toEqual(["copy", "copy", "copy"]);
      expect(at(null)).toEqual(["leave", "leave", "leave"]);
    }
    const down = steps({ session: "coordinator" }, { coordinator: { on: "pantry" } }, { live: none });
    expect(down).toEqual(["leave", "leave", "leave"]);
  });

  it("nobody's to the coordinator's machine, then the backlog chat's, then the lead's", () => {
    const coordinator = { on: "galley" };
    const backlog = { on: "pantry" };
    expect(steps({}, { coordinator, backlog })).toEqual(["copy", "leave", "leave"]);
    expect(steps({}, { backlog })).toEqual(["leave", "copy", "leave"]);
    expect(steps({}, { coordinator: { ...coordinator, beats: false }, backlog })).toEqual([
      "leave",
      "copy",
      "leave",
    ]);
    expect(steps({}, { coordinator })).toEqual(["copy", "leave", "leave"]);
    // Quiet, with no backlog chat: the lead stands in, and gives the mail back when it beats again (hub-mailbox).
    expect(steps({}, { coordinator: { ...coordinator, beats: false } })).toEqual(["leave", "leave", "copy"]);
    expect(steps({}, {})).toEqual(["leave", "leave", "copy"]);
    expect(steps({}, { coordinator: null, backlog })).toEqual(["leave", "leave", "leave"]);
  });

  it("one kept for its sender's machine too, live or not, as that may have nobody to read it", () => {
    const kept = { keep: true, from: { machine: "galley" } };
    const on = { coordinator: { on: "pantry" } };
    expect(steps({ ...kept, session: "coordinator" }, on, { live: none })).toEqual([
      "leave",
      "copy",
      "leave",
    ]);
    expect(steps(kept, on)).toEqual(["leave", "copy", "leave"]);
    expect(steps(kept, {})).toEqual(["copy", "leave", "leave"]);
    expect(steps({ ...kept, session: "prd-kiln" }, on)).toEqual(["copy", "leave", "leave"]);
  });

  it("the tender's still dropped by the lead after a day, the coordinator's never", () => {
    const at = { on: "pantry" };
    const step = (/** @type {string} */ session) =>
      steps({ session, sentAt: OLD }, { [session]: at }, { live: none });
    expect(step("tender")).toEqual(["leave", "leave", "drop"]);
    expect(step("coordinator")).toEqual(["leave", "leave", "leave"]);
  });
});

describe("untakenLong (RISA-5461)", () => {
  const row = (
    /** @type {string} */ id,
    /** @type {any} */ session,
    /** @type {number} */ age,
    more = {},
  ) => ({
    ...{ id, session, sentAt: ago(age) },
    ...more,
  });
  const OLD = UNTAKEN_TELL_MS + 1000;

  it("names a standing session's mail once its oldest has waited long, the oldest first", () => {
    const rows = [
      row("m2", "backlog", 1000),
      row("m1", "backlog", OLD),
      row("m3", "coordinator", OLD - 2000),
    ];
    expect(untakenLong(rows, { shared: false, now: NOW })).toEqual([
      { session: "backlog", since: ago(OLD), ids: ["m1", "m2"] },
    ]);
  });

  it("leaves out what another rule minds: a named session's, one with no address, one kept for its sender's machine", () => {
    const rows = [
      row("m1", "prd-kiln", OLD),
      row("m2", null, OLD),
      row("m3", "backlog", OLD, { keep: true }),
    ];
    expect(untakenLong(rows, { shared: false, now: NOW })).toEqual([]);
  });

  it("counts a shared project's backlog row as its coordinator's", () => {
    const rows = [row("m1", "backlog", OLD, { keep: true }), row("m2", "coordinator", 1000)];
    expect(untakenLong(rows, { shared: true, now: NOW })).toEqual([
      { session: "coordinator", since: ago(OLD), ids: ["m1", "m2"] },
    ]);
  });
});
