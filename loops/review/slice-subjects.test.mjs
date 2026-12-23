// The slice numbers read from commit subjects (slice-subjects.ts).
import { expect, it } from "vitest";
import { mergedSlices } from "./slice-subjects.ts";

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
