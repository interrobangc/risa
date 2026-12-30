// rule-checks.ts: the runtime-dependency and tests-beside checks (RISA-2332), and the raw-child
// ratchet (RISA-3662), and the node_modules guard (RISA-3592).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  nodeModulesTs,
  rawChild,
  rawChildCount,
  runtimeDeps,
  scriptStarts,
  testsBeside,
} from "./rule-checks.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { lineWith } from "../test-support/line-with.ts";

/** A temp folder holding FILES (path to text). */
const folder = (files) => {
  const dir = testTempDir("rule-checks-");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
};

const failing = (files) =>
  testsBeside(
    folder(files),
    Object.keys(files).filter((f) => f.includes(".test.")),
  ).map((f) => f.path);

describe("runtimeDeps", () => {
  it("fails a dependency, an optional dependency and a peer not optional, not an optional peer", () => {
    expect(runtimeDeps({ dependencies: { a: "1.0.0" } })).toHaveLength(1);
    expect(runtimeDeps({ optionalDependencies: { a: "1.0.0" } })).toHaveLength(1);
    expect(runtimeDeps({ peerDependencies: { a: "1.0.0" } })).toHaveLength(1);
    const optional = { peerDependencies: { a: "1.0.0" }, peerDependenciesMeta: { a: { optional: true } } };
    expect(runtimeDeps(optional)).toEqual([]);
    expect(runtimeDeps({ devDependencies: { a: "1.0.0" } })).toEqual([]);
  });
});

describe("testsBeside", () => {
  it("passes a test naming a sibling by a dot-slash path or a quoted file name", () => {
    expect(
      failing({
        "a/x.mjs": "",
        "a/x.test.mjs": 'import "./x.mjs";\n',
        "b/x.sh": "",
        "b/y.test.mjs": 'run(join(HERE, "x.sh"));\n',
      }),
    ).toEqual([]);
  });

  it("passes an import with no extension, but not of itself (RISA-3477)", () => {
    expect(
      failing({
        "a/x.ts": "",
        "a/x.test.ts": 'import { x } from "./x";\n',
        "b/y.test.ts": 'import "./y.test";\nimport "./gone";\n',
      }),
    ).toEqual(["b/y.test.ts"]);
  });

  it("fails a test naming nothing beside it: itself, a parent's file, a subfolder, a missing file", () => {
    expect(
      failing({
        "x.mjs": "",
        "a/sub/x.mjs": "",
        "a/apart.test.mjs": 'import "../x.mjs";\nimport "./sub/x.mjs";\nread("gone.sh", "apart.test.mjs");\n',
      }),
    ).toEqual(["a/apart.test.mjs"]);
  });
});

// Built, so this file's own fixtures read as no import of it.
const CP = ["child", "process"].join("_");

describe("rawChildCount", () => {
  it("counts the starters whatever the import binds them to, not a marked call nor another function", () => {
    const text = [
      `import { execFileSync as run, spawn } from "node:${CP}";`,
      `import * as cp from "${CP}";`,
      `const { spawnSync: sync } = await import("node:${CP}");`,
      'run("git", ["status"]);',
      "spawn('a'); cp.execSync('b');",
      'sync("c");',
      `require("node:${CP}").fork("d");`,
      'run("git", ["log"]); // raw-child: the timing under test',
      "other.spawn('e'); execFileSync('f');",
    ].join("\n");
    expect(rawChildCount(text)).toBe(5);
  });
});

