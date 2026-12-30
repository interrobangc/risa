// The move's notice (step-notice.ts) through a fake door: said once, one report at a time, and where it goes.
import { describe, expect, it } from "vitest";
import { leadTick } from "../fleet/lead.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { HubDown } from "../store/hub-db.ts";
import { UNFIT_TELL_MS, noticeOf, tellCheckout, tellLead, tellMove } from "./step-notice.ts";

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

describe("the checkout gate's notice", () => {
  /** A checkout's ticks: each `at(minutes, why)` is one tick's tellCheckout on the state the last one left. */
  const checkout = () => {
    /** @type {any} */
    const state = {};
    /** @type {string[]} */
    const filed = [];
    const door = {
      update: (/** @type {(s: any) => void} */ change) => change(state),
      file: (/** @type {string} */ text) => (filed.push(text), { id: `a${filed.length}`, at: NOW }),
    };
    const at = (/** @type {number} */ ms, /** @type {string | null} */ why) =>
      tellCheckout(
        why,
        { now: NOW + ms, machine: "galley", main: "/srv/bakery" },
        door,
        state.checkoutNotice,
        () => {},
      );
    return { at, filed, state };
  };
  const WHY = "dev is 2 commit(s) ahead of origin/dev";

  it("files nothing in the first ten minutes, one report after, and none again while it lasts", () => {
    const c = checkout();
    c.at(0, WHY);
    c.at(UNFIT_TELL_MS - 1, WHY);
    expect(c.filed).toEqual([]);
    expect(c.at(UNFIT_TELL_MS, WHY)).toBe(true);
    c.at(UNFIT_TELL_MS * 30, WHY);
    expect(c.filed).toHaveLength(1);
    for (const word of ["galley", "/srv/bakery", WHY]) expect(c.filed[0]).toContain(word);
  });

  it("files a new one for a later refusal, after the checkout was fit in between", () => {
    const c = checkout();
    c.at(0, WHY);
    c.at(UNFIT_TELL_MS, WHY);
    c.at(UNFIT_TELL_MS * 2, null);
    expect(c.state.checkoutNotice).toBeUndefined();
    c.at(UNFIT_TELL_MS * 3, WHY);
    expect(c.filed).toHaveLength(1);
    c.at(UNFIT_TELL_MS * 4, WHY);
    expect(c.filed).toHaveLength(2);
  });

  it("tries again on the next tick when the report couldn't be filed", () => {
    const c = checkout();
    /** @type {string[]} */
    const said = [];
    const door = {
      update: (/** @type {(s: any) => void} */ change) => change(c.state),
      file: () => {
        throw new Error("no asks folder");
      },
    };
    c.at(0, WHY);
    const facts = { now: NOW + UNFIT_TELL_MS, machine: "galley", main: "/srv/bakery" };
    expect(tellCheckout(WHY, facts, door, c.state.checkoutNotice, (l) => void said.push(l))).toBe(false);
    expect(said.join()).toContain("no asks folder");
    expect(c.at(UNFIT_TELL_MS + 1, WHY)).toBe(true);
  });
});

describe("the lead's notice (RISA-5512)", () => {
  it("on a machine with no hub set names hub.url, once", () => {
    const env = { HOME: testTempDir("step-notice-"), RISA_HUB_URL: "", RISA_MACHINE_CONFIG: "" };
    /** @type {any} */
    const state = {};
    /** @type {string[]} */
    const filed = [];
    const door = {
      update: (/** @type {(s: any) => void} */ change) => change(state),
      file: (/** @type {string} */ text) => (filed.push(text), { id: "a1", at: NOW }),
    };
    const store = /** @type {any} */ ({ read: () => null });
    for (const ms of [0, UNFIT_TELL_MS, UNFIT_TELL_MS * 5]) {
      const answer = leadTick({
        store,
        project: "bakery",
        machine: "galley",
        work: true,
        env,
        log: () => {},
      });
      if (!("mend" in answer) || !answer.mend) throw new Error("no mend");
      const facts = { now: NOW + ms, machine: "galley", project: "bakery" };
      tellLead({ unknown: answer.unknown, mend: answer.mend }, facts, door, state.leadNotice, () => {});
    }
    expect(filed).toEqual([expect.stringContaining("hub.url")]);
  });

  it("is one report of the reason and its mend, after ten minutes, and one more for a later spell", () => {
    /** @type {any} */
    const state = {};
    /** @type {string[]} */
    const filed = [];
    const door = {
      update: (/** @type {(s: any) => void} */ change) => change(state),
      file: (/** @type {string} */ text) => (filed.push(text), { id: `a${filed.length}`, at: NOW }),
    };
    const unread = { unknown: "the clone has no HEAD", mend: "remove its folder" };
    const at = (/** @type {number} */ ms, /** @type {typeof unread | null} */ answer) =>
      tellLead(
        answer,
        { now: NOW + ms, machine: "galley", project: "bakery" },
        door,
        state.leadNotice,
        () => {},
      );
    at(0, unread);
    at(UNFIT_TELL_MS - 1, unread);
    expect(filed).toEqual([]);
    at(UNFIT_TELL_MS, unread);
    at(UNFIT_TELL_MS * 9, unread);
    expect(filed).toHaveLength(1);
    for (const word of ["galley", "bakery", unread.unknown, unread.mend]) expect(filed[0]).toContain(word);
    at(UNFIT_TELL_MS * 10, null);
    at(UNFIT_TELL_MS * 11, unread);
    at(UNFIT_TELL_MS * 12, unread);
    expect(filed).toHaveLength(2);
  });
});
