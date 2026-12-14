// The land template is built once per run, not once per test file (RISA-1306).
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { useCompileCache } from "./compile-cache.ts";
import { commit, git, landTemplate, root, templateKey, usePreparedLandRepo } from "./land-fixture.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

// A stand-in for buildTemplate: logs each build and leaves a marker naming WHO.
const builder =
  (log, who = "a") =>
  (dir) => {
    log.push(dir);
    writeFileSync(join(dir, "built-by"), who);
  };

describe("landTemplate", () => {
  it("builds once: a second call reuses the first's dir", () => {
    const base = testTempDir("land-template-test-");
    const log = [];
    const first = landTemplate({ base, key: "0123456789abcdef", build: builder(log) });
    const second = landTemplate({ base, key: "0123456789abcdef", build: builder(log) });
    expect(second).toBe(first);
    expect(log).toHaveLength(1);
    expect(readFileSync(join(first, "built-by"), "utf8")).toBe("a");
    expect(existsSync(log[0])).toBe(false);
  });

  it("racing builders end with one complete template, which both callers see", () => {
    const base = testTempDir("land-template-test-");
    const log = [];
    const key = "fedcba9876543210";
    let inner;
    // A is still building when B starts, builds and renames into place first.
    const a = landTemplate({
      base,
      key,
      build: (dir) => {
        builder(log, "a")(dir);
        inner = landTemplate({ base, key, build: builder(log, "b") });
      },
    });
    expect(log).toHaveLength(2);
    expect(a).toBe(inner);
    expect(readFileSync(join(a, "built-by"), "utf8")).toBe("b");
    expect(readdirSync(base)).toEqual([`land-template-${key}`]);
    for (const dir of log) expect(existsSync(dir)).toBe(false);
  });

  it("builds a new template for a changed key and drops one unused for a day", () => {
    const base = testTempDir("land-template-test-");
    const log = [];
    const old = landTemplate({ base, key: "1111111111111111", build: builder(log) });
    const day = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    utimesSync(old, day, day);
    mkdirSync(join(base, "land-template-2222222222222222"));
    const fresh = landTemplate({ base, key: "3333333333333333", build: builder(log) });
    expect(fresh).not.toBe(old);
    expect(log).toHaveLength(2);
    expect(readdirSync(base).sort()).toEqual([
      "land-template-2222222222222222",
      "land-template-3333333333333333",
    ]);
  });
});

describe("templateKey", () => {
  it("is the same for an unchanged checkout", () => {
    expect(templateKey()).toMatch(/^[0-9a-f]{16}$/);
    expect(templateKey()).toBe(templateKey());
  });
});

// Each test's copy is pointed at its own origin by rewriting its .git/config: a push
// that reached the prepared copy's origin would leak into every later test of the file.
describe("usePreparedLandRepo", () => {
  usePreparedLandRepo(() => {
    commit({ "web/p.ts": "p" }, "prepared");
    git("push", "-q", "origin", "dev");
  });

  it("pushes reach the test's own origin, which starts as the prepared one", () => {
    expect(git("remote", "get-url", "origin")).toBe(join(root, "origin.git"));
    expect(git("ls-remote", "origin", "dev").split(/\s/)[0]).toBe(git("rev-parse", "dev"));
    const head = commit({ "web/q.ts": "q" }, "the test's own");
    git("push", "-q", "origin", "dev");
    expect(git("ls-remote", "origin", "dev").split(/\s/)[0]).toBe(head);
  });
});

// The fixture links its cases' roots, and a test file on it may call useCompileCache too.
describe("useCompileCache", () => {
  const fixtureCache = useCompileCache();
  const fileCache = useCompileCache();

  it("a root linked twice keeps one cache, which a node start fills", () => {
    const dir = testTempDir("compile-cache-test-");
    const first = fixtureCache(dir);
    const second = fileCache(dir);
    expect(second).toEqual(first);
    writeFileSync(join(dir, "dep.mjs"), "export const x = 1;\n");
    writeFileSync(join(dir, "main.mjs"), 'import "./dep.mjs";\n');
    const r = runGroup(process.execPath, [join(dir, "main.mjs")], { env: { ...process.env, ...second } });
    expect(r.status).toBe(0);
    expect(readdirSync(second.NODE_COMPILE_CACHE)).not.toEqual([]);
  });
});
