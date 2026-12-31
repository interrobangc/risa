// A session outside a lane that nothing brings back (step-side-down.ts, RISA-6101): which is told of, and once. All made up.
import { describe, expect, it } from "vitest";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnSides } from "./step-side-down.ts";

const codex = {
  cli: "codex",
  pid: 4242,
  started: "2027-01-15T02:00:00Z",
  dir: "/orchard/main",
  launchId: "l1",
};
const seen = (/** @type {any} */ record, /** @type {any} */ at = {}) => ({
  name: "hotfix-gate",
  record: { kind: "hotfix", ...codex, ...record },
  live: false,
  unknown: false,
  starting: false,
  ...at,
});

/** The step's ticks on one state, each on its RECORDS; how many messages each sent. */
function ticks(/** @type {any[][]} */ ...runs) {
  /** @type {any} */ const answers = {};
  const { door, calls, state } = fakeDoor(answers);
  const sent = runs.map((records) => {
    calls.length = 0;
    answers.mail = records.some((r) => r.unsent) ? "the hub is out" : undefined;
    actOnSides(
      records,
      { ...state.sideUp },
      { sessionSh: () => "/r/session.sh", kept: ["backlog"] },
      door,
      () => {},
    );
    return calls.filter(([name]) => name === "mail");
  });
  return { sent, counts: sent.map((s) => s.length), state };
}
const up = (/** @type {any} */ record = {}, /** @type {any} */ at = {}) => [
  seen(record, { live: true, ...at }),
];
const down = (/** @type {any} */ record = {}, /** @type {any} */ at = {}) => [seen(record, at)];

describe("a side session whose driver was killed", () => {
  it("is told of once, with the line that goes on with it, and again once it was up and fell again", () => {
    const { sent, counts, state } = ticks(up(), down(), down(), up({ pid: 5151 }), down({ pid: 5151 }));
    expect(counts).toEqual([0, 1, 0, 0, 1]);
    expect(sent[1][0][1]).toContain("/r/session.sh hotfix-gate --headless --cli codex --resume");
    expect(sent[4][0]).not.toEqual(sent[1][0]);
    expect(state).toEqual({});
  });

  it("is told of again when the message didn't go, and under the same id", () => {
    const { sent, counts } = ticks(up(), down({}, { unsent: true }), down(), down());
    expect(counts).toEqual([0, 1, 1, 0]);
    expect(sent[2]).toEqual(sent[1]);
  });

  it("is remembered through a tick that can't tell, or in which it is on its way up", () => {
    expect(ticks(up(), down({}, { unknown: true }), down({}, { starting: true }), down()).counts).toEqual([
      0, 0, 0, 1,
    ]);
  });

  it.each([
    ["never seen up", [down()]],
    ["ended", [up(), down({ ended: "2027-01-15T03:00:00Z" })]],
    ["signed off", [up(), down({ bye: "2027-01-15T03:00:00Z" })]],
    ["a lane's", [up({ kind: "prd" }), down({ kind: "prd" })]],
    ["one its program keeps up itself", [up({ cli: undefined }), down({ cli: undefined })]],
    ["an area's lead", [up({ kind: "backlog", role: "lead" }), down({ kind: "backlog", role: "lead" })]],
    [
      "the kept backlog session",
      [up({ kind: "backlog" }, { name: "backlog" }), down({ kind: "backlog" }, { name: "backlog" })],
    ],
    ["an old one of a program nobody knows", [[], down({ cli: "abacus", ended: "2027-01-15T03:00:00Z" })]],
    ["gone with its record", [up(), []]],
  ])("is not told of when it is %s", (_, runs) => {
    expect(ticks(...runs).counts.at(-1)).toBe(0);
  });

  it("is told of when it is a researcher", () => {
    const r = { kind: "backlog", role: "researcher" };
    const at = { name: "researcher-moss" };
    expect(ticks(up(r, at), down(r, at)).counts).toEqual([0, 1]);
  });
});
