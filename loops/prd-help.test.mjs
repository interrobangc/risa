// `prd.sh help` lists `report` and `research`, which bin/risa routes before prd.sh.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const PRD_SH = new URL("./prd.sh", import.meta.url).pathname;

describe("prd.sh help", () => {
  const out = spawnSync("bash", [PRD_SH, "help"], { encoding: "utf8" }).stdout;
  it("prints a report line", () => {
    expect(out).toMatch(/^ {4}report "<what>"/m);
  });
  it("the review line names --reply (RISA-1596)", () => {
    expect(out).toMatch(/^ {4}review <topic\|branch> .*--reply <threadId> <text>/m);
  });
  it("prints a research line", () => {
    expect(out).toMatch(/^ {4}research list/m);
    expect(out).toMatch(/^ {4}research append <topic>/m);
  });
});
