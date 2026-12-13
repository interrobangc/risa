// loops/checks/require-async.ts: the require-async rule check (RISA-2822). A module loaded by
// require() can't hold a top-level await anywhere in its import graph: Node throws
// ERR_REQUIRE_ASYNC_MODULE at the call, at run time, on the path that first reaches it
// (backlog/backlog-home.mjs requires backlog-rows.mjs, which reaches registry.mjs; an import of
// loops/context-map.mjs there, with its top-level await, broke it). The check collects each
// tracked non-test .mjs or .ts module under loops/, backlog/ and ci/ that requires a relative
// literal (`require("./x.mjs")`), and one `node` child requires each target through
// createRequire from its requirer: a target that throws ERR_REQUIRE_ASYNC_MODULE fails, naming
// both. Any other load error isn't this rule's. rule-checks.ts runs it on Risa's own tree.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { Failure } from "./rule-checks.ts";

const DIRS = ["loops", "backlog", "ci"];
const MODULE = /\.(mjs|ts)$/;
const TEST_FILE = /\.(test|spec)\.[^/]*$/;
/** A require() of a relative string literal: `require("./x.mjs")`, `require('../y/z.ts')`. */
const REQUIRE = /\brequire\(\s*(["'`])(\.\.?\/[^"'`\n]+)\1\s*\)/g;

/** The child: requires each [requirer, spec] pair from stdin; prints the indices that threw it. */
const CHILD = `
const { createRequire } = require("node:module");
const { writeSync } = require("node:fs");
const pairs = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const hit = [];
pairs.forEach(([from, spec], i) => {
  try {
    createRequire(from)(spec);
  } catch (e) {
    if (e && e.code === "ERR_REQUIRE_ASYNC_MODULE") hit.push(i);
  }
});
writeSync(1, "\\nrequire-async:" + JSON.stringify(hit) + "\\n");
process.exit(0);
`;

/** REPO's tracked files that are in the working tree. */
const trackedFiles = (repo: string): string[] =>
  execFileSync("git", ["-C", repo, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter((file: string) => file && existsSync(join(repo, file)));

/**
 * The relative requires of REPO's modules among FILES (repo paths; default its tracked files):
 * each requirer's path and the target's, the spec as written.
 */
export function relativeRequires(
  repo: string,
  files: readonly string[] = trackedFiles(repo),
): { requirer: string; spec: string; target: string }[] {
  const found: { requirer: string; spec: string; target: string }[] = [];
  for (const file of files) {
    if (!DIRS.includes(file.split("/")[0] ?? "") || !MODULE.test(file) || TEST_FILE.test(file)) continue;
    if (file.split("/").includes("node_modules")) continue;
    const text = readFileSync(join(repo, file), "utf8");
    if (!text.includes("require(")) continue;
    for (const m of text.matchAll(REQUIRE)) {
      const spec = m[2]!;
      found.push({ requirer: file, spec, target: relative(repo, resolve(repo, dirname(file), spec)) });
    }
  }
  return found;
}

/**
 * A failure per relative require in REPO's modules (FILES, repo paths; default its tracked
 * files) whose target's import graph holds a top-level await. Throws when the child can't run.
 */
export function requireAsync(repo: string, files?: readonly string[]): Failure[] {
  const requires = relativeRequires(repo, files);
  if (!requires.length) return [];
  const pairs = requires.map(({ requirer, spec }) => [join(repo, requirer), spec]);
  const r = spawnSync(process.execPath, ["-e", CHILD], {
    cwd: repo,
    input: JSON.stringify(pairs),
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const line = /\nrequire-async:(\[[\d,]*\])\n/.exec(r.stdout ?? "");
  if (!line) {
    const why = r.error?.message ?? (r.stderr.trim().split("\n").at(-1) || `exit ${r.status}`);
    throw new Error(`require-async: the node child failed (${why})`);
  }
  return (JSON.parse(line[1]!) as number[]).map((i) => {
    const { requirer, target } = requires[i]!;
    return {
      check: "require-async",
      path: requirer,
      why: `requires ${target}, whose import graph holds a top-level await`,
    };
  });
}
