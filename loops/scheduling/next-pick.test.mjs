// The choice between the picks (next-pick.ts): at home, away from it, and with a resume due. The pick's own
// rules are pick.test.mjs's.
import { describe, expect, it } from "vitest";
import { nextPick } from "./next-pick.ts";
import { awayFacts } from "./offers.ts";

const NOW = Date.parse("2026-03-04T12:00:00Z");
const BLOCKED = "harbor is the home";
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
  nextPick({ now: NOW, ...facts }, { resume: null, lanes: [], homeBlocked: null, away: awayFacts, ...how });
/** @param {any} choice */
const waits = (choice) => choice.reasons.filter((/** @type {any} */ r) => /^waits/.test(r.why));

describe("the choice between picks", () => {
  it("is the project's own pick at home, claimed lanes or not", () => {
    for (const lanes of [[], ["pies"]]) {
      const { choice, laneCare } = next({ rows: [START] }, { lanes });
      expect([choice.action, choice.topic, laneCare]).toEqual(["start", "bread", false]);
    }
  });

  it("waits away from the home with no claimed lane, naming the home", () => {
    const { choice, pickReasons } = next({ rows: [START] }, { homeBlocked: BLOCKED });
    expect([choice.action, choice.why]).toEqual(["none", BLOCKED]);
    expect(waits(choice)).toEqual([{ topic: "bread", why: `waits: ${BLOCKED}` }]);
    expect(pickReasons).toEqual([]);
  });

  it("takes a claimed lane's reopen away from the home, and says what else waits", () => {
    const { choice, laneCare } = next(
      { rows: [LANE, START], ...DIED },
      { homeBlocked: BLOCKED, lanes: ["pies"] },
    );
    expect([choice.action, choice.topic, laneCare]).toEqual(["reopen", "pies", true]);
    // The claim is another topic's: its reopen waits as any other.
    const other = next({ rows: [LANE, START], ...DIED }, { homeBlocked: BLOCKED, lanes: ["bread"] });
    expect([other.choice.action, other.laneCare]).toEqual(["none", false]);
  });

  it("puts a due resume first, and holds it away from the home but for a claimed lane's", () => {
    const facts = { rows: [LANE, START], ...DIED };
    const home = next(facts, { resume: RESUME });
    expect(home.choice).toMatchObject({ action: "resume", session: "prd-pies", worktree: "pies" });
    expect(waits(home.choice)[0]).toMatchObject({ topic: "pies" });
    const claimed = next(facts, { resume: RESUME, homeBlocked: BLOCKED, lanes: ["pies"] });
    expect([claimed.choice.action, claimed.laneCare]).toEqual(["resume", true]);
    const away = next(facts, { resume: RESUME, homeBlocked: BLOCKED });
    expect([away.choice.action, away.laneCare]).toEqual(["none", false]);
  });

  it("gives the start the load gate alone holds, for the fleet to offer: at home, with nothing else to do", () => {
    const { choice, behindLoad } = next({ rows: [START], busy: true });
    expect([choice.action, behindLoad?.action, behindLoad?.topic]).toEqual(["none", "start", "bread"]);
    expect(next({ rows: [START] }).behindLoad).toBeNull();
    expect(next({ rows: [START], busy: true }, { homeBlocked: BLOCKED }).behindLoad).toBeNull();
    expect(next({ rows: [LANE, START], ...DIED, busy: true }, { resume: RESUME }).behindLoad).toBeNull();
  });
});
