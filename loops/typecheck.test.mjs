import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { judge, judgeStrict, parseErrors } from "./typecheck.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

const TYPECHECK = new URL("./typecheck.mjs", import.meta.url).pathname;
const TSC = new URL("../node_modules/.bin/tsc", import.meta.url).pathname;

describe("parseErrors", () => {
  it("groups errors by file and keeps a continuation line with its error", () => {
    const output = [
      "src/a.mjs(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      "src/b.mjs(1,1): error TS2304: Cannot find name 'nope'.",
      "src/a.mjs(9,2): error TS2345: Argument of type 'X' is not assignable to parameter of type 'Y'.",
      "  Property 'z' is missing in type 'X'.",
      "",
    ].join("\n");
    const errors = parseErrors(output);
    expect([...errors.keys()]).toEqual(["src/a.mjs", "src/b.mjs"]);
    expect(errors.get("src/a.mjs")).toHaveLength(3);
    expect(errors.get("src/a.mjs")?.[2]).toBe("  Property 'z' is missing in type 'X'.");
    expect(errors.get("src/b.mjs")).toHaveLength(1);
  });
});

describe("judge", () => {
  it("fails an unlisted file's error, passes a listed one, marks listed clean and missing files stale", () => {
    const errors = new Map([
      ["a.mjs", ["a.mjs(1,1): error TS1: x"]],
      ["b.mjs", ["b.mjs(1,1): error TS1: y"]],
    ]);
    const exists = (/** @type {string} */ p) => p !== "gone.mjs";
    expect(judge(errors, ["b.mjs", "clean.mjs", "gone.mjs"], exists)).toEqual({
      failing: ["a.mjs"],
      stale: ["clean.mjs", "gone.mjs"],
    });
  });
});

describe("judgeStrict", () => {
  const ctx = (/** @type {string} */ p) =>
    p.startsWith("loops/a/") ? "a" : p.startsWith("loops/b/") ? "b" : undefined;
  const err = (/** @type {string} */ p) => [p, [`${p}(1,1): error TS7006: x`]];
  const errs = (/** @type {string[]} */ ...ps) =>
    new Map(ps.map((p) => /** @type {[string, string[]]} */ (err(p))));

  it("fails a strict error in a listed context's .ts file, naming it", () => {
    expect(judgeStrict(errs("loops/a/x.ts"), ["a"], ctx, ["a", "b"])).toEqual({
      failing: ["loops/a/x.ts"],
      unmarked: ["b"],
      unknown: [],
    });
  });

  it("passes the same error in an .mjs file or an unlisted context", () => {
    expect(judgeStrict(errs("loops/a/x.mjs"), ["a"], ctx, ["a"]).failing).toEqual([]);
    expect(judgeStrict(errs("loops/b/y.ts"), ["a"], ctx, ["a", "b"])).toEqual({
      failing: [],
      unmarked: ["a"],
      unknown: [],
    });
  });

  it("names an unlisted context with no strict error in its .ts files to add", () => {
    expect(judgeStrict(errs("loops/a/x.mjs"), [], ctx, ["a", "b"]).unmarked).toEqual(["a", "b"]);
  });

  it("fails a listed name the map doesn't define", () => {
    expect(judgeStrict(new Map(), ["gone"], ctx, ["a"]).unknown).toEqual(["gone"]);
  });
});

describe("the command", () => {
  /** A temp project: a.mjs with a type error, b.mjs clean, and SKIP as checkJsSkip. */
  const project = (/** @type {string[]} */ skip) => {
    const dir = testTempDir("risa-typecheck-");
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { allowJs: true, checkJs: true, noEmit: true, types: [], skipLibCheck: true },
        include: ["*.mjs"],
        checkJsSkip: skip,
      }),
    );
    writeFileSync(join(dir, "a.mjs"), '/** @type {number} */\nexport const n = "not a number";\n');
    writeFileSync(join(dir, "b.mjs"), "/** @type {number} */\nexport const m = 1;\n");
    return dir;
  };
  const run = (/** @type {string} */ cwd, /** @type {string[]} */ args = ["--tsc", TSC]) => {
    const r = runGroup("node", [TYPECHECK, ...args], { cwd, encoding: "utf8" });
    return { code: r.status, lines: String(r.stdout).trimEnd().split("\n") };
  };

  it("exits 1 with the install line when tsc isn't installed", () => {
    const r = run(project([]), []);
    expect(r).toEqual({ code: 1, lines: ["typecheck: tsc is not installed: run pnpm install"] });
  });

  it("fails an unlisted file with a type error, ending on the rule", () => {
    const r = run(project([]));
    expect(r.code).toBe(1);
    expect(r.lines[0]).toMatch(/^a\.mjs\(\d+,\d+\): error TS/);
    expect(r.lines.some((l) => l.startsWith("b.mjs"))).toBe(false);
    expect(r.lines.at(-1)).toContain("checkJsSkip only shrinks");
  });

  it("passes with the failing file on checkJsSkip", () => {
    const r = run(project(["a.mjs"]));
    expect(r.code).toBe(0);
    expect(r.lines.some((l) => l.includes("remove it"))).toBe(false);
  });

  it("passes with a warning when a clean file is listed", () => {
    const r = run(project(["a.mjs", "b.mjs"]));
    expect(r.code).toBe(0);
    expect(r.lines).toContain("typecheck: b.mjs is on checkJsSkip and passes: remove it");
  });
});
