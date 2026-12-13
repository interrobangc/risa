// The quick check's import-load (tooling-run.mjs's loadModules, RISA-1797): changed modules in a throwaway
// folder, imported in one child process; a cycle that throws at load or never settles is
// named, any other load failure only noted.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "./test-support/test-temp.mjs";
import { loadModules } from "./tooling-run.mjs";

const project = (files) => {
  const dir = testTempDir("load-modules");
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
};

describe("the quick check's import-load (RISA-1797)", () => {
  it("names a changed module whose import cycle reads a binding before it is set", () => {
    const dir = project({
      "a.mjs": 'import { b } from "./b.mjs";\nexport const a = 1;\n',
      "b.mjs": 'import { a } from "./a.mjs";\nexport const b = a + 1;\n',
    });
    const r = loadModules(["a.mjs"], dir);
    expect(r.cycles).toHaveLength(1);
    expect(r.cycles[0]).toMatch(/^a\.mjs: ReferenceError/);
  });

  it("fails a cycle whose top-level await waits on itself (exit 13)", () => {
    const dir = project({
      "a.mjs": 'import "./b.mjs";\nexport const a = 1;\n',
      "b.mjs": 'export const b = 1;\nawait import("./a.mjs");\n',
    });
    expect(loadModules(["a.mjs"], dir).cycles).toHaveLength(1);
  });

  it("only notes a browser module's global that Node lacks, a ReferenceError but no cycle", () => {
    const dir = project({ "browser-page.mjs": "export const origin = window.location.origin;\n" });
    const r = loadModules(["browser-page.mjs"], dir);
    expect(r.cycles).toEqual([]);
    expect(r.notes).toHaveLength(1);
  });

  it("only notes a module that fails for another reason, and skips tests and scripts", () => {
    const dir = project({
      "gone.mjs": 'import { x } from "./missing.mjs";\nexport const y = x;\n',
      "ok.mjs": "export const ok = 1;\n",
      "script.mjs": "throw new ReferenceError('a script, not a module');\n",
      "c.test.mjs": "export const t = undefinedThing;\n",
    });
    const r = loadModules(["gone.mjs", "ok.mjs", "script.mjs", "c.test.mjs", "notes.md"], dir);
    expect(r.cycles).toEqual([]);
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toMatch(/^gone\.mjs/);
  });
});

describe("the import-load when a later module exits (RISA-3738)", () => {
  it("keeps an earlier cycle's failure and fails the load when a later module calls process.exit", () => {
    const dir = project({
      "a.mjs": 'import { b } from "./b.mjs";\nexport const a = 1;\n',
      "b.mjs": 'import { a } from "./a.mjs";\nexport const b = a + 1;\n',
      "quits.mjs": "export const q = 1;\nprocess.exit(0);\n",
    });
    const r = loadModules(["a.mjs", "quits.mjs"], dir);
    expect(r.cycles.some((c) => /^a\.mjs: ReferenceError/.test(c))).toBe(true);
  });
});
