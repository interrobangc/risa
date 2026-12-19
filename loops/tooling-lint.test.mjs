// tooling-lint.mjs on a throwaway git repo with a changed tooling file, the sample
// project's config pointing at tier data that doesn't load. That failure only
// shows once the lint finds a trunk to diff against, so it also tells which
// trunk the lint read. The version check runs on the same repo with a
// package.json and v* tags added.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONFIG_NAME } from "./config/config.ts";
import { SAMPLE_CONFIG } from "./sample-project/repo.mjs";
import { nodeModulesCopy } from "./test-support/node-modules-copy.ts";
import { runGroup, tempDir } from "./test-support/test-temp.mjs";

const LINT = join(import.meta.dirname, "tooling-lint.mjs");
const SAMPLE_ROOT = dirname(SAMPLE_CONFIG);
const SKIPPED = "tooling lint: no trunk to diff against; skipped\n";

/** @type {string[]} */
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * A repo whose config names `trunk`, its first commit on `branch`, then broken tier
 * data and a new tooling file on a work branch.
 * @param {{ branch: string, trunk: string }} opts
 */
function fixture({ branch, trunk }) {
  const root = tempDir("tooling-lint-");
  roots.push(root);
  const git = (/** @type {string[]} */ ...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: root,
    });
  git("init", "-q", "-b", branch);
  const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  config.branches.trunk = trunk;
  for (const rel of [config.paths.checkPlanRules, config.paths.tierData]) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    copyFileSync(join(SAMPLE_ROOT, rel), join(root, rel));
  }
  writeFileSync(join(root, CONFIG_NAME), JSON.stringify(config));
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  git("checkout", "-q", "-b", "work");
  writeFileSync(join(root, config.paths.tierData), '{"tiers": "broken"}');
  mkdirSync(join(root, "loops"), { recursive: true });
  writeFileSync(join(root, "loops/x.mjs"), "export const x = 1;\n");
  return root;
}

/** @param {string} root @param {Record<string, string>} [extra] */
function lint(root, extra = {}) {
  const { RISA_TOOLING_LINT: _off, TRUNK: _trunk, ...env } = process.env;
  return spawnSync("node", [LINT], {
    cwd: root,
    encoding: "utf8",
    env: { ...env, RISA_CONFIG: join(root, CONFIG_NAME), ...extra },
  });
}

