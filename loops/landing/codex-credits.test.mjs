import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { noteVerdict } from "./codex-credits.ts";

afterEach(() => vi.restoreAllMocks());

test("a credits mark that can't be read is named on stderr; an absent one is not", () => {
  const dir = testTempDir("codex-credits-");
  const said = vi.spyOn(console, "error").mockImplementation(() => {});
  const review = (mark) =>
    noteVerdict({ state: "clean" }, { mark, log: join(dir, "run.log"), branch: "prd/orchard", pr: 7 });

  expect(review(join(dir, "absent.json"))).toBeNull();
  expect(said).not.toHaveBeenCalled();

  const mark = join(dir, "mark.json");
  mkdirSync(mark);
  // A folder can't be removed as the mark either, so the call itself fails after the line.
  expect(() => review(mark)).toThrow();
  expect(said).toHaveBeenCalledWith(expect.stringContaining(`can't read the mark ${mark}`));
});
