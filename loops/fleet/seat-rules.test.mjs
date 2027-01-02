// The seats' rules by themselves (seat-rules.ts): who may take a seat and under which number, what a beat, a yield
// and a retire change, and that none ever lowers a number. The machines and the project are fictional.
import { describe, expect, it } from "vitest";
import {
  DOUBT_MS,
  SEAT_LAPSE_MS,
  YIELD_MS,
  beatSeat,
  retireSeat,
  takeSeat,
  yieldSeat,
} from "./seat-rules.ts";

const T = Date.parse("2027-01-01T08:00:00.000Z");
const asked = (/** @type {string} */ machine, /** @type {string} */ launch, more = {}) => ({
  project: "bakery",
  role: /** @type {const} */ ("coordinator"),
  machine,
  launch,
  ...more,
});
/** Galley's seat, taken at T under number 1. */
const galleys = () => takeSeat(null, asked("galley", "g1"), T).row;
const pantry = (/** @type {any} */ row, /** @type {number} */ now, more = {}) =>
  takeSeat(row, asked("pantry", "p1", more), now);

describe("a take", () => {
  it("sits in a free seat under the next number", () => {
    expect(galleys()).toMatchObject({ number: 1, machine: "galley", launch: "g1" });
    const empty = retireSeat(galleys()).row;
    expect(pantry(empty, T).row).toMatchObject({ number: 3, machine: "pantry", launch: "p1" });
  });

  it("replaces the same machine's launch and keeps the number, its yield gone", () => {
    const yielding = yieldSeat(galleys(), "g1", "usage", T).row;
    const r = takeSeat(yielding, asked("galley", "g2"), T + 1);
    expect(r.row).toMatchObject({ number: 1, launch: "g2", yieldSince: null, yieldWhy: null });
  });

  it("is refused while another machine's holder beats, naming the machine", () => {
    const r = pantry(galleys(), T + SEAT_LAPSE_MS - 1);
    expect(r).toMatchObject({ changed: false, refused: { why: "held", machine: "galley" } });
  });

  it("doubts an unbeaten seat first, and takes it only two minutes after", () => {
    const at = T + SEAT_LAPSE_MS;
    const first = pantry(galleys(), at);
    expect(first).toMatchObject({ changed: true, refused: { why: "doubted" }, row: { machine: "galley" } });
    expect(pantry(first.row, at + DOUBT_MS - 1)).toMatchObject({
      changed: false,
      refused: { why: "doubted" },
    });
    expect(pantry(first.row, at + DOUBT_MS)).toMatchObject({
      refused: null,
      row: { machine: "pantry", number: 2 },
    });
    // A beat in between starts it all again.
    const beaten = beatSeat(first.row, "g1", at + 1).row;
    expect(pantry(beaten, at + DOUBT_MS).refused).toMatchObject({ why: "held" });
  });

  it("takes a seat whose holder has said for five minutes that it can't work, beating or not", () => {
    const row = yieldSeat(galleys(), "g1", "logged out", T).row;
    expect(pantry(row, T + YIELD_MS - 1).refused).toMatchObject({ why: "held" });
    expect(pantry(row, T + YIELD_MS).row).toMatchObject({ number: 2, machine: "pantry" });
  });

  it("refuses a launch listed under a lower number, on the seat's own machine and on an empty seat too", () => {
    const taken = pantry(yieldSeat(galleys(), "g1", "usage", T).row, T + YIELD_MS).row;
    for (const row of [taken, retireSeat(taken).row])
      expect(takeSeat(row, asked("pantry", "g1", { listed: 1 }), T + YIELD_MS + 1).refused).toMatchObject({
        why: "replaced",
      });
  });

  it("asked only for an empty seat, takes no lapsed one and no other launch's", () => {
    expect(pantry(galleys(), T + 10 * SEAT_LAPSE_MS, { onlyEmpty: true })).toMatchObject({ changed: false });
    expect(takeSeat(galleys(), asked("galley", "g2", { onlyEmpty: true }), T).changed).toBe(false);
  });
});

describe("a beat, a yield and a retire", () => {
  it("count from the seat's own launch alone", () => {
    const row = galleys();
    expect(beatSeat(row, "other", T + 5).changed).toBe(false);
    expect(beatSeat(row, "g1", T + 5).row?.beatAt).toBe(new Date(T + 5).toISOString());
    expect(yieldSeat(row, "other", "usage", T).changed).toBe(false);
    expect(retireSeat(row, "other").changed).toBe(false);
  });

  it("keep a yield's start over a changed reason, and clear it", () => {
    const first = yieldSeat(galleys(), "g1", "usage", T).row;
    const second = yieldSeat(first, "g1", "logged out", T + 1000).row;
    expect(second).toMatchObject({ yieldWhy: "logged out", yieldSince: first?.yieldSince });
    expect(yieldSeat(second, "g1", null, T + 2000).row).toMatchObject({ yieldSince: null, yieldWhy: null });
  });

  it("empty the seat under a new number, once", () => {
    const r = retireSeat(galleys());
    expect(r.row).toMatchObject({ number: 2, machine: null, launch: null });
    expect(retireSeat(r.row).changed).toBe(false);
  });
});

it("no edit lowers a number, whatever the order", () => {
  let row = null;
  let highest = 0;
  let now = T;
  for (let i = 0; i < 600; i++) {
    now += (i % 7) * 60_000;
    const [machine, launch] = i % 3 ? ["galley", `g${i % 5}`] : ["pantry", `p${i % 4}`];
    const sits = row?.launch ?? "none";
    const edit = [
      () => takeSeat(row, asked(machine, launch), now),
      () => beatSeat(row, sits, now),
      () => yieldSeat(row, sits, i % 2 ? "usage" : null, now),
      () => retireSeat(row),
      () => takeSeat(row, asked(machine, launch, { listed: i % 6 }), now),
    ][(i * 7) % 5]();
    row = edit.row;
    expect(row?.number ?? 0).toBeGreaterThanOrEqual(highest);
    highest = row?.number ?? 0;
  }
  expect(highest).toBeGreaterThan(5);
});
