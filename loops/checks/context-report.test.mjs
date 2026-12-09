// The cross-context import report (RISA-1901) on temp repos with small maps, never
// this checkout's own map or modules.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAP_PATH } from "../context-map.mjs";
import { PAIRS_PATH, crossImports, judgePairs, reportLines } from "./context-report.ts";
import { runGroup, testTempDir } from "../test-temp.mjs";

const SCRIPT = join(import.meta.dirname, "context-report.ts");

/** @param {Record<string, string[]>} byName @returns {import("../context-map.mjs").ContextMap} */
const mapOf = (byName) => ({
  contexts: Object.entries(byName).map(([name, modules]) => ({ name, purpose: `${name} things`, modules })),
});

/**
 * A git repo holding MAP (at MAP_PATH) and FILES (path to text), untracked.
 * @param {import("../context-map.mjs").ContextMap} map
 * @param {Record<string, string>} files
 * @param {string[] | null} [pairs] the allowed list, written at PAIRS_PATH; null writes none
 */
const repoWith = (map, files, pairs = ["a -> b", "a -> store"]) => {
  const repo = testTempDir("risa-context-report-");
  const r = runGroup("git", ["-C", repo, "init", "-q"], { encoding: "utf8", limit: 30 });
  if (r.status !== 0) throw new Error(`git init: ${String(r.stderr)}`);
  const listed = pairs ? { [PAIRS_PATH]: JSON.stringify({ allowed: pairs }) } : {};
  for (const [path, text] of Object.entries({ ...files, ...listed, [MAP_PATH]: JSON.stringify(map) })) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  return repo;
};

/** The command in REPO: its exit code and stdout lines. @param {string} repo @param {string[]} args */
const run = (repo, ...args) => {
  const r = runGroup("node", [SCRIPT, ...args], { cwd: repo, encoding: "utf8", limit: 60 });
  return { code: r.status, lines: String(r.stdout).trimEnd().split("\n") };
};

const MAP = mapOf({
  a: ["loops/a1.mjs", "loops/a2.mjs"],
  b: ["loops/b.mjs"],
  shared: ["loops/s.mjs"],
  store: ["backlog/"],
});

const FILES = {
  "loops/a1.mjs": [
    'import { a2 } from "./a2.mjs";',
    'import { b } from "./b.mjs";',
    'import { s } from "./s.mjs";',
    'import { x } from "../backlog/x.mjs";',
    'import { t } from "./a1.test.mjs";',
    'import { o } from "../../outside.mjs";',
  ].join("\n"),
  "loops/a1.test.mjs": "",
  "loops/a2.mjs": 'export const b = await import("./b.mjs");',
  "loops/b.mjs": "export const b = 1;",
  "loops/s.mjs": 'import { b } from "./b.mjs";',
  "loops/new.mjs": 'import { b } from "./b.mjs";',
  "backlog/x.mjs": "export const x = 1;",
};

describe("crossImports", () => {
  it("finds the imports between contexts, static and dynamic, into a folder-mapped context, and those leaving shared", () => {
    const repo = repoWith(MAP, FILES);
    const r = crossImports(MAP, repo);
    expect(r.edges).toEqual([
      { from: "loops/a1.mjs", to: "backlog/x.mjs", fromContext: "a", toContext: "store" },
      { from: "loops/a1.mjs", to: "loops/b.mjs", fromContext: "a", toContext: "b" },
      { from: "loops/a2.mjs", to: "loops/b.mjs", fromContext: "a", toContext: "b" },
    ]);
    expect(r.fromShared).toEqual([
      { from: "loops/s.mjs", to: "loops/b.mjs", fromContext: "shared", toContext: "b" },
    ]);
    expect(r.unmapped).toEqual(["loops/new.mjs"]);
    expect(r.missing).toEqual([]);
  });
  it("reads a module in a context's own folder with no entry, both ways (RISA-2881)", () => {
    const map = mapOf({ dispatch: [], b: ["loops/b.mjs"] });
    const repo = repoWith(map, {
      "loops/dispatch/d.mjs": 'import { b } from "../b.mjs";',
      "loops/b.mjs": 'import { d } from "./dispatch/d.mjs";',
    });
    const r = crossImports(map, repo);
    expect(r.edges).toEqual([
      { from: "loops/b.mjs", to: "loops/dispatch/d.mjs", fromContext: "b", toContext: "dispatch" },
      { from: "loops/dispatch/d.mjs", to: "loops/b.mjs", fromContext: "dispatch", toContext: "b" },
    ]);
    expect(r.unmapped).toEqual([]);
  });
});

