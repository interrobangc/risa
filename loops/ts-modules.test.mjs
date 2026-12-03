// TypeScript modules in the toolchain (ddd-command-router-1 slice 1): the context map
// counts a .ts module, the report and the fixture copier follow a .ts import, Node runs
// a .ts file unbuilt, and no module a project runs from node_modules reaches one.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { MAP_PATH, mapProblems, moduleFiles } from "./context-map.mjs";
import { crossImports } from "./context-report.mjs";
import { ROOT, reachable } from "./test-backlog-files.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

/** A git repo holding FILES (path to text), untracked. @param {Record<string, string>} files */
const repoWith = (files) => {
  const repo = testTempDir("risa-ts-modules-");
  const r = runGroup("git", ["-C", repo, "init", "-q"], { encoding: "utf8", limit: 30 });
  if (r.status !== 0) throw new Error(`git init: ${String(r.stderr)}`);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  return repo;
};

/** @param {Record<string, string[]>} byName @returns {import("./context-map.mjs").ContextMap} */
const mapOf = (byName) => ({
  contexts: Object.entries(byName).map(([name, modules]) => ({ name, purpose: `${name} things`, modules })),
});

describe("moduleFiles and mapProblems", () => {
  it("count a .ts module, leave out a .test.ts and both declaration spellings, and name an unmapped .ts", () => {
    const repo = repoWith({
      "loops/a.mjs": "",
      "loops/route.ts": "",
      "loops/route.test.ts": "",
      "loops/shim.d.ts": "",
      "loops/shim.d.mts": "",
    });
    const files = moduleFiles(repo);
    expect(files).toEqual(["loops/a.mjs", "loops/route.ts"]);
    expect(mapProblems(mapOf({ a: ["loops/a.mjs"] }), files, { folders: [] }).unmapped).toEqual([
      "loops/route.ts",
    ]);
  });
});

describe("crossImports", () => {
  it("reports an edge into a .ts module and one out of it", () => {
    const map = mapOf({ a: ["loops/a.mjs"], commands: ["loops/route.ts"], b: ["loops/b.mjs"] });
    const repo = repoWith({
      [MAP_PATH]: JSON.stringify(map),
      "loops/a.mjs": 'import { route } from "./route.ts";',
      "loops/route.ts": 'import type { B } from "./b.mjs";\nexport const route: string = "x";',
      "loops/b.mjs": "export const b = 1;",
    });
    const r = crossImports(map, repo);
    expect(r.edges.map((e) => `${e.from} -> ${e.to}`)).toEqual([
      "loops/a.mjs -> loops/route.ts",
      "loops/route.ts -> loops/b.mjs",
    ]);
    expect(r.unmapped).toEqual([]);
  });
});

describe("reachable", () => {
  it("follows a .mjs root into the .ts it imports and on to what that imports", () => {
    const repo = repoWith({
      "loops/root.mjs": 'import { route } from "./route.ts";',
      "loops/route.ts": 'import { table } from "./table.ts";\nimport type { X } from "./x.mjs";',
      "loops/table.ts": "export const table: string[] = [];",
      "loops/x.mjs": "",
    });
    const found = [...reachable(["loops/root.mjs"], repo)].map((f) => relative(repo, f)).sort();
    expect(found).toEqual(["loops/root.mjs", "loops/route.ts", "loops/table.ts", "loops/x.mjs"]);
  });
});

describe("node", () => {
  it("runs a .ts file with a type annotation and writes nothing on stderr", () => {
    const repo = repoWith({
      "package.json": '{ "type": "module" }',
      "main.ts": "const n: number = 2;\nconsole.log(n * 21);",
    });
    const r = runGroup("node", [join(repo, "main.ts")], { cwd: repo, encoding: "utf8", limit: 30 });
    expect({ code: r.status, out: String(r.stdout).trim(), err: String(r.stderr) }).toEqual({
      code: 0,
      out: "42",
      err: "",
    });
  });
});

describe("the node_modules guard", () => {
  // Node refuses to strip types under node_modules, so a module a project runs from its
  // node_modules copy of Risa must reach no .ts file: package.json's exports, and the
  // tooling lint and tests, which one project runs from there.
  it("no module a project runs from node_modules reaches a .ts file", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    const roots = [
      ...Object.values(pkg.exports ?? {})
        .map(String)
        .filter((p) => !p.includes("*")),
      "./loops/tooling-lint.mjs",
      "./loops/tooling-tests.mjs",
    ];
    expect(roots.filter((r) => !existsSync(join(ROOT, r)))).toEqual([]);
    const lines = roots.flatMap((r) =>
      [...reachable([r], ROOT)]
        .filter((f) => f.endsWith(".ts"))
        .map((f) => `${r} reaches ${relative(ROOT, f)}: Node won't strip its types under node_modules`),
    );
    expect(lines).toEqual([]);
  });
});
