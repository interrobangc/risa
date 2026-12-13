// rule-checks.ts: the runtime-dependency and tests-beside checks (RISA-2332), and the raw-child
// ratchet (RISA-3662).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { rawChild, rawChildCount, runtimeDeps, testsBeside } from "./rule-checks.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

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

  it("doesn't count a marked call", () => {
    const marked = `${RAW}execFileSync("git", ["log"]); // raw-child: the exit code under test\n`;
    const { repo, files } = branched({ "a/x.test.mjs": RAW }, { "a/x.test.mjs": marked });
    expect(rawChild(repo, files).failures).toEqual([]);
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
});
