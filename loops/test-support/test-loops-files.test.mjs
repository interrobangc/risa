// test-loops-files.mjs: the loops/ modules the dispatcher fixtures copy come from the
// import graph, not from a list each fixture keeps (RISA-1472). The graph tests run on a
// throwaway tree of fictional modules in the OS temp dir.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { codeHash } from "../dispatch/code-stamp.ts";
import { loadedModules } from "./loaded-modules.ts";
import { copyBacklog, ROOT, relativeImports } from "./test-backlog-files.mjs";
import { copyLoops, copyLoopsFolders, loopsCopyFilter, loopsFiles } from "./test-loops-files.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

/** Every file under DIR, as paths from DIR, sorted, but the mark sayModules leaves at its top. */
const listing = (/** @type {string} */ dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)))
    .filter((f) => f !== "package.json")
    .sort();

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
      expect.arrayContaining([
        "dispatch.mjs",
        "scheduling/pick.ts",
        "commands/ask-front.ts",
        "commands/bye-front.ts",
        "sessions/bye.ts",
      ]),
    );
    expect(files.some((f) => f.includes(".test."))).toBe(false);
    // Closed: each listed module's loops/ imports are listed too.
    const loops = join(ROOT, "loops");
    for (const f of files)
      for (const spec of relativeImports(join(loops, f))) {
        const rel = relative(loops, join(loops, dirname(f), spec));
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
    const copied = copyLoops(repo, {});
    expect(copied).toEqual(loopsFiles({}));
    expect(listing(join(repo, "loops"))).toEqual(copied);
    expect(readFileSync(join(repo, "loops/dispatch.mjs"), "utf8")).toBe(
      readFileSync(join(ROOT, "loops/dispatch.mjs"), "utf8"),
    );
  });
});

