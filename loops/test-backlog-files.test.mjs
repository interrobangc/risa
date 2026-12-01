// test-backlog-files.mjs: the backlog/ modules a test repo needs come from the import
// graph, not from a list each fixture keeps (RISA-1304). The graph tests run on a
// throwaway tree of fictional modules in the OS temp dir.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { ROOT, backlogFiles, copyBacklog, relativeImports } from "./test-backlog-files.mjs";
import { testTempDir } from "./test-temp.mjs";

/** Writes FILES (path from DIR: source) under DIR. */
const tree = (/** @type {string} */ dir, /** @type {Record<string, string>} */ files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
};

describe("backlogFiles", () => {
  it("holds every backlog/ module this checkout's entry points import, and their imports", () => {
    const files = backlogFiles();
    expect(files).toEqual(
      expect.arrayContaining(["backlog.mjs", "plan-sync.mjs", "inbox-store.mjs", "lock.mjs"]),
    );
    expect(files.some((f) => f.includes(".test."))).toBe(false);
    // Closed: each listed module's backlog/ imports are listed too.
    const backlog = join(ROOT, "backlog");
    for (const f of files)
      for (const spec of relativeImports(join(backlog, f))) {
        const rel = relative(backlog, join(backlog, spec));
        if (!rel.startsWith("..") && existsSync(join(backlog, rel)))
          expect(files, `${f} imports ${rel}`).toContain(rel);
      }
  });

  it("follows static, dynamic and side-effect imports, through loops/ too, so a new module needs no list", () => {
    const root = testTempDir("backlog-files-");
    tree(root, {
      "backlog/backlog.mjs": 'import { a } from "./a.mjs";\nconst b = await import("./b.mjs");\n',
      "backlog/a.mjs": 'import "../loops/x.mjs";\nexport const a = 1;\n',
      "backlog/b.mjs": "export const b = 2;\n",
      "backlog/c.mjs": "export const c = 3;\n",
      "backlog/unused.mjs": "export const u = 4;\n",
      "loops/x.mjs": "import { c } from '../backlog/c.mjs';\n",
    });
    expect(backlogFiles({ root, roots: ["backlog/backlog.mjs"] })).toEqual([
      "a.mjs",
      "b.mjs",
      "backlog.mjs",
      "c.mjs",
    ]);
    // A new import inside backlog/ is copied with no edit here or in any fixture.
    tree(root, {
      "backlog/b.mjs": 'export { d } from "./d.mjs";\n',
      "backlog/d.mjs": "export const d = 5;\n",
    });
    expect(backlogFiles({ root, roots: ["backlog/backlog.mjs"] })).toContain("d.mjs");
  });

  it("copies them into a repo's backlog/, leaving a stubbed command alone with cli false", () => {
    const repo = testTempDir("backlog-files-repo-");
    mkdirSync(join(repo, "backlog"));
    writeFileSync(join(repo, "backlog/backlog.mjs"), "// stub\n");
    const copied = copyBacklog(repo, { cli: false });
    expect(copied).not.toContain("backlog.mjs");
    expect(readdirSync(join(repo, "backlog")).sort()).toEqual([...copied, "backlog.mjs"].sort());
    expect(readFileSync(join(repo, "backlog/backlog.mjs"), "utf8")).toBe("// stub\n");
    expect(copyBacklog(repo)).toEqual(backlogFiles());
    expect(readFileSync(join(repo, "backlog/backlog.mjs"), "utf8")).toBe(
      readFileSync(join(ROOT, "backlog/backlog.mjs"), "utf8"),
    );
  });
});

describe("the fixtures", () => {
  it("keep no hand-written list of backlog/ modules", () => {
    const names = readdirSync(join(ROOT, "backlog"))
      .filter((f) => f.endsWith(".mjs") && !f.includes(".test."))
      .map((f) => f.replace(".", "\\."));
    // A bare module name in an array, or a copy of one backlog/ file by its path.
    const listed = new RegExp(`\\[[^\\]]*["'\`](?:${names.join("|")})["'\`][^\\]]*\\]`);
    const copied = new RegExp(`(?:copyFileSync|cpSync)\\([^;]*backlog/(?:${names.join("|")})`);
    const own = ["test-backlog-files.mjs", "test-backlog-files.test.mjs"];
    const offenders = [];
    const walk = (/** @type {string} */ dir) => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, ent.name);
        if (ent.isDirectory()) walk(path);
        else if (ent.name.endsWith(".mjs") && !own.includes(ent.name)) {
          const text = readFileSync(path, "utf8");
          if (listed.test(text) || copied.test(text)) offenders.push(relative(ROOT, path));
        }
      }
    };
    walk(join(ROOT, "loops"));
    walk(join(ROOT, "ci"));
    expect(offenders).toEqual([]);
  });
});
