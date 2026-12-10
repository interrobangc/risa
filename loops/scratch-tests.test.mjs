// The guard on scratch tests (*.scratch.test.mjs, test-rules PRD): a slice's throwaway
// tests run only in the `scratch` project, which exists only under RISA_SCRATCH=1, and
// never land. Each case loads vitest.config.mjs fresh in a child process (a second
// import() here would return the cached module), with the variable set or removed.
import { matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runGroup } from "./test-support/test-temp.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CONFIG = new URL("../vitest.config.mjs", import.meta.url).href;
const SCRATCH = "**/*.scratch.test.mjs";

/** The config's projects, loaded in a child with RISA_SCRATCH as given (undefined: removed). */
function projects(scratch) {
  const env = { ...process.env };
  delete env.RISA_SCRATCH;
  if (scratch !== undefined) env.RISA_SCRATCH = scratch;
  const script = `const c = (await import(${JSON.stringify(CONFIG)})).default;
process.stdout.write(JSON.stringify(c.test.projects.map((p) => p.test)));`;
  const r = runGroup(process.execPath, ["--input-type=module", "-e", script], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    limit: 60,
  });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout);
}

const matches = (path, globs) => (globs ?? []).some((g) => matchesGlob(path, g));

describe("scratch tests", () => {
  it("without RISA_SCRATCH: no scratch project, and every project excludes scratch files", () => {
    const list = projects(undefined);
    expect(list.map((p) => p.name)).not.toContain("scratch");
    expect(list.length).toBeGreaterThan(0);
    for (const p of list) expect(p.exclude, p.name).toContain(SCRATCH);
  });

  it("with RISA_SCRATCH=1: the scratch project collects only scratch files", () => {
    const list = projects("1");
    const scratch = list.find((p) => p.name === "scratch");
    expect(scratch).toBeDefined();
    expect(matches("loops/x.scratch.test.mjs", scratch.include)).toBe(true);
    expect(matches("backlog/x.scratch.test.mjs", scratch.include)).toBe(true);
    for (const plain of ["loops/x.test.mjs", "ci/x.test.mjs", "loops/x.scratch.mjs"])
      expect(matches(plain, scratch.include), plain).toBe(false);
    expect(matches("node_modules/a/x.scratch.test.mjs", scratch.exclude)).toBe(true);
    expect(matches(".loops/t-1/loops/x.scratch.test.mjs", scratch.exclude)).toBe(true);
    for (const p of list.filter((q) => q.name !== "scratch")) expect(p.exclude, p.name).toContain(SCRATCH);
  });

  it("git tracks no scratch file", () => {
    const r = runGroup("git", ["ls-files", "--", "*.scratch.test.mjs"], { cwd: ROOT, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("");
  });
});
