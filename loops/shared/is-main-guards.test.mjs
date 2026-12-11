// Every entry point's main guard goes through isMain (RISA-1093): a guard that
// compares process.argv[1] with pathToFileURL(…) or fileURLToPath(import.meta.url)
// directly misses a script run through a symlink (is-main.mjs says why). Files
// that compare realpaths themselves (config.mjs and the like) are left alone.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DIRS = ["loops", "ci", "backlog", "release"];

// Files still on the old guard (none now); kept for a later need.
const PENDING = [];

const OLD_GUARD = [
  /pathToFileURL\(\s*process\.argv\[1\]/,
  /process\.argv\[1\]\s*===\s*fileURLToPath\(\s*import\.meta\.url\s*\)/,
  /fileURLToPath\(\s*import\.meta\.url\s*\)\s*===\s*process\.argv\[1\]/,
];

/** @param {string} source */
const hasOldGuard = (source) => OLD_GUARD.some((re) => re.test(source));

/**
 * The problems in `files` (path to source): a file on the old guard that isn't
 * pending, and a pending file that no longer has it (or is gone).
 * @param {Map<string, string>} files
 * @param {string[]} pending
 */
function problems(files, pending) {
  const out = [];
  for (const [path, source] of files)
    if (hasOldGuard(source) && !pending.includes(path))
      out.push(`${path}: compares process.argv[1] directly; use isMain(import.meta.url)`);
  for (const path of pending)
    if (!hasOldGuard(files.get(path) ?? ""))
      out.push(`${path}: no longer has the old guard; drop it from the pending list`);
  return out;
}

/**
 * A module the guard reads: a `.mjs` or `.ts` file, neither a test nor a `.d.ts`.
 * @param {string} name
 */
const isModule = (name) =>
  (name.endsWith(".mjs") || name.endsWith(".ts")) && !name.includes(".test.") && !name.endsWith(".d.ts");

/**
 * The modules (path from the root to source) of each folder of DIRS under
 * `root`, and of each direct subfolder (never node_modules) holding a `.ts`
 * module (a code folder), and of loops/shared/.
 * @param {string} [root]
 */
function sources(root = ROOT) {
  /** @type {Map<string, string>} */
  const files = new Map();
  /** @param {string} rel */
  const modules = (rel) =>
    readdirSync(join(root, rel), { withFileTypes: true }).filter((e) => e.isFile() && isModule(e.name));
  for (const dir of DIRS) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isFile() && isModule(entry.name)) files.set(rel, readFileSync(join(root, rel), "utf8"));
      else if (entry.isDirectory() && entry.name !== "node_modules") {
        const inner = modules(rel);
        if (rel === "loops/shared" || inner.some((e) => e.name.endsWith(".ts")))
          for (const e of inner) files.set(`${rel}/${e.name}`, readFileSync(join(root, rel, e.name), "utf8"));
      }
    }
  }
  return files;
}

describe("entry point guards", () => {
  it("every non-test module uses isMain, but the pending ones", () => {
    expect(problems(sources(), PENDING)).toEqual([]);
  });

  it("reports a module on the old guard, naming it", () => {
    const files = new Map([
      ["loops/a.mjs", 'if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();'],
      ["ci/b.mjs", "if (process.argv[1] === fileURLToPath(import.meta.url)) await main();"],
      ["loops/c.mjs", "if (isMain(import.meta.url)) main();"],
      [
        "loops/d.mjs",
        'return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));',
      ],
    ]);
    const found = problems(files, []);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/^loops\/a\.mjs: /);
    expect(found[1]).toMatch(/^ci\/b\.mjs: /);
  });

  it("reports a pending module that no longer has the old guard", () => {
    const files = new Map([["loops/a.mjs", "if (isMain(import.meta.url)) main();"]]);
    expect(problems(files, ["loops/a.mjs", "loops/gone.mjs"])).toEqual([
      "loops/a.mjs: no longer has the old guard; drop it from the pending list",
      "loops/gone.mjs: no longer has the old guard; drop it from the pending list",
    ]);
  });

  it("holds the code folders' and flat TypeScript modules on the real tree", () => {
    const files = sources();
    expect(files.has("loops/dispatch/main.ts")).toBe(true);
    expect(files.has("loops/commands/cli.ts")).toBe(true);
    expect(files.has("loops/shared/run-group.mjs")).toBe(true);
  });

  describe("on a temp tree", () => {
    /** @param {Record<string, string>} tree path from the root to source */
    const make = (tree) => {
      const root = testTempDir("is-main-guards-");
      for (const dir of DIRS) mkdirSync(join(root, dir), { recursive: true });
      for (const [path, source] of Object.entries(tree)) {
        mkdirSync(join(root, path, ".."), { recursive: true });
        writeFileSync(join(root, path), source);
      }
      return root;
    };
    const ok = "if (isMain(import.meta.url)) main();";

    it("reads flat modules and a code folder's, but no test, .d.ts, node_modules or .mjs-only folder", () => {
      const root = make({
        "loops/a.mjs": ok,
        "loops/b.ts": ok,
        "loops/a.test.mjs": ok,
        "loops/b.test.ts": ok,
        "loops/types.d.ts": ok,
        "loops/code/x.ts": ok,
        "loops/code/y.mjs": ok,
        "loops/code/x.test.mjs": ok,
        "loops/code/z.d.ts": ok,
        "loops/plain/p.mjs": ok,
        "loops/node_modules/n.ts": ok,
        "loops/node_modules/n.mjs": ok,
        "ci/c.ts": ok,
      });
      expect([...sources(root).keys()].sort()).toEqual([
        "ci/c.ts",
        "loops/a.mjs",
        "loops/b.ts",
        "loops/code/x.ts",
        "loops/code/y.mjs",
      ]);
    });

    it("reports a .ts module on the old guard, naming its path", () => {
      const root = make({
        "loops/code/main.ts": "if (process.argv[1] === fileURLToPath(import.meta.url)) await main();",
        "loops/code/other.ts": ok,
        "backlog/flat.ts": 'if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();',
      });
      const found = problems(sources(root), []);
      expect(found).toHaveLength(2);
      expect(found.some((p) => p.startsWith("loops/code/main.ts: "))).toBe(true);
      expect(found.some((p) => p.startsWith("backlog/flat.ts: "))).toBe(true);
    });
  });
});