describe("reportLines", () => {
  /** Twelve pairs, pair i holding i + 1 imports. */
  const result = {
    edges: Array.from({ length: 12 }, (_, i) =>
      Array.from({ length: i + 1 }, (_, j) => ({
        from: `loops/c${i}.mjs`,
        to: `loops/d${i}-${j}.mjs`,
        fromContext: `c${i}`,
        toContext: `d${i}`,
      })),
    ).flat(),
    fromShared: [],
    unmapped: [],
    missing: [],
    twice: [],
    unknownContext: [],
  };

  it("shows the ten largest pairs, largest first, and all lifts the cap", () => {
    const lines = reportLines(result);
    const pairs = lines.filter((l) => / -> .*: \d+$/.test(l));
    expect(pairs).toHaveLength(10);
    expect(pairs[0]).toBe("c11 -> d11: 12");
    expect(pairs.at(-1)).toBe("c2 -> d2: 3");
    const all = reportLines(result, { all: true });
    expect(all.filter((l) => / -> .*: \d+$/.test(l))).toHaveLength(12);
    expect(all).toContain("  loops/c0.mjs -> loops/d0-0.mjs");
  });
});

describe("judgePairs", () => {
  const edge = (fromContext, toContext) => ({
    from: `loops/${fromContext}.mjs`,
    to: `loops/${toContext}.mjs`,
    fromContext,
    toContext,
  });
  const result = {
    edges: [edge("a", "b"), edge("a", "b")],
    fromShared: [],
    unmapped: [],
    missing: [],
    twice: [],
    unknownContext: [],
  };

  it("passes a crossing in a listed pair", () => {
    expect(judgePairs(result, ["a -> b"])).toEqual({ unlisted: [], empty: [] });
  });
  it("names an unlisted pair with one import, and a listed pair with no crossing", () => {
    expect(judgePairs(result, ["c -> d"])).toEqual({
      unlisted: [{ pair: "a -> b", example: "loops/a.mjs -> loops/b.mjs" }],
      empty: ["c -> d"],
    });
  });
});

describe("the command", () => {
  /** The lines after the total line. @param {string[]} lines */
  const afterTotal = (lines) => lines.slice(lines.findIndex((l) => / crossing import/.test(l)) + 1);

  it("exits 0 with crossings and no problem", () => {
    const { "loops/new.mjs": _, ...files } = FILES;
    const { code, lines } = run(repoWith(MAP, files));
    expect(code).toBe(0);
    expect(lines).toContain("a -> b: 2");
    expect(afterTotal(lines)).toEqual([]);
  });

  it("exits 1 naming an unmapped module and a listed path with no file, after the total line", () => {
    const map = mapOf({
      ...Object.fromEntries(MAP.contexts.map((c) => [c.name, c.modules])),
      b: ["loops/b.mjs", "loops/gone.mjs"],
    });
    const { code, lines } = run(repoWith(map, FILES));
    expect(code).toBe(1);
    expect(afterTotal(lines)).toEqual([
      `contexts: unmapped loops/new.mjs (add it to ${MAP_PATH})`,
      `contexts: missing loops/gone.mjs (remove it from ${MAP_PATH})`,
    ]);
  });

  it("caps twenty unmapped modules at fifteen and --all lists all twenty", () => {
    const extra = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`loops/u${i}.mjs`, ""]));
    const { "loops/new.mjs": _, ...files } = FILES;
    const repo = repoWith(MAP, { ...files, ...extra });
    const capped = run(repo);
    expect(capped.code).toBe(1);
    const tail = afterTotal(capped.lines);
    expect(tail.filter((l) => l.startsWith("contexts: unmapped "))).toHaveLength(15);
    expect(tail.at(-1)).toBe("contexts: and 5 more (--all lists them)");
    const all = run(repo, "--all");
    expect(all.code).toBe(1);
    expect(afterTotal(all.lines).filter((l) => l.startsWith("contexts: unmapped "))).toHaveLength(20);
  });

  it("exits 1 naming an unlisted pair, one with no crossing, and passes an import into shared unlisted", () => {
    const { "loops/new.mjs": _, ...files } = FILES;
    const unlisted = run(repoWith(MAP, files, ["a -> store"]));
    expect(unlisted.code).toBe(1);
    expect(unlisted.lines.join("\n")).toContain("unlisted pair a -> b");
    const empty = run(repoWith(MAP, files, ["a -> b", "a -> store", "b -> a"]));
    expect(empty.code).toBe(1);
    expect(empty.lines.join("\n")).toContain("empty pair b -> a");
    const toShared = run(repoWith(MAP, files));
    expect(toShared.code).toBe(0);
    expect(toShared.lines.join("\n")).not.toContain("unlisted pair");
  });

  it("exits 1 naming the file when the list is missing", () => {
    const { "loops/new.mjs": _, ...files } = FILES;
    const { code, lines } = run(repoWith(MAP, files, null));
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain(PAIRS_PATH);
  });

  it("exits 1 on a map listing a module twice", () => {
    const map = mapOf({
      ...Object.fromEntries(MAP.contexts.map((c) => [c.name, c.modules])),
      b: ["loops/b.mjs", "loops/a1.mjs"],
    });
    const { code, lines } = run(repoWith(map, FILES));
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("loops/a1.mjs");
    expect(lines.some((l) => / crossing import/.test(l))).toBe(false);
  });
});
