// The finish step's pick of topics and its act (step-finish.ts) on a fake door: no folder, no process. Its
// decision is finish.test.mjs's, a whole tick of it finish-tick.test.mjs's.
import { describe, expect, it } from "vitest";
import { failedKey, finishPick } from "./finish.ts";
import { GitUnread } from "./finish-facts.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnFinish, finishFirst, leftTopics, readOrWait } from "./step-finish.ts";

const act = /** @type {const} */ ({ kind: "act", topic: "a", end: ["prd-a"], rm: true, why: "landed" });
const report = /** @type {any} */ ({
  kind: "report",
  topic: "a",
  key: "a\tcode\tabc",
  reasons: [],
  why: "tail",
});
const candidate = (/** @type {any} */ decision) => ({ topic: "a", tip: "abc", name: "a-tree", decision });

/** @param {any} decision @param {{ reported?: string[], answers?: Parameters<typeof fakeDoor>[0] }} [more] */
const finish = (decision, { reported = [], answers = {} } = {}) => {
  const fake = fakeDoor(answers, { finish: { reported } });
  /** @type {string[]} */ const lines = [];
  const candidates = [candidate(decision)];
  const picked = decision ? candidates[0] : null;
  const acted = actOnFinish(picked, { candidates, reported }, fake.door, (l) => lines.push(l));
  return { acted, lines, calls: fake.calls, reported: fake.state.finish?.reported };
};

describe("the finish step", () => {
  it("looks at the topics with a worktree, a slot or a row not done, row order first, never a standing one", () => {
    const rows = [
      { topic: "z", flags: [] },
      { topic: "gone", flags: ["done"] },
      { topic: "keep", flags: ["standing"] },
    ];
    const left = leftTopics(rows, new Set(["t", "gone", "keep"]), new Set(["s", "plan-p", "slice/x", ""]));
    expect(left).toEqual(["z", "gone", "t", "s"]);
  });

  it("finishes the picked topic by its worktree's name and says each line of its report", () => {
    const answers = { finished: { ok: true, ended: ["prd-a"], filed: true, report: "done\nrm: gone" } };
    const { acted, lines, calls, reported } = finish(act, { answers });
    expect([acted, calls, reported]).toEqual([true, [["finish", "act", "a-tree"]], []]);
    expect(lines).toEqual(["finish: done", "  rm: gone"]);
  });

  it("keeps the key of a report filed, and of an act that failed; not one that wasn't filed", () => {
    expect(finish(report).reported).toEqual([report.key]);
    const unfiled = { finished: { ok: true, ended: [], filed: false, report: "kept" } };
    const not = finish(report, { answers: unfiled });
    expect([not.reported, not.lines]).toEqual([[], ["finish: kept (its report wasn't filed)"]]);
    const failed = { finished: { ok: false, ended: [], filed: true, report: "rm failed" } };
    expect(finish(act, { answers: failed }).reported).toEqual([failedKey("a", "abc")]);
  });

  it("goes on to the next topic past a report that couldn't be filed, and keeps it for the next tick (RISA-5585)", () => {
    const both = [candidate(report), { ...candidate({ ...act, topic: "b" }), topic: "b", name: "b-tree" }];
    const fake = fakeDoor({}, { finish: { reported: [] } });
    // applyFinish's own answers: a report unfiled isn't ok, and B's act goes well.
    /** @type {typeof fake.door.finish} */
    const finish = (d, name) => {
      const did = fake.door.finish(d, name);
      return d.kind === "report" ? { ...did, ok: false, filed: false, report: "kept" } : did;
    };
    const door = { ...fake.door, finish };
    const next = (/** @type {any[]} */ left) => finishPick(left, { reported: [] });
    expect(finishFirst(next, { candidates: both, reported: [] }, door, () => {})).toBe(true);
    expect(fake.calls).toEqual([
      ["finish", "report", "a-tree"],
      ["finish", "act", "b-tree"],
    ]);
    expect(fake.state.finish?.reported).toEqual([]);
    // The next tick, B gone, files it.
    expect(finishFirst(next, { candidates: [both[0]], reported: [] }, fake.door, () => {})).toBe(true);
    expect(fake.state.finish?.reported).toEqual([report.key]);
  });

  it("lets a topic that can't be read wait, holding up no other (RISA-5585)", () => {
    const read = (/** @type {string} */ topic) => {
      if (topic === "hung") throw new GitUnread("git status gave no answer in 120 s");
      return { ...candidate(act), topic };
    };
    /** @type {string[]} */ const said = [];
    const both = ["hung", "b"].map((t) => readOrWait(t, read, (l) => said.push(l)));
    expect(both.map((c) => c.decision?.kind)).toEqual(["wait", "act"]);
    expect(both[0]?.decision?.why).toContain("no answer in 120 s");
    expect(finishPick(both, { reported: [] })?.topic).toBe("b");
    expect(said).toEqual([expect.stringMatching(/^finish: hung waits .*no answer in 120 s/)]);
    // Any other fault is the step's own, not taken for an unread topic.
    const broken = () => {
      throw new Error("a bug");
    };
    expect(() => readOrWait("a", broken)).toThrow("a bug");
  });

  it("drops a key whose topic is no candidate any more, with nothing to finish", () => {
    const { acted, calls, reported } = finish(null, { reported: ["a\tcode\tabc", "old\tcode\tdef"] });
    expect([acted, calls, reported]).toEqual([false, [], ["a\tcode\tabc"]]);
  });
});
