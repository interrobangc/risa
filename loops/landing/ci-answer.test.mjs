// What a CI verdict means for a landing (ci-answer.ts), on plain values: no GitHub, no git. The asking, the
// rerun and the time limit are ci-check.test.mjs's.
import { describe, expect, it } from "vitest";
import { blamedAnswer, verdictAnswer } from "./ci-answer.ts";

const ONE = { job: "unit", file: "loops/one.test.mjs", name: "adds", message: "expected 2, got 3" };
const TWO = { job: "unit", file: "loops/two.test.mjs", name: "removes" };
const message = (/** @type {any} */ f) => f.message ?? null;
const says = (/** @type {string} */ kind, more = {}) =>
  verdictAnswer({ ranTier: "unit", ...more }, kind, message);

describe("a verdict that says it by itself", () => {
  it("green passes, at the tier it ran", () => {
    expect(says("green")).toMatchObject({
      result: "passed",
      note: "green at unit",
      findings: [],
      others: [],
    });
  });

  it("a flake passes, and names its tests", () => {
    expect(says("flake", { flaky: [ONE] })).toMatchObject({
      result: "passed",
      findings: [],
      others: [{ where: ONE.file, what: expect.stringContaining("flaky") }],
    });
  });

  it("a run that died is a fault, naming its jobs where it knows them", () => {
    expect(says("infra", { infra: { jobs: ["unit (1)", "unit (2)"] } })).toEqual({
      fault: "unit (1), unit (2)",
    });
    expect(says("infra")).toEqual({ fault: "the run died" });
  });

  it("a kind it can't read is no pass", () => {
    expect(says("purple")).toMatchObject({ result: "not-run", note: expect.stringContaining("purple") });
  });

  it.each(["file", "brake"])("%s waits for whose the failures are", (kind) => {
    expect(says(kind)).toBeNull();
  });
});

describe("a verdict whose failures are placed", () => {
  const none = { partial: false, setup: [], devFailures: [], branchFailures: [], unknown: [], starved: [] };
  const placed = (/** @type {any} */ split, more = {}, { kind = "file", clean = true, code = 0 } = {}) =>
    /** @type {any} */ (
      blamedAnswer(
        {
          ...{ verdict: { ranTier: "unit", ...more }, kind, why: "exit 7", code, clean },
          split: split && { ...none, ...split },
        },
        message,
      )
    );
  const where = (/** @type {{ where: string }[]} */ list) => list.map((f) => f.where);

  it("the branch's own fail it, with their messages, the trunk's and the flakes beside", () => {
    const a = placed(
      { branchFailures: [ONE], devFailures: [{ ...TWO, item: "B-7" }] },
      { flaky: [{ ...ONE, file: "loops/flaky.test.mjs" }] },
    );
    expect(a.result).toBe("failed");
    expect(a.findings).toEqual([{ where: ONE.file, what: "adds: expected 2, got 3" }]);
    expect(where(a.others)).toEqual([TWO.file, "loops/flaky.test.mjs"]);
    expect(a.others[0].what).toContain("B-7");
  });

  it("the trunk's alone pass", () => {
    const a = placed({ devFailures: [{ ...TWO, item: null }] });
    expect(a).toMatchObject({ result: "passed", findings: [] });
    expect(where(a.others)).toEqual([TWO.file]);
  });

  it("the trunk's on the brake list fails it, and isn't listed twice", () => {
    const brake = { jobs: [], tests: [], files: [TWO.file] };
    const a = placed({ devFailures: [{ ...TWO, item: "B-7" }] }, { brake }, { kind: "brake" });
    expect(a).toMatchObject({ result: "failed", others: [] });
    expect(where(a.findings)).toEqual([TWO.file]);
    expect(a.findings[0].what).toContain("B-7");
  });

  it("one of unknown owner fails it, and says when it passed once on the trunk", () => {
    const a = placed({ unknown: [ONE, { ...TWO, passedOnTrunk: true }] });
    expect(a.result).toBe("failed");
    expect(a.findings.map((/** @type {any} */ f) => f.what.includes("passed once on the trunk"))).toEqual([
      false,
      true,
    ]);
  });

  it("a list cut short fails it", () => {
    expect(placed({ partial: true })).toMatchObject({ result: "failed", findings: [{ where: "the run" }] });
  });

  it("a starved runner or a dead setup step alone is a fault; beside a failure it is only listed", () => {
    const setup = [{ job: "e2e", step: "install" }];
    const { fault } = placed({ starved: [TWO], setup });
    expect(fault).toContain(TWO.file);
    expect(fault).toContain("the e2e job");
    const a = placed({ branchFailures: [ONE], setup });
    expect(where(a.findings)).toEqual([ONE.file]);
    expect(where(a.others)).toEqual(["the e2e job"]);
  });

  it("a blame that ended badly and names nothing is no pass", () => {
    const a = placed({}, {}, { clean: false, code: 9 });
    expect(a).toMatchObject({ result: "not-run", note: expect.stringContaining("exit 9") });
  });

  describe("that can't be placed", () => {
    it.each([
      ["its tests", { tests: [ONE], files: [TWO.file], jobs: ["unit"] }, [ONE.file]],
      ["else its files", { tests: [], files: [TWO.file], jobs: ["unit"] }, [TWO.file]],
      ["else its jobs", { tests: [], files: [], jobs: ["unit"] }, ["the unit job"]],
    ])("fails it, naming %s and why", (_, failed, named) => {
      const a = placed(null, { failed });
      expect(a).toMatchObject({ result: "failed", note: expect.stringContaining("exit 7") });
      expect(where(a.findings)).toEqual(named);
    });
  });
});
