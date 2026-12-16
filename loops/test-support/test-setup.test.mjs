import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { dropRealClis } from "./test-env.mjs";
import { runGroup, testTempDir } from "./test-temp.mjs";

/** A folder under ROOT holding an executable script for each of NAMES. */
function binDir(root, name, names) {
  const dir = join(root, name);
  mkdirSync(dir);
  for (const n of names) {
    writeFileSync(join(dir, n), "#!/bin/sh\nexit 0\n");
    chmodSync(join(dir, n), 0o755);
  }
  return dir;
}

describe("dropRealClis", () => {
  it("drops the one PATH dir holding a claude and keeps the others", () => {
    const root = testTempDir("real-clis-");
    const real = binDir(root, "real", ["claude"]);
    const a = binDir(root, "a", ["tool"]);
    const b = binDir(root, "b", []);
    const fake = { PATH: [a, real, b].join(delimiter), RISA_CLAUDE_BIN: "/elsewhere/claude" };
    expect(dropRealClis(fake)).toEqual([real]);
    expect(fake.PATH).toBe([a, b].join(delimiter));
    expect(fake.RISA_CLAUDE_BIN).toBeUndefined();
  });

  it("keeps a dropped dir's other tools on PATH through the shadow folder", () => {
    const root = testTempDir("real-clis-");
    const real = binDir(root, "real", ["codex", "node"]);
    const shadow = join(root, "shadow");
    mkdirSync(shadow);
    const fake = { PATH: real };
    dropRealClis(fake, shadow);
    expect(fake.PATH).not.toContain(real);
    const [stand] = fake.PATH.split(delimiter);
    expect(readdirSync(stand)).toEqual(["node"]);
  });
});

describe("the tests' PATH", () => {
  it("finds no claude or codex, but finds a test's own stub dir put on it", () => {
    expect(process.env.RISA_CLAUDE_BIN).toBeUndefined();
    for (const dir of (process.env.PATH ?? "").split(delimiter))
      for (const name of ["claude", "codex"])
        expect(existsSync(join(dir, name)), join(dir, name)).toBe(false);
    const stub = binDir(testTempDir("stub-claude-"), "bin", ["claude"]);
    const r = runGroup("claude", [], {
      env: { ...process.env, PATH: `${stub}${delimiter}${process.env.PATH}` },
    });
    expect(r.error).toBeUndefined();
    expect(r.status).toBe(0);
  });
});
