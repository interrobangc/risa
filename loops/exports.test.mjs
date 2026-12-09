// exports.test.mjs: the parts a project imports by the package's name (package.json
// `exports`), each import in a child node run from the repo root, where Node resolves
// the package's own name. The docs budget's own cases are in docs-budget.test.mjs.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { BUDGETS } from "./docs-budget.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);

/** Runs an ES module snippet in a child node from the repo root. */
const node = (/** @type {string} */ code) =>
  spawnSync("node", ["--input-type=module", "-e", code], { cwd: ROOT, encoding: "utf8" });

describe("the package's exports", () => {
  it("risa/ci/ci-runs.mjs gives VERDICT_VERSION and isVerdict", () => {
    const r = node(
      'const m = await import("risa/ci/ci-runs.mjs");' +
        "console.log(JSON.stringify([m.VERDICT_VERSION, typeof m.isVerdict]));",
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([1, "function"]);
  });

  it("risa/loops/docs-budget.mjs gives BUDGETS, writes nothing and exits 0", () => {
    const r = node('const m = await import("risa/loops/docs-budget.mjs"); globalThis.b = m.BUDGETS;');
    expect(r).toMatchObject({ status: 0, stdout: "", stderr: "" });
    const keys = node(
      'const m = await import("risa/loops/docs-budget.mjs"); process.stdout.write(JSON.stringify(m.BUDGETS));',
    );
    expect(JSON.parse(keys.stdout)).toEqual(BUDGETS);
  });

  it("risa/ci/verdict.fixtures/* names a fixture isVerdict accepts", () => {
    const r = node(
      'import { existsSync, readFileSync } from "node:fs";' +
        'import { fileURLToPath } from "node:url";' +
        'const { isVerdict } = await import("risa/ci/ci-runs.mjs");' +
        'const file = fileURLToPath(import.meta.resolve("risa/ci/verdict.fixtures/candidate-green.json"));' +
        'console.log(JSON.stringify([file, existsSync(file), isVerdict(JSON.parse(readFileSync(file, "utf8")))]));',
    );
    expect(r.stderr).toBe("");
    const [file, exists, valid] = JSON.parse(r.stdout);
    expect(file).toBe(join(ROOT, "ci", "verdict.fixtures", "candidate-green.json"));
    expect(exists).toBe(true);
    expect(valid).toBe(true);
  });
});
