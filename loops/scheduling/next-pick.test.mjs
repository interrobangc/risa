// The choice between the picks (next-pick.ts): the project's own, with a resume due, and with this machine's
// work switch off. The pick's own rules are pick.test.mjs's.
import { describe, expect, it } from "vitest";
import { nextPick } from "./next-pick.ts";

const NOW = Date.parse("2026-03-04T12:00:00Z");
const OFF = "the work switch is off (machine config)";
/** A planned topic to start, and a claimed lane whose orchestrator died. */
const START = { topic: "bread", state: "planned", waiting: 1, waitingIds: ["BAK-1"] };
const LANE = { topic: "pies", state: "running", waiting: 1 };
const DIED = {
  worktrees: [{ name: "prd-pies", branch: "prd/pies" }],
  sessions: [{ name: "prd-pies", live: false, managed: true }],
};
const RESUME = { session: "prd-pies", worktree: "pies", why: "its reset passed" };
/** @param {any} facts @param {any} [how] */
const next = (facts, how = {}) =>
  nextPick({ now: NOW, ...facts }, { resume: null, lanes: [], workOff: null, ...how });
/** @param {any} choice */
const waits = (choice) => choice.reasons.filter((/** @type {any} */ r) => /^waits/.test(r.why));

describe("the choice between picks", () => {
  it("is the project's own pick on any machine with work on, claimed lanes or not", () => {
    for (const lanes of [[], ["pies"]]) {
      const { choice, laneCare } = next({ rows: [START] }, { lanes });
      expect([choice.action, choice.topic, laneCare]).toEqual(["start", "bread", false]);
    }
  });

  it("passes over a start or a plan refused here, with its why, for the next (RISA-5466)", () => {
    const buns = { ...START, topic: "buns", waitingIds: ["BAK-2"] };
    const cake = { topic: "cake", state: "to-write", waiting: 1 };
    const flan = { ...cake, topic: "flan" };
    const without = (/** @type {any} */ refused) => next({ rows: [START, buns, cake, flan], refused }).choice;
    const at = (/** @type {any} */ choice) => [choice.action, choice.topic];
    expect(at(without({}))).toEqual(["start", "bread"]);
    expect(at(without({ bread: "no tag" }))).toEqual(["start", "buns"]);
    expect(at(without({ bread: "no tag", buns: "held" }))).toEqual(["plan", "cake"]);
    const last = without({ bread: "no tag", buns: "held", cake: "held", flan: "held" });
    expect(last.action).toBe("none");
    expect(last.reasons).toContainEqual({ topic: "bread", why: "no tag" });
  });

  it("starts and reopens nothing with work off, naming the switch", () => {
    const { choice, pickReasons } = next({ rows: [START] }, { workOff: OFF });
    expect([choice.action, choice.why]).toEqual(["none", OFF]);
    expect(waits(choice)).toEqual([{ topic: "bread", why: `waits: ${OFF}` }]);
    expect(pickReasons).toEqual([]);
    const dead = next({ rows: [LANE, START], ...DIED }, { workOff: OFF, lanes: ["pies"] });
    expect([dead.choice.action, dead.laneCare]).toEqual(["none", false]);
  });

  it("puts a due resume first, and with work off lets through only a claimed lane's", () => {
    const facts = { rows: [LANE, START], ...DIED };
    const on = next(facts, { resume: RESUME });
    expect(on.choice).toMatchObject({ action: "resume", session: "prd-pies", worktree: "pies" });
    expect(waits(on.choice)[0]).toMatchObject({ topic: "pies" });
    const claimed = next(facts, { resume: RESUME, workOff: OFF, lanes: ["pies"] });
    expect([claimed.choice.action, claimed.laneCare]).toEqual(["resume", true]);
    const other = next(facts, { resume: RESUME, workOff: OFF });
    expect([other.choice.action, other.laneCare]).toEqual(["none", false]);
  });
});
