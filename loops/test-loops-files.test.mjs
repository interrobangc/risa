// test-loops-files.mjs: the loops/ modules the dispatcher fixtures copy come from the
// import graph, not from a list each fixture keeps (RISA-1472). The graph tests run on a
// throwaway tree of fictional modules in the OS temp dir.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { ROOT, relativeImports } from "./test-backlog-files.mjs";
import { copyLoops, loopsFiles } from "./test-loops-files.mjs";
import { testTempDir } from "./test-temp.mjs";

/** Writes FILES (path from DIR: source) under DIR. */
const tree = (/** @type {string} */ dir, /** @type {Record<string, string>} */ files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
};

describe("loopsFiles", () => {
  it("holds every loops/ module dispatch.mjs reaches, and their imports", () => {
    const files = loopsFiles();
    expect(files).toEqual(
      expect.arrayContaining(["dispatch.mjs", "dispatch-pick.mjs", "ask.mjs", "bye.mjs"]),
    );
    expect(files.some((f) => f.includes(".test."))).toBe(false);
    // Closed: each listed module's loops/ imports are listed too.
    const loops = join(ROOT, "loops");
    for (const f of files)
      for (const spec of relativeImports(join(loops, f))) {
        const rel = relative(loops, join(loops, spec));
        if (!rel.startsWith("..") && existsSync(join(loops, rel)))
          expect(files, `${f} imports ${rel}`).toContain(rel);
      }
  });

  it("follows static, dynamic and side-effect imports, through backlog/ too, so a new module needs no list", () => {
    const root = testTempDir("loops-files-");
    tree(root, {
      "loops/dispatch.mjs": 'import { a } from "./a.mjs";\nconst b = await import("./b.mjs");\n',
      "loops/a.mjs": 'import "../backlog/x.mjs";\nexport const a = 1;\n',
      "loops/b.mjs": "export const b = 2;\n",
      "loops/c.mjs": "export const c = 3;\n",
      "loops/unused.mjs": "export const u = 4;\n",
      "loops/run.sh": "#!/bin/sh\n",
      "backlog/x.mjs": "import { c } from '../loops/c.mjs';\n",
    });
    const opts = { root, roots: ["loops/dispatch.mjs"] };
    expect(loopsFiles(opts)).toEqual(["a.mjs", "b.mjs", "c.mjs", "dispatch.mjs"]);
    expect(loopsFiles({ ...opts, extra: ["run.sh"] })).toEqual([
      "a.mjs",
      "b.mjs",
      "c.mjs",
      "dispatch.mjs",
      "run.sh",
    ]);
    // A new import in the dispatcher's graph is copied with no edit here or in any fixture.
    tree(root, {
      "loops/b.mjs": 'export { d } from "./d.mjs";\n',
      "loops/d.mjs": "export const d = 5;\n",
    });
    expect(loopsFiles(opts)).toContain("d.mjs");
    const repo = testTempDir("loops-files-repo-");
    expect(copyLoops(repo, opts)).toEqual(["a.mjs", "b.mjs", "c.mjs", "d.mjs", "dispatch.mjs"]);
    expect(readFileSync(join(repo, "loops/b.mjs"), "utf8")).toBe('export { d } from "./d.mjs";\n');
  });

  it("copies this checkout's dispatcher graph into a repo's loops/", () => {
    const repo = testTempDir("loops-files-repo-");
    const copied = copyLoops(repo, { extra: ["prd.sh"] });
    expect(copied).toEqual(loopsFiles({ extra: ["prd.sh"] }));
    expect(readdirSync(join(repo, "loops")).sort()).toEqual(copied);
    expect(readFileSync(join(repo, "loops/dispatch.mjs"), "utf8")).toBe(
      readFileSync(join(ROOT, "loops/dispatch.mjs"), "utf8"),
    );
  });
});

describe("the dispatcher fixtures", () => {
  it("keep no hand-written list of loops/ modules", () => {
    const names = readdirSync(join(ROOT, "loops"))
      .filter((f) => f.endsWith(".mjs") && !f.includes(".test."))
      .map((f) => f.replace(".", "\\."));
    // Two module names side by side (a list), or a copy of one loops/ file by its name.
    const name = `["'\`](?:${names.join("|")})["'\`]`;
    const listed = new RegExp(`${name}\\s*,\\s*${name}`);
    const copied = new RegExp(`copyFileSync\\([^;]*${name}`);
    const fixtures = [
      "dispatch-fixture.mjs",
      "dispatch-context.test.mjs",
      "dispatch-restart.test.mjs",
      "bye.test.mjs",
    ];
    const offenders = fixtures.filter((f) => {
      const text = readFileSync(join(ROOT, "loops", f), "utf8");
      return listed.test(text) || copied.test(text);
    });
    expect(offenders).toEqual([]);
  });
});
