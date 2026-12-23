// Whether a start marks its topic's row builder (builder-default.ts, RISA-4691), as the program: its rule
// is loops/planning/builder-default.test.mjs's, the write commands/new.test.mjs's.
// Tests ./builder-default.ts
import { join } from "node:path";
import { expect, it } from "vitest";
import { runGroup } from "../test-support/test-temp.mjs";

it("the command exits 2 with one line when the plan can't be read", () => {
  const cli = join(import.meta.dirname, "builder-default.ts");
  const folder = import.meta.dirname;
  const r = runGroup(process.execPath, [cli, "plan", "lamp", folder, "-", folder], { encoding: "utf8" });
  expect(r.status).toBe(2);
  expect(r.stdout).toBe("");
  expect(r.stderr.trim().split("\n")).toHaveLength(1);
});
