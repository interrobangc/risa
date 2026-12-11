// rule-checks.ts: the runtime-dependency and tests-beside checks (RISA-2332).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { runtimeDeps, testsBeside } from "./rule-checks.ts";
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
