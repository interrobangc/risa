// `installDeps` and `install()`'s dependency step (loops/install.mjs): the runner is
// injected, so no pnpm runs and nothing reaches the network. The release source is a
// temp repo tagged v9.9.9 whose package.json lists one fictional dependency and whose
// loops/machine.mjs passes; HOME is a temp folder.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { DEPS_COMMAND, install, installDeps } from "./install.mjs";
import { testTempDir } from "./test-temp.mjs";

const COMMAND = "pnpm install --prod --frozen-lockfile";

/** A runner that records each call and, like pnpm, leaves a node_modules behind. */
const recorder = () => {
  /** @type {{ line: string, cwd: string }[]} */
  const calls = [];
  /** @type {import("./install.mjs").DepsRunner} */
  const run = (cmd, args, { cwd }) => {
    calls.push({ line: [cmd, ...args].join(" "), cwd });
    mkdirSync(join(cwd, "node_modules"), { recursive: true });
    return { status: 0 };
  };
  return { calls, run };
};

/** A release folder whose package.json has DEPS. */
const release = (/** @type {object | undefined} */ deps) => {
  const dir = realpathSync(testTempDir("install-deps-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", dependencies: deps }));
  return dir;
};

/** A source repo tagged v9.9.9 with one dependency and a passing machine check. */
const source = (/** @type {string} */ root) => {
  const src = join(root, "src");
  mkdirSync(join(src, "loops"), { recursive: true });
  writeFileSync(
    join(src, "package.json"),
    JSON.stringify({ name: "fixture", dependencies: { "db-client": "1.0.0" } }),
  );
  writeFileSync(join(src, "loops", "machine.mjs"), "process.exit(0);\n");
  const g = (/** @type {string[]} */ ...a) => execFileSync("git", ["-C", src, ...a], { stdio: "pipe" });
  execFileSync("git", ["init", "-q", "-b", "main", src]);
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "T");
  g("config", "core.hooksPath", "/dev/null");
  g("add", "-A");
  g("commit", "-qm", "chore: a release");
  g("tag", "v9.9.9");
  return src;
};

describe("installDeps", () => {
  it("runs nothing for a release with no dependencies", () => {
    const { calls, run } = recorder();
    expect(installDeps(release(undefined), { run })).toBe("none");
    expect(installDeps(release({}), { run })).toBe("none");
    expect(calls).toEqual([]);
  });

  it("runs the exact command in the release folder once; a second install runs nothing", () => {
    const dir = release({ "db-client": "1.0.0" });
    const { calls, run } = recorder();
    expect(DEPS_COMMAND.join(" ")).toBe(COMMAND);
    expect(installDeps(dir, { run })).toBe("installed");
    expect(installDeps(dir, { run })).toBe("present");
    expect(calls).toEqual([{ line: COMMAND, cwd: dir }]);
  });

  it("warns naming the command and the folder when pnpm is missing or fails, and doesn't throw", () => {
    const dir = release({ "db-client": "1.0.0" });
    const missing = Object.assign(new Error("spawnSync pnpm ENOENT"), { code: "ENOENT" });
    /** @type {import("./install.mjs").DepsRunner[]} */
    const runners = [
      () => ({ status: null, error: missing }),
      () => ({ status: 1 }),
      () => {
        throw new Error("no spawn");
      },
    ];
    for (const run of runners) {
      /** @type {string[]} */
      const lines = [];
      expect(installDeps(dir, { run, log: (l) => lines.push(l) })).toBe("failed");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(`\`${COMMAND}\``);
      expect(lines[0]).toContain(dir);
    }
  });
});

describe("install()", () => {
  it("installs a fresh clone's dependencies once, and a reinstall runs nothing", () => {
    const root = realpathSync(testTempDir("install-deps-"));
    const src = source(root);
    const home = join(root, "home");
    const { calls, run } = recorder();
    install(["9.9.9", "--from", `file://${src}`], root, { home, run });
    install(["9.9.9", "--from", `file://${src}`], root, { home, run });
    expect(calls).toEqual([{ line: COMMAND, cwd: join(home, ".risa", "releases", "v9.9.9") }]);
  });

  it("installs the dependencies of a release already there without node_modules (the reused path)", () => {
    const root = realpathSync(testTempDir("install-deps-"));
    const src = source(root);
    const home = join(root, "home");
    const folder = join(home, ".risa", "releases", "v9.9.9");
    // An older release's install: the clone, no pnpm.
    execFileSync("git", [
      "clone",
      "-q",
      "--branch",
      "v9.9.9",
      "-c",
      "advice.detachedHead=false",
      src,
      folder,
    ]);
    expect(existsSync(join(folder, "node_modules"))).toBe(false);
    const { calls, run } = recorder();
    install(["9.9.9", "--from", `file://${src}`], root, { home, run });
    expect(calls).toEqual([{ line: COMMAND, cwd: folder }]);
  });
});