describe("tooling-lint", () => {
  it("prints one line and exits non-zero on tier data that doesn't load, never a stack", () => {
    const r = lint(fixture({ branch: "dev", trunk: "dev" }), { TRUNK: "dev" });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe("");
    const lines = r.stderr.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^tooling lint: .*tiers\.json: /);
    expect(r.stderr).not.toMatch(/TierDataError|\n\s+at /);
  });

  it("diffs against the config's trunk when TRUNK isn't set", () => {
    const r = lint(fixture({ branch: "main", trunk: "main" }));
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^tooling lint: .*tiers\.json: /);

    // a repo with only dev, whose config names main: dev is no longer the default
    expect(lint(fixture({ branch: "dev", trunk: "main" })).stdout).toBe(SKIPPED);
  });

  it("lets TRUNK override the config's trunk", () => {
    const r = lint(fixture({ branch: "main", trunk: "main" }), { TRUNK: "elsewhere" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(SKIPPED);
    expect(lint(fixture({ branch: "dev", trunk: "main" }), { TRUNK: "dev" }).status).toBe(2);
  });

  // RISA-4666: locally the lint fixes the format, in CI it only checks.
  describe("a changed tooling file's format", () => {
    const UGLY = '{"a":1,\n\n\n"b":[1,2]}';
    /** A fixture whose tier data loads, with TEXT as a changed tooling file. @param {string} text */
    function withFile(text) {
      const root = fixture({ branch: "main", trunk: "main" });
      expect(runGroup("git", ["checkout", "-q", "--", "."], { cwd: root }).status).toBe(0);
      rmSync(join(root, "loops/x.mjs"));
      const file = join(root, "loops/x.json");
      writeFileSync(file, text);
      return { root, file };
    }

    it("is fixed and passes locally; in CI it fails and the file stays as it was", () => {
      const { root, file } = withFile(UGLY);
      expect(lint(root, { CI: "true", RISA_CHECK_STATE: "" }).status).toBe(1);
      expect(readFileSync(file, "utf8")).toBe(UGLY);

      const r = lint(root, { CI: "", RISA_CHECK_STATE: "" });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("loops/x.json");
      expect(readFileSync(file, "utf8")).not.toBe(UGLY);
      expect(lint(root, { CI: "true", RISA_CHECK_STATE: "" }).status).toBe(0);
    });

    it("fails on a file that can't be parsed, locally and in CI", () => {
      const { root } = withFile('{"a": ,,');
      for (const CI of ["", "true"]) expect(lint(root, { CI, RISA_CHECK_STATE: "" }).status).toBe(1);
    });
  });

  describe("package.json's version against the newest tag", () => {
    /** @param {string} version @param {string[]} tags */
    function versioned(version, tags) {
      const root = fixture({ branch: "main", trunk: "main" });
      const git = (/** @type {string[]} */ ...args) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
          cwd: root,
        });
      writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x", version }));
      git("add", "package.json");
      git("commit", "-q", "-m", "version");
      for (const tag of tags) git("tag", tag);
      // an unreachable tag above everything never counts
      git("checkout", "-q", "-b", "side");
      git("commit", "-q", "--allow-empty", "-m", "side");
      git("tag", "v9.0.0");
      git("checkout", "-q", "work");
      return root;
    }
    const run = (/** @type {string} */ root) => lint(root, { TRUNK: "elsewhere" });

    it("fails in one line when a tag is above the version", () => {
      const r = run(versioned("0.1.2", ["v0.1.1", "v0.1.10"]));
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toBe(
        "tooling lint: package.json's version 0.1.2 is below the newest tag v0.1.10; bump it (a release bumps the version, then tags)\n",
      );
    });

    it("passes when the newest tag is equal to or below the version", () => {
      for (const [version, tags] of /** @type {[string, string[]][]} */ ([
        ["0.1.8", ["v0.1.7", "v0.1.8"]],
        ["0.2.0", ["v0.1.9"]],
        ["1.0.0", ["v0.9.12"]],
      ])) {
        const r = run(versioned(version, tags));
        expect(r.status).toBe(0);
        expect(r.stderr).toBe("");
        expect(r.stdout).toBe(SKIPPED);
      }
    });

    it("skips, saying so, when no tag is reachable", () => {
      const r = run(versioned("0.1.2", []));
      expect(r.status).toBe(0);
      expect(r.stdout).toBe(`tooling lint: no v* tag reachable from HEAD; version check skipped\n${SKIPPED}`);
    });
  });
});

// mjs-to-ts: under node_modules Node strips no types, so a door that loads no hook fails only there.
describe("the tooling doors from a project's node_modules", () => {
  it("run both and exit as the .ts do, tooling-tests starting project-check there", () => {
    const copy = nodeModulesCopy([
      "loops/tooling-lint.mjs",
      "loops/tooling-tests.mjs",
      "loops/project-check.mjs",
      "loops/shared/lib.sh",
      "loops/landing/unsynced.sh",
    ]);
    const root = fixture({ branch: "main", trunk: "main" });
    const { RISA_TOOLING_LINT: _off, TRUNK: _trunk, ...env } = process.env;
    const run = (/** @type {string} */ script) => {
      const r = runGroup("node", [script], {
        cwd: root,
        encoding: "utf8",
        env: { ...env, RISA_CONFIG: join(root, CONFIG_NAME) },
      });
      return [r.status, r.stdout, r.stderr];
    };
    for (const name of ["tooling-lint", "tooling-tests"]) {
      const direct = run(join(import.meta.dirname, `${name}.ts`));
      // broken tier data: the lint and the project check each name it and fail
      expect(direct[0]).not.toBe(0);
      expect(`${direct[1]}${direct[2]}`).toMatch(/tiers\.json/);
      expect(run(join(copy, "loops", `${name}.mjs`))).toEqual(direct);
    }
  });

  it("loads ci/ci-runs.mjs and requires the tooling-record door it reaches", () => {
    const copy = nodeModulesCopy(["ci/ci-runs.mjs", "loops/tooling-record.mjs", "loops/tooling-record.ts"]);
    // require(), as dispatch/job.ts loads the door
    const code = `await import("risa/ci/ci-runs.mjs");
const { createRequire } = await import("node:module");
console.log(typeof createRequire(process.cwd() + "/x.js")("./node_modules/risa/loops/tooling-record.mjs").toolingRunStart);`;
    const r = runGroup("node", ["--input-type=module", "-e", code], {
      cwd: join(copy, "../.."),
      encoding: "utf8",
    });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "function\n", ""]);
  });
});
