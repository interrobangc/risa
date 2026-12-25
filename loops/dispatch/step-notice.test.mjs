// The move's notice (step-notice.ts) through a fake door: said once, one report at a time, and where it goes.
import { describe, expect, it } from "vitest";
import { HubDown } from "../store/hub-db.ts";
import { tellMail } from "./step-mail.ts";
import { UNFIT_TELL_MS, noticeOf, tellCheckout, tellMove } from "./step-notice.ts";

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

describe("the notice of mail no machine takes (RISA-5461)", () => {
  /** Machines that share one hub's reports, each with a state of its own. */
  const fleet = () => {
    /** @type {string[]} */
    const reports = [];
    const hub = { home: true };
    const machine = () => {
      /** @type {any} */
      const state = {};
      /** @type {string[]} */
      const said = [];
      const door = {
        update: (/** @type {(s: any) => void} */ change) => change(state),
        hubReports: () => reports,
        fileOnHub: (/** @type {string} */ text) =>
          hub.home ? { id: `a${reports.push(text)}`, at: NOW } : null,
      };
      /** One tick, with each session's untaken ids, the oldest first. */
      const tick = (/** @type {Record<string, string[]>} */ mail) =>
        tellMail(
          Object.entries(mail).map(([session, ids]) => ({ session, since: `the send of ${ids[0]}`, ids })),
          { project: "bakery", told: state.mailNotice ?? [], now: NOW },
          door,
          (l) => void said.push(l),
        );
      return { state, said, tick };
    };
    return { reports, hub, machine };
  };

  it("reports each session's once a wait, and says each tick that it couldn't", () => {
    const { reports, hub, machine } = fleet();
    const { state, said, tick } = machine();
    hub.home = false;
    tick({ backlog: ["x1"] });
    expect(state).toEqual({});
    expect(said[0]).toContain("no home");
    hub.home = true;
    tick({ backlog: ["x1"] });
    tick({ backlog: ["x1", "x2"], coordinator: ["y1"] });
    expect(reports.map((t) => /'s (\w+) session/.exec(t)?.[1])).toEqual(["backlog", "coordinator"]);
    expect(state).toEqual({ mailNotice: ["x1", "x2", "y1"] });
    tick({});
    expect(state).toEqual({});
    tick({ backlog: ["x3"] });
    expect(reports).toHaveLength(3);
  });

  it("isn't filed again by another lead, and is for a new wait whatever an old mark says", () => {
    const { reports, machine } = fleet();
    const [a, b] = [machine(), machine()];
    a.tick({ backlog: ["x1"] });
    // An older message reached the hub late: still the same wait.
    b.tick({ backlog: ["x0", "x1"] });
    expect(reports).toHaveLength(1);
    // Taken while B led; A leads again, its mark still the old wait's.
    a.tick({ backlog: ["x5"] });
    expect(reports).toHaveLength(2);
  });
});