describe("rawChild", () => {
  const RAW = `import { execFileSync } from "node:${CP}";\nexecFileSync("git", ["status"]);\n`;
  const git = (repo, ...args) => runGroup("git", args, { cwd: repo, encoding: "utf8" });

  /** A repo whose main holds BASE (path to text), on a branch that writes HEAD over it. */
  const branched = (base, head) => {
    const repo = folder(base);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "base");
    git(repo, "checkout", "-qb", "work");
    for (const [path, text] of Object.entries(head)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    return { repo, files: [...new Set([...Object.keys(base), ...Object.keys(head)])] };
  };

  it("fails a new test file with a raw call, not one calling only runGroup nor a test-support file", () => {
    const { repo, files } = branched(
      { "a/kept.test.mjs": "" },
      {
        "a/new.test.mjs": RAW,
        "a/group.test.mjs": 'import { runGroup } from "../t.mjs";\nrunGroup("git", ["status"]);\n',
        "loops/test-support/helper.test.mjs": RAW,
      },
    );
    const { failures, skipped } = rawChild(repo, files);
    expect(skipped).toBe(false);
    expect(failures.map((f) => f.path)).toEqual(["a/new.test.mjs"]);
    expect(failures[0].why).toContain("runGroup");
  });

  it("passes a changed file held at its base count and fails one rising past it, naming both counts", () => {
    const { repo, files } = branched(
      { "a/same.test.mjs": RAW, "a/more.test.mjs": RAW },
      {
        "a/same.test.mjs": `${RAW}// edited\n`,
        "a/more.test.mjs": `${RAW}execFileSync("git", ["log"]);\n`,
      },
    );
    const { failures } = rawChild(repo, files);
    expect(failures.map((f) => f.path)).toEqual(["a/more.test.mjs"]);
    expect(failures[0].why).toMatch(/\b2\b.*\b1\b/);
  });

  it("doesn't count a launch inside a string, template text or a comment, but one in a ${} (RISA-3667)", () => {
    const fixture = [
      `const a = 'import { execFileSync } from "node:${CP}";';`,
      `const b = \`execFileSync("git", [\${n}]);\nimport { spawn } from "${CP}";\`;`,
      `/* import { execFileSync } from "node:${CP}";`,
      '   execFileSync("git", ["status"]); */',
      'const re = /execFileSync\\(/; // execFileSync("x")',
    ].join("\n");
    const call = 'execFileSync("git", ["log"]);';
    const { repo, files } = branched(
      { "a/kept.test.mjs": "" },
      {
        "a/fixture.test.mjs": fixture,
        "a/one.test.mjs": `${fixture}\n${RAW}`,
        "a/marked.test.mjs": `${fixture}\n${RAW.split("\n")[0]}\n${call} // raw-child: why`,
      },
    );
    const { failures } = rawChild(repo, files);
    expect(failures.map((f) => f.path)).toEqual(["a/one.test.mjs"]);
    expect(failures[0].why).toMatch(/^1 raw/);
    expect(rawChildCount(`${RAW}const c = \`\${execFileSync("git", ["log"])} text\`;`)).toBe(2);
  });

  it("reads a slash after a value as a division and after a statement head as a regex (RISA-3673)", () => {
    const head = `import { spawnSync } from "node:${CP}";\n`;
    expect(rawChildCount(`${head}count++ / spawnSync("git").status;`)).toBe(1);
    expect(rawChildCount(`${head}if (ready) /"/.test(text); spawnSync("git");`)).toBe(1);
    expect(rawChildCount(`${head}const r = f(a) / spawnSync("git").status;`)).toBe(1);
  });

  it("reads a renamed test file's count at its old path (RISA-3726)", () => {
    const head = `import { spawnSync } from "node:${CP}";\nspawnSync("git");\nspawnSync("git");\n`;
    const { repo } = branched({ "a/moved.test.mjs": head, "a/grown.test.mjs": head }, {});
    mkdirSync(join(repo, "a/sub"));
    git(repo, "mv", "a/moved.test.mjs", "a/sub/moved.test.mjs");
    git(repo, "mv", "a/grown.test.mjs", "a/sub/grown.test.mjs");
    writeFileSync(join(repo, "a/sub/grown.test.mjs"), `${head}spawnSync("git");\n`);
    writeFileSync(join(repo, "a/new.test.mjs"), head);
    const files = ["a/sub/moved.test.mjs", "a/sub/grown.test.mjs", "a/new.test.mjs"];
    const { failures } = rawChild(repo, files);
    expect(failures.map((f) => f.path)).toEqual(["a/sub/grown.test.mjs", "a/new.test.mjs"]);
    expect(failures[0].why).toMatch(/^3 raw .*, 2 at .*a\/grown\.test\.mjs/);
    expect(failures[1].why).toMatch(/^2 raw .*, 0 at/);
  });

  it("doesn't count a marked call", () => {
    const marked = `${RAW}execFileSync("git", ["log"]); // raw-child: the exit code under test\n`;
    const { repo, files } = branched({ "a/x.test.mjs": RAW }, { "a/x.test.mjs": marked });
    expect(rawChild(repo, files).failures).toEqual([]);
  });
});

