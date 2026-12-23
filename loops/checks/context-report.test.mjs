// The cross-context import report (RISA-1901) on temp repos with small maps, never
// this checkout's own map or modules.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAP_PATH } from "../context-map.ts";
import { PAIRS_PATH, crossImports, reportLines } from "./context-report.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const SCRIPT = join(import.meta.dirname, "context-report.ts");

/** @param {Record<string, string[]>} byName @returns {import("../context-map.ts").ContextMap} */
const mapOf = (byName) => ({
  contexts: Object.entries(byName).map(([name, modules]) => ({ name, purpose: `${name} things`, modules })),
});

/**
 * A git repo holding MAP (at MAP_PATH) and FILES (path to text), untracked.
 * @param {import("../context-map.ts").ContextMap} map
 * @param {Record<string, string>} files
 * @param {Record<string, number> | string[] | null} [pairs] `allowed`, written at PAIRS_PATH; null writes none
 */
const repoWith = (map, files, pairs = { "a -> b": 2, "a -> store": 1, "shared -> b": 1 }) => {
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
    const unlisted = run(repoWith(MAP, files, { "a -> store": 1, "shared -> b": 1 }));
    expect(unlisted.code).toBe(1);
    expect(unlisted.lines.join("\n")).toContain("unlisted pair a -> b");
    const pairs = { "a -> b": 2, "a -> store": 1, "shared -> b": 1, "b -> a": 1 };
    const empty = run(repoWith(MAP, files, pairs));
    expect(empty.code).toBe(1);
    expect(empty.lines.join("\n")).toContain("empty pair b -> a");
    const toShared = run(repoWith(MAP, files));
    expect(toShared.code).toBe(0);
    expect(toShared.lines.join("\n")).not.toContain("unlisted pair");
  });

  it("exits 1 naming a shared module's import of a context until the pair is listed", () => {
    const map = mapOf({ b: ["loops/b.mjs"], shared: ["loops/s.mjs"] });
    const files = { "loops/b.mjs": FILES["loops/b.mjs"], "loops/s.mjs": FILES["loops/s.mjs"] };
    const unlisted = run(repoWith(map, files, {}));
    expect(unlisted.code).toBe(1);
    expect(unlisted.lines.join("\n")).toContain("unlisted pair shared -> b");
    expect(run(repoWith(map, files, { "shared -> b": 1 })).code).toBe(0);
  });

  /** The command on FILES, the mapped ones, with `a -> b` (two imports) numbered N. @param {number} n */
  const numbered = (n) => {
    const { "loops/new.mjs": _, ...files } = FILES;
    return run(repoWith(MAP, files, { "a -> b": n, "a -> store": 1, "shared -> b": 1 }));
  };

  it("exits 0 with a pair at its number", () => {
    const { code, lines } = numbered(2);
    expect(code).toBe(0);
    expect(afterTotal(lines)).toEqual([]);
  });

  it("exits 1 naming a pair above its number, with both numbers", () => {
    const { code, lines } = numbered(1);
    expect(code).toBe(1);
    expect(afterTotal(lines).join("\n")).toMatch(/pair a -> b has 2 .* over its number 1\b/);
  });

  it("exits 1 naming the count a pair below its number is to be lowered to", () => {
    const { code, lines } = numbered(3);
    expect(code).toBe(1);
    expect(afterTotal(lines).join("\n")).toMatch(/pair a -> b .*lower it to 2\b/);
  });

  it("exits 1 naming the expected shape of an old-shape list", () => {
    const { code, lines } = run(repoWith(MAP, FILES, ["a -> b"]));
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain('{ "allowed": { "<from> -> <to>": <count>');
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

  /** FILES' mapped modules plus a routes.ts naming ROUTE_CONTEXT, in a map with a `commands` context. @param {string} routeContext */
  const withRoute = (routeContext, { routesFile = true, pairs = undefined } = {}) => {
    const map = mapOf({
      ...Object.fromEntries(MAP.contexts.map((c) => [c.name, c.modules])),
      commands: routesFile ? ["loops/commands/routes.ts"] : [],
    });
    const { "loops/new.mjs": _, ...files } = FILES;
    const routes = `export const routes = [{ name: "frob", context: ${JSON.stringify(routeContext)} }];`;
    return run(repoWith(map, routesFile ? { ...files, "loops/commands/routes.ts": routes } : files, pairs));
  };

  it("exits 1 naming a route whose context the map doesn't define, 0 once it does or with no routes.ts (RISA-2460)", () => {
    const bad = withRoute("gone");
    expect(bad.code).toBe(1);
    expect(afterTotal(bad.lines).join("\n")).toMatch(/frob.*"gone"/);
    expect(withRoute("b").code).toBe(0);
    expect(withRoute("gone", { routesFile: false }).code).toBe(0);
  });

  it("names a route's undefined context beside an unlisted pair (RISA-2460)", () => {
    const { code, lines } = withRoute("gone", { pairs: { "a -> store": 1, "shared -> b": 1 } });
    expect(code).toBe(1);
    const tail = afterTotal(lines).join("\n");
    expect(tail).toMatch(/frob.*"gone"/);
    expect(tail).toContain("unlisted pair a -> b");
  });

  /** Dispatch importing jobs' TARGET, and jobs importing SOURCE, every pair allowed. @param {string} target @param {string} source @param {boolean} [asRequire] @param {{ imports?: string[] }} [seal] */
  const sealedRun = (target, source, asRequire = false, { imports = ["config"] } = {}) => {
    const files = {
      "loops/dispatch/d.ts": `import { x } from "../jobs/${target}";`,
      "loops/jobs/door.ts": 'export { x } from "./record.ts";',
      "loops/jobs/record.ts": asRequire
        ? `const { y } = require("${source}");`
        : `import { y } from "${source}";`,
      "loops/asks/a.ts": "",
      "loops/config/c.ts": "",
      "loops/shared/s.ts": "",
      "loops/jobs/seal.json": JSON.stringify({ door: "loops/jobs/door.ts", imports }),
    };
    const map = mapOf({ asks: [], config: [], dispatch: [], jobs: [], shared: [] });
    const to = source.split("/")[1];
    const pairs = {
      "dispatch -> jobs": 1,
      ...(to === "shared" || asRequire ? {} : { [`jobs -> ${to}`]: 1 }),
    };
    const { code, lines } = run(repoWith(map, files, pairs));
    return { code, tail: afterTotal(lines) };
  };

  it("passes a sealed context reached by its door, importing what its seal lists or shared (RISA-4773)", () => {
    expect(sealedRun("door.ts", "../config/c.ts")).toEqual({ code: 0, tail: [] });
    expect(sealedRun("door.ts", "../shared/s.ts")).toEqual({ code: 0, tail: [] });
  });

  it("exits 1 on an import past a sealed context's door, or out of it, though the pair is allowed (RISA-4773)", () => {
    const past = sealedRun("record.ts", "../config/c.ts");
    expect(past.code).toBe(1);
    expect(past.tail.join("\n")).toMatch(/dispatch\/d\.ts -> loops\/jobs\/record\.ts.*loops\/jobs\/door\.ts/);
    const out = sealedRun("door.ts", "../asks/a.ts");
    expect(out.code).toBe(1);
    expect(out.tail.join("\n")).toMatch(/jobs\/record\.ts -> loops\/asks\/a\.ts.*sealed/);
  });

  it("lets a seal list one module of a context, and refuses that context's others", () => {
    const one = { imports: ["loops/config/c.ts"] };
    expect(sealedRun("door.ts", "../config/c.ts", false, one)).toEqual({ code: 0, tail: [] });
    const other = sealedRun("door.ts", "../config/c.ts", false, { imports: ["loops/config/other.ts"] });
    expect(other.code).toBe(1);
    expect(other.tail.join("\n")).toMatch(/config\/c\.ts.*sealed.*loops\/config\/other\.ts/);
  });

  it("reads a require() out of a sealed context as an import, and counts it in no pair (RISA-4773)", () => {
    const out = sealedRun("door.ts", "../asks/a.ts", true);
    expect(out.code).toBe(1);
    expect(out.tail).toEqual([expect.stringMatching(/record\.ts -> loops\/asks\/a\.ts.*sealed/)]);
    expect(sealedRun("door.ts", "../config/c.ts", true)).toEqual({ code: 0, tail: [] });
  });

  /** A context mapped by the folder backlog/, sealed there, importing asks, its seal's `leaving` LEAVING and `entering` ENTERING. @param {Record<string, string>} leaving @param {string} [from] @param {string[]} [imports] @param {Record<string, string>} [entering] */
  const leavingRun = (leaving, from = "backlog/m.ts", imports = [], entering = {}) => {
    const files = {
      "loops/dispatch/d.ts": 'import { x } from "../../backlog/m.ts";',
      "backlog/door.ts": "",
      "backlog/m.ts": "export const x = 1;",
      [from]: 'import { y } from "../loops/asks/a.ts"; export const x = 1;',
      "loops/asks/a.ts": "",
      "backlog/seal.json": JSON.stringify({ door: "backlog/door.ts", imports, leaving, entering }),
    };
    const map = mapOf({ asks: [], backlog: ["backlog/"], dispatch: [], shared: [] });
    const { code, lines } = run(repoWith(map, files, { "dispatch -> backlog": 1, "backlog -> asks": 1 }));
    return { code, tail: afterTotal(lines) };
  };

  it("reads a seal in a folder-mapped context's own folder, an import it lists as leaving passed (RISA-4799)", () => {
    const past = expect.stringMatching(/dispatch\/d\.ts -> backlog\/m\.ts.*backlog\/door\.ts/);
    expect(leavingRun({ "loops/asks/a.ts": "Part 8" })).toEqual({ code: 1, tail: [past] });
    expect(leavingRun({}).tail).toEqual([expect.stringMatching(/m\.ts -> loops\/asks.*sealed/), past]);
  });

  it("passes the one module a seal's imports name, not its context (RISA-4799)", () => {
    const passed = leavingRun({}, "backlog/m.ts", ["loops/asks/a.ts"]).tail;
    expect(passed).toEqual([expect.stringMatching(/^contexts: loops\/dispatch/)]);
    expect(leavingRun({}, "backlog/m.ts", ["loops/asks/b.ts"]).tail).toHaveLength(2);
  });

  it("exits 1 naming a leaving module nothing imports any more; a test's helper is judged by no seal (RISA-4799)", () => {
    expect(leavingRun({ "loops/asks/a.ts": "Part 8", "loops/asks/b.ts": "Part 5" }).tail).toContainEqual(
      expect.stringMatching(/no longer imports loops\/asks\/b\.ts/),
    );
    expect(leavingRun({}, "backlog/test-x.mjs").tail).toEqual([
      expect.stringMatching(/^contexts: loops\/dispatch/),
    ]);
  });

  it("passes an import past the door into a module listed as entering, and names one nothing takes any more (RISA-4930)", () => {
    const run = (/** @type {Record<string, string>} */ entering) =>
      leavingRun({}, "backlog/m.ts", ["asks"], entering);
    expect(run({ "backlog/m.ts": "Part 2" })).toEqual({ code: 0, tail: [] });
    expect(run({ "backlog/m.ts": "Part 2", "backlog/n.ts": "Part 2" }).tail).toEqual([
      expect.stringMatching(/nothing imports backlog's backlog\/n\.ts/),
    ]);
  });

  it("exits 1 on a seal whose door isn't there, naming its file", () => {
    const { "loops/new.mjs": _, ...files } = FILES;
    const seal = { "loops/b/seal.json": JSON.stringify({ door: "loops/gone.ts", imports: [] }) };
    const { code, lines } = run(repoWith(MAP, { ...files, ...seal }));
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("loops/b/seal.json");
  });
});
