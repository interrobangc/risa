// The code-review record (skeptic-placement): the store's `code` kind and the findings it keeps.
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FINDING_LEVELS, parseFindings } from "./findings.ts";
import { listRecords } from "./record-store.ts";
import { formatRecords, recordVerdict } from "./records.ts";
import { tempDir } from "../test-support/test-temp.mjs";

const TIP = "a".repeat(40);
const OTHER = "b".repeat(40);

let root, dir;
beforeAll(() => {
  root = tempDir("skeptic-code-test-");
});
beforeEach(() => {
  dir = mkdtempSync(join(root, "store-"));
});

const code = (over = {}) =>
  recordVerdict(dir, {
    kind: "code",
    verdict: "go",
    why: "holds up",
    topic: "t",
    tip: TIP,
    round: 1,
    ...over,
  });

describe("the code record", () => {
  it("records a go and blockers with their tip and round, and lists them", () => {
    expect(code()).toMatchObject({ kind: "code", verdict: "go", tip: TIP, round: 1 });
    expect(code({ verdict: "blockers", round: 2 })).toMatchObject({ verdict: "blockers", round: 2 });
    expect(formatRecords(listRecords(dir))).toContain("code round 2 @aaaaaaa: blockers");
  });

  it("keeps every finding of the answer and counts them, a go with no blocker (RISA-2748)", () => {
    const answer = [
      "go",
      "holds up",
      "follow-up loops/a.mjs:3 FIRST",
      "- **follow-up:** `loops/b.mjs:9` SECOND",
      "test-pruning loops/a.test.mjs:1 shrink it",
    ].join("\n");
    const findings = parseFindings(answer);
    expect(findings.map((f) => f.what)).toEqual(["FIRST", "SECOND", "shrink it"]);
    expect(findings[1].where).toBe("loops/b.mjs:9");
    expect(code({ findings }).findings).toHaveLength(3);
    expect(formatRecords(listRecords(dir))).toContain("@aaaaaaa (2 follow-ups, 1 test-pruning): go");
    const blocker = parseFindings(
      "blockers\nthe blocker in the why line is not a finding\nblocker loops/c.mjs:4 swallowed failure",
    );
    expect(blocker).toHaveLength(1);
    expect(parseFindings("go\nwhy\n1. follow-up loops/a.mjs:3 numbered")).toHaveLength(1);
    expect(parseFindings("go\nfollow-up a.mjs:1 x\nfollow-up b.mjs:2 y")).toHaveLength(2);
    expect(() => parseFindings("go\nwhy\nfollow-up loops/a.mjs:3")).toThrow(/don't read as/);
    expect(() => parseFindings("go\nwhy\nfollow up loops/a.mjs:3 spaced")).toThrow(/don't read as/);
    expect(() => code({ findings: blocker })).toThrow(/record blockers/);
    expect(() => code({ verdict: "blockers", findings: findings })).toThrow(/at least one blocker/);
    expect(code({ verdict: "blockers", findings: blocker }).findings).toEqual(blocker);
  });

  it("stops on a line opening with a level word that isn't a finding, the why line too (RISA-2755)", () => {
    const why = /why line never opens with a level word/;
    expect(() => parseFindings("go\nfollow-up loops/a.mjs:3")).toThrow(/: follow-up loops\/a\.mjs:3$/);
    expect(() => parseFindings("go\nfollow-up only: one thing")).toThrow(why);
    const past = () => parseFindings("go\nwhy\nfollow-up only: one thing");
    expect(past).toThrow(/don't read as/);
    expect(past).not.toThrow(why);
    expect(() => parseFindings("go\nwhy\nBlockers from round 1 are fixed")).toThrow(/don't read as/);
    for (const level of FINDING_LEVELS)
      for (const word of [level, `${level}s`, level.replaceAll("-", " ")])
        expect(() => parseFindings(`go\nwhy\n${word} nothing`)).toThrow(/don't read as/);
    for (const near of ["test-prune loops/a.mjs:3 x", "test pruned loops/a.mjs:3 x", "followups a.mjs:1 x"])
      expect(() => parseFindings(`go\nwhy\n${near}`)).toThrow(/don't read as/);
    const places = ["bin/risa", "`a.mjs`:3", "a.mjs:3-9", "`.gitignore`", "a.mjs:3:"];
    const read = parseFindings(["go", "why", ...places.map((p) => `follow-up ${p} x`)].join("\n"));
    expect(read.map((f) => f.where)).toEqual(["bin/risa", "a.mjs:3", "a.mjs:3-9", ".gitignore", "a.mjs:3"]);
  });

  it("reads a finding's optional slice, and refuses a blocker with none when the brief listed slices (RISA-2117)", () => {
    const [named, old] = parseFindings(
      "blockers\nwhy\nblocker loops/a.mjs:3 slice 2: x\nblocker loops/b.mjs:4 no slice here",
    );
    expect(named).toEqual({ level: "blocker", where: "loops/a.mjs:3", slice: 2, what: "x" });
    expect(old).toEqual({ level: "blocker", where: "loops/b.mjs:4", what: "no slice here" });
    const blockers = (findings, slices) => code({ verdict: "blockers", findings, slices });
    expect(() => blockers([named, old], [1, 2])).toThrow(/names its slice/);
    expect(() => blockers([{ ...named, slice: 3 }], [1, 2])).toThrow(/names slice 3/);
    expect(blockers([named, old], null).findings).toHaveLength(2);
    expect(listRecords(dir)).toHaveLength(1);
  });

  it.each([
    ["a short tip", { tip: "abc1234" }, /full tip/],
    ["no round", { round: null }, expect.objectContaining({ code: "round" })],
    ["round 4", { round: 4 }, expect.objectContaining({ code: "round-4" })],
  ])("refuses %s and records nothing", (_, over, error) => {
    expect(() => code(over)).toThrow(error);
    expect(listRecords(dir)).toEqual([]);
  });

  it("takes an override only after a round-2 blockers for the same tip, its why naming a backlog id", () => {
    const override = (over = {}) =>
      code({ verdict: "override", round: null, why: "RISA-77 filed urgent", ...over });
    expect(() => override()).toThrow(/round-2 blockers/);
    code({ verdict: "blockers", round: 2, tip: OTHER });
    expect(() => override()).toThrow(/round-2 blockers/);
    code({ verdict: "blockers", round: 2 });
    expect(() => override({ why: "lands anyway" })).toThrow(/backlog id/);
    expect(override()).toMatchObject({ verdict: "override", tip: TIP });
  });
});