describe("nodeModulesTs", () => {
  /** A throwaway git repo holding FILES, the tooling roots present. */
  const repo = (files) => {
    const dir = folder({ "loops/tooling-lint.mjs": "", "loops/tooling-tests.mjs": "", ...files });
    runGroup("git", ["init", "-q"], { cwd: dir });
    return dir;
  };
  const RUN = [["loops/run.sh", "here"]];
  const lines = (failures) => failures.map((f) => `${f.check}: ${f.path}: ${f.why}`);

  it("fails an export root whose imports reach a .ts file, naming the root and the .ts", () => {
    const dir = repo({
      "package.json": '{"exports":{"./loops/a.mjs":"./loops/a.mjs","./x/*":"./x/*"}}',
      "loops/run.sh": 'node "$here/tooling-lint.mjs"\n',
      "loops/a.mjs": 'import { b } from "./b.mjs";',
      "loops/b.mjs": 'import { c } from "../ci/c.ts";',
      "ci/c.ts": "export const c: number = 1;",
    });
    const failures = nodeModulesTs(dir, RUN);
    expect(failures.map((f) => [f.check, f.path])).toEqual([["node-modules-ts", "./loops/a.mjs"]]);
    expect(failures[0].why).toContain(join("ci", "c.ts"));
  });

  it("fails a start through $here/../ a script names that is itself a .ts", () => {
    const text = 'node "$here/check-plan.mjs" --x\nline=$(node "${here}/../ci/c.ts" gate)\n';
    expect(scriptStarts(text, "here")).toEqual(["./ci/c.ts", "./loops/check-plan.mjs"]);
    const dir = repo({
      "loops/run.sh": text,
      "loops/check-plan.mjs": "",
      "ci/c.ts": "export const c: number = 1;",
    });
    expect(nodeModulesTs(dir, RUN).map((f) => f.path)).toEqual(["./ci/c.ts"]);
  });

  it("names a missing start, and fails scripts starting no module as a stale pattern", () => {
    const missing = nodeModulesTs(repo({ "loops/run.sh": 'node "$here/gone.mjs"\n' }), RUN);
    expect(lines(missing)).toEqual([lineWith("node-modules-ts: ", "./loops/gone.mjs", "missing")]);
    const stale = nodeModulesTs(repo({ "loops/run.sh": 'node "$other/x.mjs"\necho done\n' }), RUN);
    expect(stale.map((f) => f.path)).toEqual(["loops/run.sh"]);
    expect(stale[0].why).toContain("stale");
  });

  // RISA-2654: a module a guarded root starts by a built path is walked too.
  const EXPORT_A = '{"exports":{"./loops/a.mjs":"./loops/a.mjs"}}';
  const LINT = { "loops/run.sh": 'node "$here/tooling-lint.mjs"\n', "package.json": EXPORT_A };
  const TS = "export const t: number = 1;";

  it("fails a root starting a module by join() that reaches a .ts, or starting a .ts itself", () => {
    const spawn = (name) => `spawnSync(process.execPath, [join(HERE, "${name}")]);`;
    const viaChild = nodeModulesTs(
      repo({
        ...LINT,
        "loops/a.mjs": spawn("child.mjs"),
        "loops/child.mjs": 'import "./x.ts";',
        "loops/x.ts": TS,
      }),
      RUN,
    );
    expect(viaChild.map((f) => f.path)).toEqual(["./loops/a.mjs"]);
    expect(viaChild[0].why).toContain(join("loops", "child.mjs"));
    expect(viaChild[0].why).toContain(join("loops", "x.ts"));
    const direct = nodeModulesTs(
      repo({ ...LINT, "loops/a.mjs": spawn("child.ts"), "loops/child.ts": TS }),
      RUN,
    );
    expect(direct.map((f) => f.path)).toEqual(["./loops/a.mjs"]);
    expect(direct[0].why).toContain(join("loops", "child.ts"));
  });

  it("follows a join() start with other calls among its arguments (RISA-3810)", () => {
    const files = {
      ...LINT,
      "loops/a.mjs": 'const C = join(dirname(fileURLToPath(import.meta.url)), "child.mjs");',
      "loops/child.mjs": 'import "./x.ts";',
      "loops/x.ts": TS,
    };
    expect(nodeModulesTs(repo(files), RUN).map((f) => f.path)).toEqual(["./loops/a.mjs"]);
    const noted = 'const C = join(HERE, // it doesn\'t (matter\n "child.mjs");';
    expect(nodeModulesTs(repo({ ...files, "loops/a.mjs": noted }), RUN)).toHaveLength(1);
  });

  it("follows a new URL() start", () => {
    const files = {
      ...LINT,
      "loops/a.mjs": 'const OPS = fileURLToPath(new URL("./hub-ops.mjs", import.meta.url));',
      "loops/hub-ops.mjs": 'import "./x.ts";',
      "loops/x.ts": TS,
    };
    expect(nodeModulesTs(repo(files), RUN).map((f) => f.path)).toEqual(["./loops/a.mjs"]);
  });

  // RISA-3723: a start is skipped as hooked by its own statement, not by its file naming the hook.
  it("walks an unhooked start beside a hooked one, skipping only starts after the hook", () => {
    const child = { "loops/child.mjs": 'import "./x.ts";', "loops/x.ts": TS };
    const guard = (a) => nodeModulesTs(repo({ ...LINT, ...child, "loops/a.mjs": a }), RUN);
    const hooked = 'spawnSync(node, [...TS_HOOK_ARGS, join(HERE, "child.mjs")]);';
    const both = guard(`${hooked}\nspawnSync(node, [join(HERE, "child.mjs")]);`);
    expect(both.map((f) => f.path)).toEqual(["./loops/a.mjs"]);
    expect(both[0].why).toContain(join("loops", "child.mjs"));
    expect(both[0].why).toContain(join("loops", "x.ts"));
    expect(guard(hooked)).toEqual([]);
    const viaConst =
      'const CHILD = join(HERE, "child.mjs");\nrun(cond ? ["--import", TS_HOOK, CHILD] : [CHILD]);';
    expect(guard(viaConst)).toEqual([]);
    const afterImport =
      'await import(new URL("./ts-hook.mjs", import.meta.url).href);\nconst u = new URL("./child.mjs", import.meta.url);';
    expect(guard(afterImport)).toEqual([]);
    expect(guard('env.HOOK = join(HERE, "child.mjs"); // session.sh preloads ts-hook.mjs')).toEqual([]);
  });

  // RISA-2615: lib.sh's hook block preloads ts-hook.mjs for every node the scripts start.
  it("lets a shell start reach a .ts only while lib.sh holds the hook block, still naming a missing one", () => {
    const files = {
      "loops/run.sh": 'node "$here/s.mjs"\n',
      "loops/s.mjs": 'import "./x.ts";',
      "loops/x.ts": TS,
    };
    const block = 'export NODE_OPTIONS="--import \\"$root/loops/commands/ts-hook.mjs\\""\n';
    expect(nodeModulesTs(repo(files), RUN).map((f) => f.path)).toEqual(["./loops/s.mjs"]);
    expect(nodeModulesTs(repo({ ...files, "loops/shared/lib.sh": block }), RUN)).toEqual([]);
    const gone = nodeModulesTs(
      repo({ "loops/run.sh": 'node "$here/gone.mjs"\n', "loops/shared/lib.sh": block }),
      RUN,
    );
    expect(lines(gone)).toEqual([lineWith("node-modules-ts: ", "./loops/gone.mjs", "missing")]);
  });

  it('makes a $(cd "$here" && pwd)/ start a root, its .ts reach failing', () => {
    const text = 'since="--x $(printf %q "$(cd "$here" && pwd)/vcs-list.mjs")"\n';
    expect(scriptStarts(text, "here")).toEqual(["./loops/vcs-list.mjs"]);
    const dir = repo({
      "loops/run.sh": text,
      "loops/vcs-list.mjs": 'import "./x.ts";',
      "loops/x.ts": TS,
    });
    expect(nodeModulesTs(dir, RUN).map((f) => f.path)).toEqual(["./loops/vcs-list.mjs"]);
  });

  // mjs-to-ts: a door loads the ts hook under node_modules, so what it imports may be .ts.
  it("ends the walk at a door that loads the hook, failing it without and any other .mjs", () => {
    const hook = 'await import("./commands/ts-hook.mjs");\n';
    const rest = 'const m = await import("./check-plan.ts");';
    const files = (path, door) => ({
      "package.json": `{"exports":{"./${path}":"./${path}"}}`,
      "loops/run.sh": 'node "$here/tooling-lint.mjs"\n',
      [path]: door,
      "loops/check-plan.ts": 'import "./x.ts";',
      "loops/x.ts": TS,
    });
    const DOOR = "loops/check-plan.mjs";
    expect(nodeModulesTs(repo(files(DOOR, hook + rest)), RUN)).toEqual([]);
    // a door loaded by require() holds no top-level await (tooling-record's)
    const required = 'require("./commands/ts-hook.mjs");\nconst m = require("./check-plan.ts");';
    expect(nodeModulesTs(repo(files(DOOR, required)), RUN)).toEqual([]);
    const early = 'require("./check-plan.ts");\nrequire("./commands/ts-hook.mjs");';
    expect(nodeModulesTs(repo(files(DOOR, early)), RUN).map((f) => f.path)).toContain(`./${DOOR}`);
    expect(lines(nodeModulesTs(repo(files(DOOR, rest)), RUN))).toContainEqual(
      lineWith("node-modules-ts: ", DOOR, "hook"),
    );
    const other = nodeModulesTs(repo(files("loops/a.mjs", hook + rest)), RUN);
    expect(other.map((f) => f.path)).toContain("./loops/a.mjs");
  });

  // RISA-3796: Node links a door's static imports, and runs an earlier import(), with no hook yet.
  it("walks what a door imports before its hook", () => {
    const HOOK = 'await import("./commands/ts-hook.mjs");';
    const LOAD = 'const m = await import("./check-plan.ts");';
    const DOOR = "loops/check-plan.mjs";
    const whys = (door) =>
      nodeModulesTs(
        repo({
          "package.json": `{"exports":{"./${DOOR}":"./${DOOR}"}}`,
          "loops/run.sh": 'node "$here/tooling-lint.mjs"\n',
          [DOOR]: door,
          "loops/check-plan.ts": TS,
          "loops/helper.mjs": 'import "./x.ts";',
          "loops/x.ts": TS,
        }),
        RUN,
      ).map((f) => f.why);
    const twin = [expect.stringContaining(join("loops", "check-plan.ts"))];
    expect(whys(`${LOAD}\n${HOOK}`)).toEqual(twin);
    expect(whys(`${HOOK}\n${LOAD}\nexport {\n  t,\n} from "./check-plan.ts";`)).toEqual(twin);
    expect(whys(`import { h } from "./helper.mjs";\n${HOOK}\n${LOAD}`)).toEqual([
      expect.stringContaining(join("loops", "x.ts")),
    ]);
    expect(whys(`/** @typedef {import("./check-plan.ts").T} T */\n${HOOK}\n${LOAD}`)).toEqual([]);
  });

  // mjs-to-ts-folders-1: ci/ci-runs.mjs, outside loops/, names the hook from ci/.
  it("ends the walk at a ci/ door that loads the hook by its path from ci/", () => {
    const DOOR = "ci/ci-runs.mjs";
    const paths = (door) =>
      nodeModulesTs(
        repo({
          "package.json": `{"exports":{"./${DOOR}":"./${DOOR}"}}`,
          "loops/run.sh": 'node "$here/tooling-lint.mjs"\n',
          [DOOR]: door,
          "ci/ci-io.mjs": 'import "../loops/x.ts";',
          "loops/x.ts": TS,
        }),
        RUN,
      ).map((f) => f.path);
    const LOAD = 'const io = await import("./ci-io.mjs");';
    expect(paths(`await import("../loops/commands/ts-hook.mjs");\n${LOAD}`)).toEqual([]);
    expect(paths(LOAD)).toEqual([`./${DOOR}`]);
    // the loops/ doors' path, read from ci/, is no hook
    expect(paths(`await import("./commands/ts-hook.mjs");\n${LOAD}`)).toEqual([`./${DOOR}`]);
  });

  it("ends on a start cycle and reports no start missing on disk", () => {
    const dir = repo({
      ...LINT,
      "loops/a.mjs": 'run(join(HERE, "b.mjs")); run(join(HERE, "gone.ts"));',
      "loops/b.mjs": 'run(resolve(HERE, "sub", "..", "a.mjs"));',
    });
    expect(nodeModulesTs(dir, RUN)).toEqual([]);
  });
});

describe("the CLI", () => {
  const CLI = new URL("./rule-checks.ts", import.meta.url).pathname;

  it("exits 0 on Risa's own tree", () => {
    const run = runGroup("node", [CLI], {
      cwd: new URL("../..", import.meta.url).pathname,
      encoding: "utf8",
    });
    expect(run.stderr).toBe("");
    expect(run.status, run.stdout).toBe(0);
  });

  it("exits 1 on a tracked failure", () => {
    const repo = folder({ "package.json": '{"dependencies":{"a":"1.0.0"}}' });
    runGroup("git", ["init", "-q"], { cwd: repo });
    runGroup("git", ["add", "."], { cwd: repo });
    expect(runGroup("node", [CLI], { cwd: repo, encoding: "utf8" }).status).toBe(1);
  });

  it("judges a new test before it is tracked (RISA-4488)", () => {
    const repo = folder({ "package.json": "{}", "a/apart.test.mjs": 'import "../x.mjs";\n' });
    runGroup("git", ["init", "-q"], { cwd: repo });
    const run = runGroup("node", [CLI], { cwd: repo, encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("tests-beside: a/apart.test.mjs");
  });
});
