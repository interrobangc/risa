// A session outside a lane that nothing brings back (step-side-down.ts, RISA-6101): which is told of, and once. All made up.
import { describe, expect, it } from "vitest";
import { fakeDoor } from "./step-door-fixture.ts";
import { SERVICE_BACK_MS, actOnSides } from "./step-side-down.ts";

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
      records.filter((r) => !r.unread),
      { ...state },
      {
        sessionSh: () => "/r oak/session.sh",
        kept: ["backlog"],
        named: new Set(records.map((r) => r.name)),
        rotating: (r) => r.record.rotating === "now",
        mute: records.some((r) => r.mute),
        now: records.find((r) => r.at)?.at ?? 0,
      },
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
    expect(sent[1][0][1]).toContain("'/r oak/session.sh' hotfix-gate --headless --cli codex --resume --");
    const ids = [sent[1], sent[4]].map(([call]) => call[2]?.storeId);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBeTruthy();
    expect(ids[1]).not.toBe(ids[0]);
    expect(state).toEqual({});
  });

  it("is told of again when the message didn't go, and under the same id", () => {
    const { sent, counts } = ticks(up(), down({}, { unsent: true }), down(), down());
    expect(counts).toEqual([0, 1, 1, 0]);
    expect(sent[1][0][2]?.storeId).toBeTruthy();
    expect(sent[2]).toEqual(sent[1]);
  });

  it("is told of with the options it was opened with", () => {
    const { sent } = ticks(up(), down({ managed: true, auto: true }));
    expect(sent[1][0][1]).toContain("--cli codex --managed --auto --resume --");
  });

  it.each([
    ["it was seen up only while the hub was down", [up({}, { mute: true }), down()]],
    ["it fell while the hub was down", [up(), down({}, { mute: true }), down()]],
    [
      "it fell while the hub was down and was up again before",
      [up(), down({}, { mute: true }), up({ pid: 5151 }, { mute: true }), up({ pid: 5151 })],
    ],
    ["its record couldn't be read for a tick", [up(), down({}, { unread: true }), down()]],
    ["a rotation from long ago left its mark", [up(), down({ rotating: "now" }), down({ rotating: "ago" })]],
  ])("is told of once it can be, though %s", (_, runs) => {
    const { counts } = ticks(...runs);
    expect(counts.at(-1)).toBe(1);
    expect(counts.slice(0, -1).every((n) => n === 0)).toBe(true);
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
    ["a tab's of a program with a service", [up({ cli: undefined }), down({ cli: undefined })]],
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

  // RISA-6327
  it("is told of once it stayed down, when its program's service may bring it back", () => {
    const claude = { kind: "backlog", role: "researcher", cli: undefined, headless: true };
    const at = (/** @type {number} */ ms) => ({ name: "researcher-moss", at: ms });
    const last = 1000 + SERVICE_BACK_MS;
    const { sent, counts, state } = ticks(
      up(claude, at(500)),
      down(claude, at(1000)),
      down(claude, { ...at(last), unknown: true }),
      down(claude, at(last - 1)),
      down(claude, at(last)),
      down(claude, at(last + 1)),
    );
    expect(counts).toEqual([0, 0, 0, 0, 1, 0]);
    expect(sent[4][0][1]).toContain("'/r oak/session.sh' researcher-moss --headless --resume --");
    expect(state).toEqual({});
    const back = ticks(
      up(claude, at(500)),
      down(claude, at(1000)),
      up(claude, at(last)),
      down(claude, at(last + 1)),
    );
    expect(back.counts).toEqual([0, 0, 0, 0]);
  });

  it("is told of when it is a researcher", () => {
    const r = { kind: "backlog", role: "researcher" };
    const at = { name: "researcher-moss" };
    expect(ticks(up(r, at), down(r, at)).counts).toEqual([0, 1]);
  });
});
