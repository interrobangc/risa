// Every entry point's main guard goes through isMain (RISA-1093): a guard that
// compares process.argv[1] with pathToFileURL(…) or fileURLToPath(import.meta.url)
// directly misses a script run through a symlink (is-main.mjs says why). Files
// that compare realpaths themselves (config.mjs and the like) are left alone.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIRS = ["loops", "ci", "backlog", "release"];

// Still on the old guard: usage-aware-drain's hot files, switched by a later
// slice that empties this list.
const PENDING = [
  "loops/context.mjs",
  "loops/dispatch.mjs",
  "loops/drain.mjs",
  "loops/host.mjs",
  "loops/rotate.mjs",
];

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

function sources() {
  /** @type {Map<string, string>} */
  const files = new Map();
  for (const dir of DIRS)
    for (const name of readdirSync(join(ROOT, dir)))
      if (name.endsWith(".mjs") && !name.endsWith(".test.mjs"))
        files.set(`${dir}/${name}`, readFileSync(join(ROOT, dir, name), "utf8"));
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
});
