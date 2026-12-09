// rule-checks.ts --project: Risa's file checks on a configured project (RISA-2328).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup, testTempDir } from "./test-temp.mjs";

const CLI = new URL("./rule-checks.ts", import.meta.url).pathname;
const FIXTURE = new URL("./fixture-project/risa.json", import.meta.url).pathname;

/** A temp git project on `main` with the fixture config (CHECKS set), a dependency, an apart test. */
const project = (checks) => {
  const dir = testTempDir("rules-project-");
  const config = JSON.parse(readFileSync(FIXTURE, "utf8"));
  if (checks) config.checks = checks;
  writeFileSync(join(dir, "risa.json"), JSON.stringify(config));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { left: "1.0.0" } }));
  const git = (...args) => runGroup("git", ["-C", dir, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
  writeFileSync(join(dir, "alone.test.mjs"), "export {};\n");
  writeFileSync(join(dir, "big.mjs"), "x\n".repeat(700));
  return dir;
};

const run = (dir) => runGroup("node", [CLI, "--project"], { cwd: dir, encoding: "utf8" });

describe("rule-checks --project", () => {
  it("exits 1 with a failure from each of the three checks", () => {
    const r = run(project());
    expect(r.status).toBe(1);
    for (const check of ["runtime-deps", "tests-beside", "line-limit"])
      expect(r.stdout).toContain(`${check}: `);
  });

  it("exits 0 when checks.off names all three", () => {
    expect(run(project({ off: ["runtime-deps", "tests-beside", "line-limit"] })).status).toBe(0);
  });

  it("is a config problem naming an unknown check", () => {
    const r = run(project({ off: ["nope"] }));
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("nope");
  });
});
