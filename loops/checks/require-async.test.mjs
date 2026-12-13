// require-async.ts: a require()d module whose import graph holds a top-level await fails
// (RISA-2822). The fixtures are throwaway git repos of fictional modules.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { requireAsync } from "./require-async.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** A git repo holding FILES (path to text), all tracked. */
const repoOf = (/** @type {Record<string, string>} */ files) => {
  const dir = testTempDir("require-async-");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  runGroup("git", ["init", "-q"], { cwd: dir });
  runGroup("git", ["add", "-A"], { cwd: dir });
  return dir;
};

const A =
  'import { createRequire } from "node:module";\n' +
  "const require = createRequire(import.meta.url);\n" +
  'export const b = () => require("./b.mjs");\n';
const B = 'export { c } from "./c.mjs";\n';

describe("requireAsync", () => {
  it("fails a require whose target's import graph holds a top-level await, naming both, and passes without it", () => {
    const awaits = repoOf({
      "loops/a.mjs": A,
      "loops/b.mjs": B,
      "loops/c.mjs": "export const c = await Promise.resolve(1);\n",
    });
    expect(requireAsync(awaits)).toEqual([
      {
        check: "require-async",
        path: "loops/a.mjs",
        why: "requires loops/b.mjs, whose import graph holds a top-level await",
      },
    ]);
    const plain = repoOf({ "loops/a.mjs": A, "loops/b.mjs": B, "loops/c.mjs": "export const c = 1;\n" });
    expect(requireAsync(plain)).toEqual([]);
  });

  it("passes on Risa's own tree", () => {
    expect(requireAsync(ROOT)).toEqual([]);
  });
});
