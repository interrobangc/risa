// The move's notice (step-notice.ts) through a fake door: said once, one report at a time, and where it goes.
import { describe, expect, it } from "vitest";
import { HubDown } from "../store/hub-db.ts";
import { noticeOf, tellMove } from "./step-notice.ts";

const DAY = 86_400_000;
const NOW = 1767261600000;
const strays = noticeOf({ strays: ["a7.json", "a9.json"] }, "/srv/bakery");
const unmoved = noticeOf(/** @type {any} */ ({ unmoved: true }), "/srv/bakery");

/**
 * @param {ReturnType<typeof noticeOf>} notice
 * @param {{ prev?: any, away?: boolean, done?: boolean, fails?: Error }} [given]
 */
const tell = (notice, { prev = null, away = false, done = false, fails } = {}) => {
  /** @type {any} */
  const state = { moveNotice: prev };
  /** @type {string[]} */
  const said = [];
  /** @type {string[]} */
  const filed = [];
  const file = (/** @type {string} */ where) => () => {
    if (fails) throw fails;
    filed.push(where);
    return { id: "a1", at: NOW };
  };
  const door = {
    update: (/** @type {(s: any) => void} */ change) => change(state),
    isDone: () => done,
    file: file("here"),
    fileOnHub: file("hub"),
  };
  tellMove(notice, { prev, now: NOW, away }, door, (l) => void said.push(l));
  return { said, filed, kept: state.moveNotice };
};
const told = (at = NOW) => ({ kind: strays.kind, key: strays.key, report: { id: "a0", at } });

describe("the move's notice", () => {
  it("is said, filed and kept the first time", () => {
    const { said, filed, kept } = tell(strays);
    expect(said).toEqual([strays.line]);
    expect(filed).toEqual(["here"]);
    expect(kept).toEqual({ kind: "strays", key: "a7.json, a9.json", report: { id: "a1", at: NOW } });
  });

  it("is quiet while its report is fresh, or old and still open", () => {
    for (const prev of [told(), told(NOW - 100 * DAY)])
      expect(tell(strays, { prev })).toEqual({ said: [], filed: [], kept: prev });
    expect(tell(strays, { prev: told(NOW - 100 * DAY), done: true }).filed).toEqual(["here"]);
  });

  it("is said again when it is of other files", () => {
    expect(tell(strays, { prev: { ...told(), key: "a3.json" } }).said).toEqual([strays.line]);
  });

  it("goes to the hub from a checkout away from home whose asks never moved, only", () => {
    expect(tell(unmoved, { away: true }).filed).toEqual(["hub"]);
    expect(tell(unmoved).filed).toEqual(["here"]);
    expect(tell(strays, { away: true }).filed).toEqual(["here"]);
  });

  it("not filed, is kept with no report, and said to be tried again but for a hub that is down", () => {
    const broken = tell(strays, { fails: new Error("the disk is full") });
    expect(broken.kept).toEqual({ kind: strays.kind, key: strays.key });
    expect(broken.said[1]).toContain("the disk is full");
    expect(tell(unmoved, { away: true, fails: new HubDown("down") }).said).toEqual([unmoved.line]);
  });
});
