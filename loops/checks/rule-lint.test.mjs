// checks/rule-lint.ts: the swallowed-catch rule through a project's own ESLint (RISA-2328).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { projectLint } from "./rule-lint.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

// Risa's own dev copy of ESLint stands in for the project's.
const RISA_ESLINT = new URL("../../package.json", import.meta.url).pathname;

const SILENT = "export const f = () => {\n  try {\n    return 1;\n  } catch {}\n};\n";

// A project rule that throws whenever ESLint runs it: proof it never ran.
const BOOM_CONFIG = `const boom = { create() { throw new Error("boom ran"); } };
export default [{
  plugins: { orchard: { rules: { boom } } },
  rules: { "no-unused-vars": "error", "orchard/boom": "error" },
}];
`;

/** A temp project whose own config turns no-unused-vars on, holding FILES (path → text). */
const project = (files, config = 'export default [{ rules: { "no-unused-vars": "error" } }];\n') => {
  const dir = testTempDir("rule-lint-");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "orchard", type: "module" }));
  writeFileSync(join(dir, "eslint.config.mjs"), config);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
};

describe("projectLint", () => {
  it("fails a silent catch in a module, naming its file, and none in a test file", async () => {
    const dir = project({ "src/pick.mjs": SILENT, "src/pick.test.mjs": SILENT });
    const failures = await projectLint(dir, { eslintFrom: RISA_ESLINT });
    expect(failures.map((f) => [f.check, f.path])).toEqual([["silent-catch", "src/pick.mjs"]]);
  });

  it("runs none of the project's own rules, keeping only the silent catch", async () => {
    const files = { "src/pick.mjs": `const unused = 1;\n${SILENT}`, "src/clean.mjs": "export {};\n" };
    const dir = project(files, BOOM_CONFIG);
    const failures = await projectLint(dir, { eslintFrom: RISA_ESLINT });
    expect(failures.map((f) => [f.path, f.why])).toEqual([["src/pick.mjs", "line 5: a silent catch"]]);
  });

  it("reports its findings when the project's config already defines a risa plugin (RISA-3034)", async () => {
    const config = `const risa = { rules: { other: { create: () => ({}) } } };
export default [{ plugins: { risa }, rules: { "risa/other": "error" } }];
`;
    const dir = project({ "src/pick.mjs": SILENT }, config);
    const failures = await projectLint(dir, { eslintFrom: RISA_ESLINT });
    expect(failures.map((f) => [f.path, f.why])).toEqual([["src/pick.mjs", "line 4: a silent catch"]]);
  });

  it("runs every rule when the project's ESLint has no ruleFilter option", async () => {
    const dir = project({ "src/pick.mjs": SILENT });
    mkdirSync(join(dir, "node_modules/eslint"), { recursive: true });
    writeFileSync(
      join(dir, "node_modules/eslint/index.js"),
      `exports.ESLint = class {
  constructor(o) { if (o.ruleFilter) throw new Error("Invalid Options:\\n- Unknown options: ruleFilter"); }
  async lintFiles() {
    return [{ filePath: __dirname + "/../../src/pick.mjs", messages: [{ ruleId: "risa-rules/silent-catch", line: 4, message: "" }] }];
  }
};
`,
    );
    const failures = await projectLint(dir);
    expect(failures.map((f) => [f.path, f.why])).toEqual([["src/pick.mjs", "line 4: a silent catch"]]);
  });

  it("fails a file that doesn't parse, naming it", async () => {
    const dir = project({ "src/broken.mjs": "export const = ;\n" });
    const failures = await projectLint(dir, { eslintFrom: RISA_ESLINT });
    expect(failures.map((f) => f.path)).toEqual(["src/broken.mjs"]);
  });

  it("runs nothing when checks.off names silent-catch, and fails once with no ESLint", async () => {
    const dir = project({ "src/pick.mjs": SILENT });
    expect(await projectLint(dir, { off: ["silent-catch"], eslintFrom: RISA_ESLINT })).toEqual([]);
    expect(await projectLint(dir)).toHaveLength(1);
  });
});
