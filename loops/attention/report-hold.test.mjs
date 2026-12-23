// The hold on a report message and which undone message the coordinator has left too long (report-hold.ts), on
// values; both read through the commands in commands/message-reports.test.mjs.
import { describe, expect, it } from "vitest";
import { REPORT_MIN } from "./ask-record.ts";
import { UNDONE_MIN, staleUndone, undoneMinOf, heldReports, isReport, leftToTender } from "./report-hold.ts";
import { reportMessage } from "./report.ts";

const REPORT = reportMessage({
  kind: "fault",
  what: "the lighthouse lamp flickers",
  evidence: "three logs",
  workaround: "reset it",
  session: "slice-lamp-2",
  project: "harbor",
});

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

describe("isReport", () => {
  it("is true for reportMessage's output of either kind", () => {
    for (const kind of ["fault", "inefficiency"]) {
      const text = reportMessage({
        kind,
        what: "w",
        evidence: "",
        workaround: "",
        session: "s",
        project: "p",
      });
      expect(isReport(text)).toBe(true);
    }
  });

  it("is false for a plain message and one merely containing the word", () => {
    expect(isReport("the release tag moved to v2")).toBe(false);
    expect(isReport("Report on the tide: Report (fault) from nowhere")).toBe(false);
    expect(isReport("a Report (fault) from someone, quoted")).toBe(false);
    expect(isReport(undefined)).toBe(false);
  });
});

describe("leftToTender", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const at = (/** @type {number} */ min) => ({
    text: REPORT,
    sentAt: new Date(now - min * 60_000).toISOString(),
    doneAt: null,
  });
  const both = { tender: true, coordinator: true };

  it("holds a report at 29 minutes with both live, not at 31", () => {
    expect(REPORT_MIN).toBe(30);
    expect(leftToTender(at(29), both, now)).toBe(true);
    expect(leftToTender(at(31), both, now)).toBe(false);
  });

  it("holds nothing with no tender, no coordinator, a done report or a plain message", () => {
    expect(leftToTender(at(1), { tender: false, coordinator: true }, now)).toBe(false);
    expect(leftToTender(at(1), { tender: true, coordinator: false }, now)).toBe(false);
    expect(leftToTender({ ...at(1), doneAt: new Date(now).toISOString() }, both, now)).toBe(false);
    expect(leftToTender({ ...at(1), text: "hello" }, both, now)).toBe(false);
  });

  it("takes the window as a parameter", () => {
    expect(leftToTender(at(5), both, now, 10)).toBe(true);
    expect(leftToTender(at(5), both, now, 0)).toBe(false);
  });
});

describe("heldReports", () => {
  const T = Date.parse("2026-11-29T03:00:00Z");
  const report = (/** @type {string} */ id, extra = {}) => ({
    id,
    text: "Report (fault) from demo-app: the export hangs",
    sentAt: new Date(T).toISOString(),
    ...extra,
  });
  const ids = (/** @type {any} */ { shown, held }) =>
    [shown, held].map((l) => l.map((/** @type {any} */ m) => m.id));

  it("asks who is live only with an undone report in the list, and once", () => {
    let asked = 0;
    const live = () => (asked++, { tender: true, coordinator: true });
    const rest = [report("m1", { doneAt: "x" }), report("m2", { text: "hello" })];
    expect(ids(heldReports(rest, { live, now: T }))).toEqual([["m1", "m2"], []]);
    expect(asked).toBe(0);
    expect(ids(heldReports([...rest, report("m3"), report("m4")], { live, now: T }))).toEqual([
      ["m1", "m2"],
      ["m3", "m4"],
    ]);
    expect(asked).toBe(1);
  });

  it("shows them all with either gone, or past the window", () => {
    const both = { tender: true, coordinator: true };
    const list = [report("m1")];
    for (const live of [
      { ...both, tender: false },
      { ...both, coordinator: false },
    ])
      expect(ids(heldReports(list, { live: () => live, now: T }))).toEqual([["m1"], []]);
    expect(ids(heldReports(list, { live: () => both, now: T + 5 * 60_000, reportMin: 5 }))).toEqual([
      ["m1"],
      [],
    ]);
  });
});
