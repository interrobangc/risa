// test-backlog-files.mjs: the backlog/ modules a test repo needs come from the import
// graph, not from a list each fixture keeps (RISA-1304). The graph tests run on a
// throwaway tree of fictional modules in the OS temp dir.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { ROOT, backlogFiles, copyBacklog, relativeImports, sayModules } from "./test-backlog-files.mjs";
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
      expect.arrayContaining([
        "backlog.mjs",
        "tick-read.ts",
        "storage/homes.ts",
        "inbox/inbox-commands.ts",
        "items.ts",
      ]),
    );
    expect(files.some((f) => f.includes(".test."))).toBe(false);
    // Closed: each listed module's backlog/ imports are listed too.
    const backlog = join(ROOT, "backlog");
    for (const f of files)
      for (const spec of relativeImports(join(backlog, f))) {
        const rel = relative(backlog, join(backlog, dirname(f), spec));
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
    // A subfolder's file is named with its folder.
    tree(root, { "backlog/c.mjs": 'import "./in/e.mjs";\n', "backlog/in/e.mjs": "export const e = 6;\n" });
    expect(backlogFiles({ root, roots: ["backlog/backlog.mjs"] })).toContain("in/e.mjs");
    // A new import inside backlog/ is copied with no edit here or in any fixture.
    tree(root, {
      "backlog/b.mjs": 'export { d } from "./d.mjs";\n',
      "backlog/d.mjs": "export const d = 5;\n",
    });
    expect(backlogFiles({ root, roots: ["backlog/backlog.mjs"] })).toContain("d.mjs");
  });

  it("copies them into a repo's backlog/, leaving a stubbed command alone with cli false", () => {
    const repo = testTempDir("backlog-files-repo-");
    const command = join(repo, "loops/commands/backlog-front.ts");
    const copied = copyBacklog(repo, { cli: false });
    expect(existsSync(command)).toBe(false);
    const there = readdirSync(join(repo, "backlog"), { recursive: true }).map(String);
    expect(there.filter((f) => /\.\w+$/.test(f)).sort()).toEqual([...copied, "package.json"].sort());
    writeFileSync(command, "// stub\n");
    copyBacklog(repo, { cli: false });
    expect(readFileSync(command, "utf8")).toBe("// stub\n");
    expect(copyBacklog(repo)).toEqual(backlogFiles());
    expect(readFileSync(command, "utf8")).toBe(
      readFileSync(join(ROOT, "loops/commands/backlog-front.ts"), "utf8"),
    );
  });
});

describe("sayModules", () => {
  it("marks each code folder there is as ES modules, keeping a package.json it has", () => {
    const repo = testTempDir("say-modules-");
    tree(repo, { "loops/a.ts": "", "ci/package.json": '{ "name": "own" }\n' });
    sayModules(repo);
    expect(JSON.parse(readFileSync(join(repo, "loops/package.json"), "utf8"))).toEqual({ type: "module" });
    expect(readFileSync(join(repo, "ci/package.json"), "utf8")).toBe('{ "name": "own" }\n');
    expect(existsSync(join(repo, "backlog"))).toBe(false);
  });
});