// The dispatcher moves into loops/dispatch/ (ddd-dispatch-context-2): a copy that kept
// only loops/'s own files would leave a fixture's dispatch.mjs importing a missing file.
describe("a loops/ subfolder in the fixture copies", () => {
  it("loopsFiles follows a subfolder's imports and copyLoops writes its files in place", () => {
    const root = testTempDir("loops-files-sub-");
    tree(root, {
      "loops/dispatch.mjs": 'import { a } from "./sub/a.ts";\n',
      "loops/sub/a.ts":
        'import { b } from "./b.ts";\nimport { c } from "../c.mjs";\nexport const a = b + c;\n',
      "loops/sub/b.ts": "export const b = 1;\n",
      "loops/c.mjs": "export const c = 2;\n",
      "loops/sub/unused.ts": "export const u = 3;\n",
    });
    const opts = { root, roots: ["loops/dispatch.mjs"] };
    const want = ["c.mjs", "dispatch.mjs", "sub/a.ts", "sub/b.ts"];
    expect(loopsFiles(opts)).toEqual(want);
    const repo = testTempDir("loops-files-sub-repo-");
    expect(copyLoops(repo, opts)).toEqual(want);
    expect(listing(join(repo, "loops"))).toEqual(want);
    expect(readFileSync(join(repo, "loops/sub/b.ts"), "utf8")).toBe("export const b = 1;\n");
  });

  it("copyLoops copies the ci/ modules a loops/ module imports to their own paths (RISA-2873)", () => {
    const root = testTempDir("loops-files-ci-");
    tree(root, {
      "loops/a.mjs": 'import { b } from "../ci/b.mjs";\nconsole.log(`a ${b}`);\n',
      "ci/b.mjs": "export const b = 7;\n",
      "ci/unused.mjs": "export const u = 8;\n",
    });
    const repo = testTempDir("loops-files-ci-repo-");
    expect(copyLoops(repo, { root, roots: ["loops/a.mjs"] })).toEqual(["a.mjs"]);
    expect(listing(join(repo, "ci"))).toEqual(["b.mjs"]);
    const r = runGroup(process.execPath, [join(repo, "loops/a.mjs")], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("a 7\n");
  });

  it("copyLoops copies the backlog/ modules its loops/ modules import, with their own imports (RISA-3767)", () => {
    const root = testTempDir("loops-files-backlog-");
    tree(root, {
      "loops/direct.mjs": 'import { q } from "../backlog/queue.mjs";\nconsole.log(`queue ${q}`);\n',
      "loops/cli.ts": 'import "./sub/arm.ts";\n',
      "loops/sub/arm.ts": 'import { q } from "../../backlog/queue.mjs";\nconsole.log(`arm ${q}`);\n',
      "backlog/queue.mjs": 'export { r as q } from "./rows.mjs";\n',
      "backlog/rows.mjs": "export const r = 9;\n",
      "backlog/unused.mjs": "export const u = 8;\n",
    });
    for (const [entry, out] of [
      ["direct.mjs", "queue 9\n"],
      ["cli.ts", "arm 9\n"],
    ]) {
      const repo = testTempDir("loops-files-backlog-repo-");
      copyLoops(repo, { root, roots: [`loops/${entry}`] });
      const r = runGroup(process.execPath, [join(repo, "loops", entry)], { encoding: "utf8" });
      expect(r.stderr).toBe("");
      expect(r.stdout).toBe(out);
      expect(listing(join(repo, "backlog"))).toEqual(["queue.mjs", "rows.mjs"]);
    }
  });

  it("copyLoops keeps a backlog/ file the fixture already has, and makes no backlog/ folder unasked", () => {
    const root = testTempDir("loops-files-stub-");
    tree(root, {
      "loops/a.mjs": 'import "../backlog/board.mjs";\n',
      "loops/plain.mjs": "export const p = 1;\n",
      "backlog/board.mjs": 'import "./rows.mjs";\n',
      "backlog/rows.mjs": "export const r = 9;\n",
    });
    const repo = testTempDir("loops-files-stub-repo-");
    tree(repo, { "backlog/board.mjs": "// the fixture's stub\n" });
    copyLoops(repo, { root, roots: ["loops/a.mjs"] });
    expect(readFileSync(join(repo, "backlog/board.mjs"), "utf8")).toBe("// the fixture's stub\n");
    expect(listing(join(repo, "backlog"))).toEqual(["board.mjs", "rows.mjs"]);
    const bare = testTempDir("loops-files-bare-repo-");
    copyLoops(bare, { root, roots: ["loops/plain.mjs"] });
    expect(existsSync(join(bare, "backlog"))).toBe(false);
  });

  it("follows a dynamic import of a subfolder file", () => {
    const root = testTempDir("loops-files-dyn-");
    tree(root, {
      "loops/dispatch.mjs": 'const { d } = await import("./sub/d.ts");\n',
      "loops/sub/d.ts": "export const d = 4;\n",
    });
    expect(loopsFiles({ root, roots: ["loops/dispatch.mjs"] })).toEqual(["dispatch.mjs", "sub/d.ts"]);
  });

  it("never lists a file under the loops folder's node_modules", () => {
    const root = testTempDir("loops-files-nm-");
    tree(root, {
      "loops/dispatch.mjs": 'import { m } from "./node_modules/m/index.mjs";\n',
      "loops/node_modules/m/index.mjs": "export const m = 5;\n",
    });
    expect(loopsFiles({ root, roots: ["loops/dispatch.mjs"] })).toEqual(["dispatch.mjs"]);
  });

  it("copyBacklog copies a loops/ subfolder file its backlog module reaches into that subfolder", () => {
    const root = testTempDir("backlog-files-sub-");
    tree(root, {
      "backlog/backlog.mjs": 'import { s } from "../loops/sub/s.ts";\n',
      "loops/sub/s.ts": 'export { t as s } from "../t.mjs";\n',
      "loops/t.mjs": "export const t = 6;\n",
    });
    const repo = testTempDir("backlog-files-sub-repo-");
    copyBacklog(repo, { root, roots: ["backlog/backlog.mjs"] });
    expect(existsSync(join(repo, "backlog/backlog.mjs"))).toBe(true);
    expect(listing(join(repo, "loops"))).toEqual(["sub/s.ts", "t.mjs"]);
  });
});

describe("the modules a shell script runs (RISA-2875)", () => {
  it("loopsFiles follows a script to the modules it runs and the scripts it sources, and their imports", () => {
    const root = testTempDir("loops-files-shell-");
    tree(root, {
      "loops/start.sh": [
        "#!/usr/bin/env bash",
        'source "$(dirname "$0")/shared/lib.sh"',
        'node "$(dirname "$0")/sessions/redo.ts" model "$1"',
        '# node "$(dirname "$0")/commented.mjs" never runs',
        'node "$(dirname "$0")/$name.mjs"',
      ].join("\n"),
      "loops/shared/lib.sh": 'node "$loops_lib_dir/landing/cross.ts" project\n',
      "loops/sessions/redo.ts": 'import { a } from "../a.mjs";\n',
      "loops/a.mjs": "export const a = 1;\n",
      "loops/landing/cross.ts": "export {};\n",
      "loops/commented.mjs": "export {};\n",
      "loops/unused.mjs": "export {};\n",
    });
    expect(loopsFiles({ roots: [], extra: ["start.sh"], root })).toEqual([
      "a.mjs",
      "landing/cross.ts",
      "sessions/redo.ts",
      "shared/lib.sh",
      "start.sh",
    ]);
  });

  it("follows no script with shell: false", () => {
    expect(loopsFiles({ roots: [], extra: ["commands/new.sh"], shell: false })).toEqual(["commands/new.sh"]);
  });

  it("brings this checkout's build/redo-log.ts with commands/new.sh, which runs it on every slice start", () => {
    expect(loopsFiles({ roots: [], extra: ["commands/new.sh"] })).toEqual(
      expect.arrayContaining([
        "commands/new.sh",
        "shared/lib.sh",
        "build/redo-log.ts",
        "scheduling/drain-rules.ts",
      ]),
    );
  });
});

describe("the modules a module spawns by a literal path (RISA-1817)", () => {
  it("takes the Markdown a module reads its words from, in both kinds of copy (RISA-4803)", () => {
    const root = testTempDir("loops-files-words-");
    tree(root, {
      "loops/dispatch.mjs": 'import "./sub/a.ts";\n',
      "loops/sub/a.ts": 'export const at = new URL("../other/words.md", import.meta.url);\n',
      "loops/other/words.md": "Words.\n",
      "loops/other/unread.md": "Unread.\n",
    });
    expect(loopsFiles({ root, roots: ["loops/dispatch.mjs"] })).toEqual([
      "dispatch.mjs",
      "other/words.md",
      "sub/a.ts",
    ]);
    const dest = testTempDir("loops-files-words-copy-");
    copyLoopsFolders(dest, root);
    expect(listing(dest)).toEqual(["other/words.md", "sub/a.ts"]);
  });

  it("copyLoops brings a module another spawns by its own URL, that module's imports and a script it names", () => {
    const root = testTempDir("loops-files-spawn-");
    tree(root, {
      "loops/store/hub.mjs": [
        'import { execFileSync } from "node:child_process";',
        'import { fileURLToPath } from "node:url";',
        'const OPS = fileURLToPath(new URL("./ops.mjs", import.meta.url));',
        '// new URL("./commented.mjs", import.meta.url) never runs',
        'const name = "built"; const BUILT = new URL(`./${name}.mjs`, import.meta.url);',
        'const SH = new URL("../run.sh", import.meta.url);',
        'process.stdout.write(execFileSync(process.execPath, [OPS], { encoding: "utf8" }));',
      ].join("\n"),
      "loops/store/ops.mjs": 'import { n } from "./ops-part.mjs";\nconsole.log(`ops ${n}`);\n',
      "loops/store/ops-part.mjs": "export const n = 3;\n",
      "loops/run.sh": 'node "$(dirname "$0")/ran.mjs"\n',
      "loops/ran.mjs": "export {};\n",
      "loops/store/commented.mjs": "export {};\n",
      "loops/store/built.mjs": "export {};\n",
    });
    const want = ["ran.mjs", "run.sh", "store/hub.mjs", "store/ops-part.mjs", "store/ops.mjs"];
    const repo = testTempDir("loops-files-spawn-repo-");
    expect(copyLoops(repo, { root, roots: ["loops/store/hub.mjs"] })).toEqual(want);
    expect(listing(join(repo, "loops"))).toEqual(want);
    const r = runGroup(process.execPath, [join(repo, "loops/store/hub.mjs")], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("ops 3\n");
  });

  it("a dispatcher fixture's copy holds the hub child store/hub.ts spawns on every hub call", () => {
    const repo = testTempDir("loops-files-hub-");
    const copied = copyLoops(repo, {});
    expect(copied).toEqual(
      expect.arrayContaining(["store/hub.ts", "store/hub-ops.ts", "commands/ts-hook.mjs"]),
    );
    // Each module the copy's hub.ts names by its own URL is in the copy.
    const hub = readFileSync(join(repo, "loops/store/hub.ts"), "utf8");
    const named = [...hub.matchAll(/new URL\("(\.{1,2}\/[^"]+)", import\.meta\.url\)/g)].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(0);
    for (const spec of named) expect(existsSync(join(repo, "loops/store", spec)), spec).toBe(true);
  });

  it("copyLoops brings the ci/ modules landing/dev-brought.ts reaches, so the copy runs as the checkout's does (RISA-2465)", () => {
    const repo = testTempDir("loops-files-ci-dev-");
    copyLoops(repo, { roots: ["loops/landing/dev-brought.ts"] });
    expect(listing(join(repo, "ci"))).toContain("tier-data.mjs");
    const run = (/** @type {string} */ at) =>
      runGroup(
        process.execPath,
        ["--input-type=module", "-e", 'await import("./loops/landing/dev-brought.ts")'],
        {
          encoding: "utf8",
          cwd: at,
        },
      );
    const copy = run(repo);
    const own = run(ROOT);
    expect(copy.status, copy.stderr).toBe(own.status);
    expect(copy.stderr).toBe(own.stderr);
  });
});

/** The front door, its lookup, and the dispatcher's state, which reaches it. */
const FRONT_DOOR = ["dispatch/state.ts", "commands/cli.ts", "commands/route.ts", "commands/routes.ts"];

describe("the front door's route lookup in fixtures (RISA-1902)", () => {
  it("loopsFiles brings commands/route.ts and commands/routes.ts with the front door, and neither to roots that never start it", () => {
    expect(loopsFiles({ roots: ["loops/commands/cli.ts"] })).toEqual(
      expect.arrayContaining(["commands/cli.ts", "commands/route.ts", "commands/routes.ts"]),
    );
    // Nearly every root's copy has it now, through a program it starts or a module a door loads on a call
    // (ask-front.ts and bye.ts too, since RISA-5063), so the copy is held on the job runner, whose doesn't.
    // The files are named, not counted, and each must exist, so a rename can't pass the case emptily.
    const plain = loopsFiles({ roots: ["loops/jobs/job.ts"] });
    expect(plain).toContain("jobs/job.ts");
    for (const out of FRONT_DOOR) {
      expect(existsSync(join(ROOT, "loops", out)), out).toBe(true);
      expect(plain).not.toContain(out);
    }
  });

  // These two never run the front door (RISA-1902): ask-front.ts reaches autostart, which reads and stops
  // the dispatcher through lock-holder.ts, never state.ts (RISA-4173). Held on what Node loads, since a
  // copy can't tell a load on a call from one at the start (RISA-5063).
  it("an ask and a goodbye load neither the front door, the dispatcher's state, nor build's or dispatch's door", () => {
    const never = [...FRONT_DOOR, "build/door.ts", "dispatch/door.ts"];
    for (const out of never) expect(existsSync(join(ROOT, "loops", out)), out).toBe(true);
    for (const root of ["commands/ask-front.ts", "sessions/bye.ts"]) {
      const loaded = Array.from(loadedModules(join(ROOT, "loops", root)), (f) =>
        relative(join(ROOT, "loops"), f),
      );
      expect(loaded).toContain(root);
      expect(
        loaded.filter((f) => never.includes(f)),
        root,
      ).toEqual([]);
    }
  });

  it("loopsCopyFilter keeps modules (JavaScript or TypeScript) and shell scripts, never a test or a declaration", () => {
    for (const f of ["usage.ts", "dispatch.mjs", "cli.ts"]) expect(loopsCopyFilter(f), f).toBe(true);
    for (const f of ["dispatch.test.mjs", "usage.d.ts", "machine.json"])
      expect(loopsCopyFilter(f), f).toBe(false);
  });

  // A fixture that lists loops/ and copies by an extension whitelist of its own drops a
  // .ts file, and the front door then fails on its lookup. Each copy site names the one filter.
  it("every fixture listing loops/ to copy it uses loopsCopyFilter", () => {
    /** Files whose listing copy never holds the front door, each with why. */
    const exceptions = {
      // Copies only the settings JSON; its scripts come from test-support/rotate-fixture.mjs.
      "loops/rotate-slice-self.test.mjs": "JSON only",
    };
    const walk = (/** @type {string} */ dir) =>
      readdirSync(dir, { withFileTypes: true }).flatMap((/** @type {import("node:fs").Dirent} */ e) => {
        const path = join(dir, e.name);
        if (e.isDirectory()) return e.name === "node_modules" ? [] : walk(path);
        return /\.(mjs|ts)$/.test(e.name) ? [path] : [];
      });
    // A listing of a folder (not backlog/) feeding a copy in the same statement.
    const site = /readdirSync\(([^()]*)\)[^;]*?copyFileSync\(/g;
    const offenders = [];
    const folderless = [];
    let sites = 0;
    for (const file of walk(join(ROOT, "loops"))) {
      const rel = relative(ROOT, file);
      if (rel === "loops/test-support/test-loops-files.test.mjs" || rel in exceptions) continue;
      for (const m of readFileSync(file, "utf8").matchAll(site)) {
        if (/backlog/i.test(m[1])) continue;
        sites++;
        if (!m[0].includes("loopsCopyFilter")) offenders.push(rel);
      }
      // A file whose copy takes the filter brings the code subfolders beside it.
      const text = readFileSync(file, "utf8");
      if (text.includes("loopsCopyFilter") && !text.includes("copyLoopsFolders")) folderless.push(rel);
    }
    expect(offenders).toEqual([]);
    expect(folderless).toEqual([]);
    expect(sites).toBeGreaterThanOrEqual(13);
  });
});

describe("copyLoopsFolders", () => {
  it("copies a code folder's modules, not its tests, a folder with no TypeScript or node_modules", () => {
    const root = testTempDir("clf-root-");
    const dest = testTempDir("clf-dest-");
    tree(root, {
      "loops/sub/a.ts": "export const a = 1;\n",
      "loops/sub/helper.mjs": "export const h = 1;\n",
      "loops/sub/a.test.mjs": "",
      "loops/plain/x.mjs": "",
      "loops/node_modules/y.ts": "",
      "loops/top.mjs": "",
    });
    expect(copyLoopsFolders(dest, root)).toEqual(["sub"]);
    expect(listing(dest)).toEqual(["sub/a.ts", "sub/helper.mjs"]);
  });

  it("copies loops/shared/, which holds no TypeScript", () => {
    const root = testTempDir("clf-root-");
    const dest = testTempDir("clf-dest-");
    tree(root, { "loops/shared/is-main.mjs": "export const m = 1;\n" });
    expect(copyLoopsFolders(dest, root)).toEqual(["shared"]);
    expect(listing(dest)).toEqual(["shared/is-main.mjs"]);
  });

  it("copies nothing and returns an empty list with no code folder", () => {
    const root = testTempDir("clf-root-");
    const dest = testTempDir("clf-dest-");
    tree(root, { "loops/top.mjs": "", "loops/plain/x.mjs": "" });
    expect(copyLoopsFolders(dest, root)).toEqual([]);
    expect(listing(dest)).toEqual([]);
  });

  it("skips a folder whose only TypeScript is a -fixture file, and copies one beside a module (RISA-1990)", () => {
    const root = testTempDir("clf-root-");
    const dest = testTempDir("clf-dest-");
    tree(root, { "loops/onlyfix/helper-fixture.ts": "export const f = 1;\n" });
    expect(copyLoopsFolders(dest, root)).toEqual([]);
    expect(listing(dest)).toEqual([]);

    const root2 = testTempDir("clf-root-");
    const dest2 = testTempDir("clf-dest-");
    tree(root2, {
      "loops/sub/a.ts": "export const a = 1;\n",
      "loops/sub/b-fixture.ts": "export const b = 1;\n",
    });
    expect(copyLoopsFolders(dest2, root2)).toEqual(["sub"]);
    expect(listing(dest2)).toEqual(["sub/a.ts", "sub/b-fixture.ts"]);
  });

  it("takes the folders codeHash reads: a file added to a skipped one leaves the hash, one added to a taken one moves it (RISA-1990)", () => {
    const root = testTempDir("clf-root-");
    const dest = testTempDir("clf-dest-");
    tree(root, {
      "backlog/backlog.mjs": "export const b = 1;\n",
      "loops/top.mjs": "export const t = 1;\n",
      "loops/onlyfix/helper-fixture.ts": "export const f = 1;\n",
      "loops/plain/x.mjs": "export const x = 1;\n",
      "loops/sub/a.ts": "export const a = 1;\n",
    });
    expect(copyLoopsFolders(dest, root)).toEqual(["sub"]);
    const before = codeHash(root);
    expect(before).toMatch(/^[0-9a-f]{12}$/);
    tree(root, {
      "loops/onlyfix/more.mjs": "export const m = 1;\n",
      "loops/plain/y.mjs": "export const y = 1;\n",
    });
    expect(codeHash(root)).toBe(before);
    tree(root, { "loops/sub/c.mjs": "export const c = 1;\n" });
    expect(codeHash(root)).not.toBe(before);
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
      "dispatch/dispatch-fixture.mjs",
      "dispatch/dispatch-context.test.mjs",
      "dispatch/dispatch-restart.test.mjs",
      "commands/bye-front.test.mjs",
    ];
    const offenders = fixtures.filter((f) => {
      const text = readFileSync(join(ROOT, "loops", f), "utf8");
      return listed.test(text) || copied.test(text);
    });
    expect(offenders).toEqual([]);
  });
});
