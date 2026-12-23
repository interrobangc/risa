// A slice's mark in a commit subject, built and read back (slice-subjects.ts, RISA-3424).
import { expect, it } from "vitest";
import { mergedSlices, revertedSlices, sliceIn, sliceMark, wholeMarks } from "./slice-subjects.ts";

it("reads the slices a tip merged from its merges' subjects, of its own topic alone (RISA-2808)", () => {
  const merged = mergedSlices(
    [
      "fix(t): three (slice 3, RISA-1)",
      "Merge branch 'slice/t/4' into prd/t",
      // Merged into a slice, not a slice merged.
      "chore(t): merge prd/t into slice/t/1",
      "fix(other): five (slice 5, RISA-2)",
    ],
    "t",
  );
  expect([...merged].sort()).toEqual([3, 4]);
  expect(mergedSlices(["chore(t): merge main into prd/t"], "t").size).toBe(0);
});

it("reads back each mark it builds, by every reading, with ids and without", () => {
  for (const ids of [[], ["RISA-9"], ["RISA-9", "RISA-12"]]) {
    const mark = sliceMark(3, ids);
    const subject = `feat(t)!: three ${mark}`;
    expect(wholeMarks(subject, "t")).toEqual([{ n: 3, text: mark }]);
    expect([...mergedSlices([subject], "t")]).toEqual([3]);
    expect(sliceIn(subject)).toBe(3);
    expect(wholeMarks(subject, "other")).toEqual([]);
  }
});

it("reads a mark with other words in it as each reader does", () => {
  /** @type {[string, number[], number[], number | null][]} */
  const cases = [
    ["fix(t): a (slice 3: the rest)", [], [3], 3],
    ["fix(t): a (slice 3", [], [3], 3],
    ["fix(t): a (slice 3, after the review)", [3], [3], 3],
    ["fix(t): a (slice 3a)", [], [], 3],
    ["fix(t): a (slice 3) and (slice 4)", [3, 4], [4], 3],
    ["fix(t): a (slices 3)", [], [], null],
    ["a (slice 3)", [], [], 3],
    ["fix(t): a (slice 0)", [0], [0], 0],
  ];
  for (const [subject, whole, merged, first] of cases)
    expect(
      [wholeMarks(subject, "t").map((m) => m.n), [...mergedSlices([subject], "t")], sliceIn(subject)],
      subject,
    ).toEqual([whole, merged, first]);
});

it("reads a redo's revert of its own topic", () => {
  const subjects = [
    "revert(t): slice 3 reruns on opus",
    "revert(u): slice 4 reruns on opus",
    "revert(t): slice 5",
  ];
  expect([...revertedSlices(subjects, "t")]).toEqual([3]);
});