describe("copyBacklog's loops/ modules", () => {
  it("copies the loops/ modules a backlog/ module imports, and theirs, so the command imports (RISA-1491)", async () => {
    const root = testTempDir("backlog-files-loops-");
    tree(root, {
      "backlog/backlog.mjs": 'import { box } from "./inbox-box.mjs";\nexport const ok = box;\n',
      "backlog/inbox-box.mjs": 'import { hub } from "../loops/hubbub.mjs";\nexport const box = hub + 1;\n',
      "loops/hubbub.mjs": 'import { wire } from "./wire.mjs";\nexport const hub = wire + 1;\n',
      "loops/wire.mjs": "export const wire = 40;\n",
      "loops/unused.mjs": "export const u = 0;\n",
    });
    const repo = testTempDir("backlog-files-loops-repo-");
    expect(copyBacklog(repo, { root, roots: ["backlog/backlog.mjs"] })).toEqual([
      "backlog.mjs",
      "inbox-box.mjs",
    ]);
    expect(readdirSync(join(repo, "loops")).sort()).toEqual(["hubbub.mjs", "package.json", "wire.mjs"]);
    const mod = await import(pathToFileURL(join(repo, "backlog/backlog.mjs")).href);
    expect(mod.ok).toBe(42);
  });

  it("leaves a loops/ stub the fixture wrote first", () => {
    const root = testTempDir("backlog-files-stub-");
    tree(root, {
      "backlog/backlog.mjs": 'import "../loops/hubbub.mjs";\n',
      "loops/hubbub.mjs": 'import "./wire.mjs";\n',
      "loops/wire.mjs": "export const wire = 40;\n",
    });
    const repo = testTempDir("backlog-files-stub-repo-");
    tree(repo, { "loops/hubbub.mjs": "// stub\n" });
    copyBacklog(repo, { root, roots: ["backlog/backlog.mjs"] });
    expect(readFileSync(join(repo, "loops/hubbub.mjs"), "utf8")).toBe("// stub\n");
    expect(existsSync(join(repo, "loops/wire.mjs"))).toBe(true);
  });

  it("copies this checkout's loops/ modules its backlog/ graph reaches", () => {
    const repo = testTempDir("backlog-files-real-");
    copyBacklog(repo);
    const loops = join(ROOT, "loops");
    for (const f of backlogFiles())
      for (const spec of relativeImports(join(ROOT, "backlog", f))) {
        const rel = relative(loops, join(ROOT, "backlog", dirname(f), spec));
        if (!rel.startsWith("..") && existsSync(join(loops, rel)))
          expect(existsSync(join(repo, "loops", rel)), `${f} imports loops/${rel}`).toBe(true);
      }
  });
});

/** A backlog/ module: `.mjs` or `.ts`, not a `.d.ts`, not a test. */
const isModule = (/** @type {string} */ f) =>
  (f.endsWith(".mjs") || (f.endsWith(".ts") && !f.endsWith(".d.ts"))) && !f.includes(".test.");

/** The files under ROOT's loops/ and ci/ that keep a hand-written list of backlog/ modules. */
const handWrittenLists = (/** @type {string} */ root) => {
  const names = readdirSync(join(root, "backlog"), { recursive: true })
    .map(String)
    .filter(isModule)
    .map((f) => `(?:${dirname(f)}/)?${basename(f)}`.replaceAll(".", "\\."));
  // A bare module name in an array, or a copy of one backlog/ file by its path.
  const listed = new RegExp(`\\[[^\\]]*["'\`](?:${names.join("|")})["'\`][^\\]]*\\]`);
  const copied = new RegExp(`(?:copyFileSync|cpSync)\\([^;]*backlog/(?:${names.join("|")})`);
  const own = ["test-backlog-files.mjs", "test-backlog-files.test.mjs"];
  /** @type {string[]} */
  const offenders = [];
  const walk = (/** @type {string} */ dir) => {
    if (!existsSync(dir)) return;
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, ent.name);
      if (ent.isDirectory()) walk(path);
      else if ((ent.name.endsWith(".mjs") || isModule(ent.name)) && !own.includes(ent.name)) {
        const text = readFileSync(path, "utf8");
        if (listed.test(text) || copied.test(text)) offenders.push(relative(root, path));
      }
    }
  };
  walk(join(root, "loops"));
  walk(join(root, "ci"));
  return offenders;
};

describe("the fixtures", () => {
  it("keep no hand-written list of backlog/ modules", () => {
    expect(handWrittenLists(ROOT)).toEqual([]);
  });

  it("sees a hand-written list of a .ts backlog/ module as well as a .mjs one (RISA-3993)", () => {
    for (const mod of ["plan-sync.ts", "backlog.mjs", "inbox/line.ts"]) {
      const root = testTempDir("backlog-files-guard-");
      tree(root, {
        [`backlog/${mod}`]: "export const x = 1;\n",
        "backlog/types.d.ts": "export {};\n",
        "loops/clean.test.mjs": 'const others = ["types.d.ts"];\n',
        "loops/fixture.test.mjs": `const files = ["${mod}"];\n`,
        "ci/copy.ts": `cpSync(join(ROOT, "backlog/${mod}"), dest);\n`,
      });
      expect(handWrittenLists(root).sort(), mod).toEqual(["ci/copy.ts", "loops/fixture.test.mjs"]);
    }
  });
});
