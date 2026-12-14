// The pin picks the release (RISA-1017): pinTarget's decision on fake release folders
// under a temp HOME and temp projects, then bin/risa following it from two fake
// releases (copies of this checkout's bin/, loops/ and backlog/). No network, no real
// ~/.risa, never this checkout's config: RISA_* cleared, the machine config empty.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { loadConfig } from "../config/config.ts";
import { pinTarget } from "./pin.mjs";
import { SAMPLE_CONFIG, makeRepo, sampleData } from "../sample-project/repo.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

const HERE = fileURLToPath(new URL("../..", import.meta.url));
const MISSING = "risa: this project pins v0.1.0 (risaVersion) but it isn't installed: risa install 0.1.0";

let root = "";
beforeAll(() => {
  root = realpathSync(tempDir("pin-target-"));
});
afterAll(() => removeTemp(root));

let n = 0;
/** A fresh temp folder under root. */
const fresh = (/** @type {string} */ name) => {
  const d = join(root, `${name}-${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
};

/** A fake release folder HOME/.risa/releases/TAG (with a bin/risa when INSTALLED). */
const release = (/** @type {string} */ home, /** @type {string} */ tag) => {
  const d = join(home, ".risa", "releases", tag);
  mkdirSync(join(d, "bin"), { recursive: true });
  writeFileSync(join(d, "bin", "risa"), "#!/bin/sh\n");
  return d;
};

/**
 * A checkout (a `.git` folder) whose risa.json pins PIN (undefined: none), with EXTRA's
 * keys added (keys only a newer release knows).
 */
const project = (
  /** @type {string | undefined} */ pin,
  /** @type {Record<string, unknown>} */ extra = {},
) => {
  const d = fresh("project");
  mkdirSync(join(d, ".git"));
  const raw = { ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), ...extra };
  if (pin === undefined) delete raw.risaVersion;
  else raw.risaVersion = pin;
  writeFileSync(join(d, "risa.json"), `${JSON.stringify(raw)}\n`);
  return d;
};

describe("pinTarget", () => {
  it("is none with no pin, from a checkout, and from a release already at the pin", () => {
    const home = fresh("home");
    const tool = release(home, "v0.2.0");
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: project(undefined), home })).toEqual({ kind: "none" });
    expect(pinTarget({ toolRoot: fresh("checkout"), env: {}, cwd: project("0.1.0"), home })).toEqual({
      kind: "none",
    });
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: project("0.2.0"), home })).toEqual({ kind: "none" });
    // A release folder not named by its tag runs as its package.json's bare version.
    const named = join(home, ".risa", "releases", "current");
    mkdirSync(named);
    writeFileSync(join(named, "package.json"), '{ "version": "0.2.0" }\n');
    expect(pinTarget({ toolRoot: named, env: {}, cwd: project("0.2.0"), home })).toEqual({ kind: "none" });
    // The loader refuses a v-prefixed risaVersion, so it pins nothing (the command reports it).
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: project("v0.1.0"), home })).toEqual({ kind: "none" });
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: fresh("outside"), home })).toEqual({ kind: "none" });
  });

  it("runs an installed pinned release: the bare pin names the v-prefixed folder", () => {
    const home = fresh("home");
    const tool = release(home, "v0.2.0");
    const older = release(home, "v0.1.0");
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: project("0.1.0"), home })).toEqual({
      kind: "run",
      root: older,
    });
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: project("0.1.0"), home, command: "asks" })).toEqual({
      kind: "run",
      root: older,
    });
  });

  it("follows no pin, installed or missing, under RISA_NO_PIN=1 (RISA-1362)", () => {
    const home = fresh("home");
    const tool = release(home, "v0.2.0");
    const env = { RISA_NO_PIN: "1" };
    expect(pinTarget({ toolRoot: tool, env, cwd: project("0.0.9"), home, command: "status" })).toEqual({
      kind: "none",
    });
    release(home, "v0.1.0");
    expect(pinTarget({ toolRoot: tool, env, cwd: project("0.1.0"), home, command: "ask" })).toEqual({
      kind: "none",
    });
  });

  it("refuses an uninstalled pin with the install line, but not for ask or asks", () => {
    const home = fresh("home");
    const tool = release(home, "v0.2.0");
    for (const command of ["status", undefined])
      expect(pinTarget({ toolRoot: tool, env: {}, cwd: project("0.1.0"), home, command })).toEqual({
        kind: "missing",
        line: MISSING,
        version: "0.1.0",
        root: join(home, ".risa", "releases", "v0.1.0"),
      });
    for (const command of ["ask", "asks"])
      expect(pinTarget({ toolRoot: tool, env: {}, cwd: project("0.1.0"), home, command })).toEqual({
        kind: "none",
      });
  });

  it("runs `types` from the release asked, the pinned one installed or not (RISA-1929)", () => {
    const home = fresh("home");
    const tool = release(home, "v0.2.0");
    const d = project("0.1.0");
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: d, home, command: "types" })).toEqual({ kind: "none" });
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: d, home, command: "status" })).toMatchObject({
      kind: "missing",
    });
    const older = release(home, "v0.1.0");
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: d, home, command: "types" })).toEqual({ kind: "none" });
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: d, home, command: "machine" })).toEqual({
      kind: "none",
    });
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: d, home, command: "status" })).toEqual({
      kind: "run",
      root: older,
    });
  });

  it("takes RISA_CONFIG over the cwd, but not one that is an inherited found mark", () => {
    const home = fresh("home");
    const tool = release(home, "v0.2.0");
    const other = join(project("0.1.0"), "risa.json");
    const here = project(undefined);
    expect(pinTarget({ toolRoot: tool, env: { RISA_CONFIG: other }, cwd: here, home })).toMatchObject({
      kind: "missing",
      line: MISSING,
    });
    const found = { RISA_CONFIG: other, RISA_CONFIG_FOUND: other };
    expect(pinTarget({ toolRoot: tool, env: found, cwd: here, home })).toEqual({ kind: "none" });
    expect(pinTarget({ toolRoot: tool, env: found, cwd: project("0.1.0"), home })).toMatchObject({
      kind: "missing",
      line: MISSING,
    });
  });

  it("reads a linked worktree's main checkout's config when it has none of its own (RISA-1161)", () => {
    const home = fresh("home");
    const tool = release(home, "v0.2.0");
    const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) =>
      execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
    /** A repo whose untracked risa.json pins PIN, and a linked worktree of it (none of its own). */
    const linked = (/** @type {string} */ pin) => {
      const main = project(pin);
      rmSync(join(main, ".git"), { recursive: true });
      git(main, "init", "-q", "-b", "main");
      writeFileSync(join(main, "README.md"), "# Fictional\n");
      git(main, "add", "README.md");
      git(main, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "init");
      const tree = join(fresh("tree"), "wt");
      git(main, "worktree", "add", "-q", "-b", "side", tree);
      return { main, tree };
    };
    const missing = linked("0.1.0");
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: missing.tree, home })).toMatchObject({
      kind: "missing",
      line: MISSING,
    });
    const older = release(home, "v0.1.0");
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: linked("0.1.0").tree, home })).toEqual({
      kind: "run",
      root: older,
    });
    // A worktree with its own config reads its own, not the main checkout's.
    const own = linked("0.1.0");
    const raw = JSON.parse(readFileSync(join(own.main, "risa.json"), "utf8"));
    raw.risaVersion = "0.2.0";
    writeFileSync(join(own.tree, "risa.json"), `${JSON.stringify(raw)}\n`);
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: own.tree, home })).toEqual({ kind: "none" });
  });

  it("follows a pin in a config with a key only a newer release knows (RISA-1225)", () => {
    const home = fresh("home");
    const tool = release(home, "v0.2.0");
    const newer = { newerOnlyKey: { planning: "store" } };
    const d = project("0.1.0", newer);
    // The full loader refuses it; the pin is read without it.
    expect(() => loadConfig({ path: join(d, "risa.json") })).toThrow(/newerOnlyKey/);
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: d, home })).toMatchObject({
      kind: "missing",
      line: MISSING,
    });
    const older = release(home, "v0.1.0");
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: d, home })).toEqual({ kind: "run", root: older });
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: project("0.2.0", newer), home })).toEqual({
      kind: "none",
    });
    expect(pinTarget({ toolRoot: tool, env: {}, cwd: project(undefined, newer), home })).toEqual({
      kind: "none",
    });
  });

  it("is none for a config that doesn't load", () => {
    const home = fresh("home");
    const d = fresh("broken");
    mkdirSync(join(d, ".git"));
    writeFileSync(join(d, "risa.json"), "{ not json");
    expect(pinTarget({ toolRoot: release(home, "v0.2.0"), env: {}, cwd: d, home })).toEqual({ kind: "none" });
  });
});

describe("bin/risa follows the pin", () => {
  let home = "",
    older = "",
    newer = "",
    proj = "",
    away = "";
  const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));
  const risa = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => {
    const r = spawnSync(join(newer, "bin", "risa"), args, {
      cwd,
      encoding: "utf8",
      env: { ...clean(), HOME: home, RISA_MACHINE_CONFIG: "" },
    });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };

  beforeAll(() => {
    home = fresh("home");
    away = fresh("away");
    for (const tag of ["v0.1.0", "v0.2.0"])
      for (const d of ["bin", "loops", "backlog"])
        cpSync(join(HERE, d), join(home, ".risa", "releases", tag, d), {
          recursive: true,
          filter: (p) => !p.includes("node_modules"),
        });
    older = join(home, ".risa", "releases", "v0.1.0");
    newer = join(home, ".risa", "releases", "v0.2.0");
    const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    config.risaVersion = "0.1.0";
    proj = join(root, "pinned-project");
    makeRepo(proj, { files: { ...sampleData(), "risa.json": `${JSON.stringify(config, null, 2)}\n` } });
  });

  it("runs the pinned release, refuses when it's gone, and passes install and the asks queue", () => {
    expect(risa(proj, "--root")).toMatchObject({ status: 0, out: `${older}\n` });
    expect(risa(away, "--root")).toMatchObject({ status: 0, out: `${newer}\n` });

    rmSync(older, { recursive: true, force: true });
    // Its install fails here (the release has no origin): the refusal ends with the line.
    const gone = risa(proj, "--root");
    expect(gone).toMatchObject({ status: 2, out: "" });
    expect(gone.err.trim().split("\n").at(-1)).toBe(MISSING);
    expect(risa(away, "--root")).toMatchObject({ status: 0, out: `${newer}\n` });

    const asks = risa(proj, "asks", "--json");
    expect(asks.err).not.toContain("isn't installed");
    expect(asks.status).toBe(0);

    const install = risa(proj, "install", "9.9.9", "--from", `file://${join(root, "nowhere")}`);
    expect(install.err).not.toContain("isn't installed");
    expect(install.err).toMatch(/^risa install: /);
  });
});
