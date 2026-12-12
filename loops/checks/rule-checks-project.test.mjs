// rule-checks.ts --project: Risa's file checks on a configured project (RISA-2328).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configProblems } from "../config/config.mjs";
import { projectChecks } from "./rule-checks.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./rule-checks.ts", import.meta.url).pathname;
// Risa's own dev copy of ESLint stands in for the project's.
const RISA_ESLINT = new URL("../../package.json", import.meta.url).pathname;
const FIXTURE = new URL("../fixture-project/risa.json", import.meta.url).pathname;

/** The fixture project's config, with CHECKS as its checks group when given. */
const configWith = (checks) => {
  const config = JSON.parse(readFileSync(FIXTURE, "utf8"));
  if (checks) config.checks = checks;
  return config;
};

/**
 * A temp git project on the fixture's trunk, `dev`, with no `main` (CHECKS in its config):
 * a dependency and an empty lint config committed, then uncommitted a test naming nothing
 * beside it, a new 700-line file and a module with a silent catch.
 */
const project = (checks) => {
  const dir = testTempDir("rules-project-");
  writeFileSync(join(dir, "risa.json"), JSON.stringify(configWith(checks)));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { left: "1.0.0" } }));
  writeFileSync(join(dir, "eslint.config.mjs"), "export default [];\n");
  const git = (...args) => runGroup("git", ["-C", dir, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", configWith().branches.trunk);
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "base");
  writeFileSync(join(dir, "alone.test.mjs"), "export {};\n");
  writeFileSync(join(dir, "big.mjs"), "x\n".repeat(700));
  writeFileSync(join(dir, "pick.mjs"), "try {\n  globalThis.f();\n} catch {}\n");
  return dir;
};

const run = (dir) => runGroup("node", [CLI, "--project"], { cwd: dir, encoding: "utf8" });

const ALL = ["runtime-deps", "tests-beside", "line-limit", "silent-catch"];

describe("rule-checks --project", () => {
  it("fails each of the file checks, the line limit read against the trunk, and exits 1", async () => {
    const dir = project();
    expect(configWith().branches.trunk).toBe("dev");
    const { failures, skipped } = await projectChecks(dir, configWith(), { eslintFrom: RISA_ESLINT });
    expect(skipped).toEqual([]);
    expect(failures.map((f) => [f.check, f.path]).sort()).toEqual([
      ["line-limit", "big.mjs"],
      ["runtime-deps", "package.json"],
      ["silent-catch", "pick.mjs"],
      ["tests-beside", "alone.test.mjs"],
    ]);
    expect(run(dir).status).toBe(1);
  });

  it("skips every check checks.off names, and the command exits 0", async () => {
    const dir = project({ off: ALL });
    const { failures, skipped } = await projectChecks(dir, configWith({ off: ALL }));
    expect(failures).toEqual([]);
    expect(skipped.map((s) => s.check).sort()).toEqual([...ALL].sort());
    expect(run(dir).status).toBe(0);
  });

  it("makes an unknown name in checks.off a config problem naming it", () => {
    const problems = configProblems(configWith({ off: ["nope"] }));
    expect(problems.filter((p) => p.startsWith("checks.off.0:") && p.includes("nope"))).toHaveLength(1);
    expect(configProblems(configWith({ off: ALL }))).toEqual([]);
    const r = run(project({ off: ["nope"] }));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("nope");
  });
});
