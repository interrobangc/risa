// rule-checks.ts: the runtime-dependency and tests-beside checks (RISA-2332).
import { ESLint } from "eslint";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { plugin } from "./lint-silent-catch.ts";
import { runtimeDeps, testsBeside } from "./rule-checks.ts";
import { runGroup, testTempDir } from "./test-temp.mjs";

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
    const run = runGroup("node", [CLI], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" });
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

describe("the silent-catch list on a branch (RISA-2941)", () => {
  const SILENT = "try { g(); } catch {}\n";
  const git = (repo, ...args) => {
    const run = runGroup("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(run.status, run.stderr).toBe(0);
  };
  const write = (repo, files) => {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(repo, path), text);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "change");
  };
  /** The files REPO's list fails, linted as Risa's config lints them. */
  const failing = async (repo) => {
    const listed = JSON.parse(readFileSync(join(repo, "silent-catches.json"), "utf8"));
    const eslint = new ESLint({
      cwd: repo,
      overrideConfigFile: true,
      overrideConfig: [{ plugins: { risa: plugin }, rules: { "risa/silent-catch": ["error", listed] } }],
    });
    const results = await eslint.lintFiles(["*.mjs"]);
    return results.filter((r) => r.errorCount).map((r) => r.filePath.slice(repo.length + 1));
  };

  it("passes after main gains or loses an unrelated catch, and fails a new catch on the branch", async () => {
    const repo = folder({});
    git(repo, "init", "-q", "-b", "main");
    write(repo, {
      "a.mjs": SILENT,
      "m.mjs": SILENT + SILENT,
      "z.mjs": "g();\n",
      "silent-catches.json": '{\n  "a.mjs": 1,\n  "m.mjs": 2\n}\n',
    });
    git(repo, "checkout", "-qb", "slice");
    write(repo, { "a.mjs": "g();\n" });
    git(repo, "checkout", "-q", "main");
    write(repo, {
      "m.mjs": SILENT,
      "z.mjs": SILENT,
      "silent-catches.json": '{\n  "a.mjs": 1,\n  "m.mjs": 2,\n  "z.mjs": 1\n}\n',
    });
    git(repo, "checkout", "-q", "slice");
    git(repo, "merge", "-q", "--no-edit", "main");
    expect(await failing(repo)).toEqual([]);
    write(repo, { "z.mjs": SILENT + SILENT });
    expect(await failing(repo)).toEqual(["z.mjs"]);
  });
});
