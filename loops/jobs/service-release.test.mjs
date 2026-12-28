// The release of a worktree's copies on `risa rm` (service-release.ts) against a temp
// main checkout with a fixture config, a temp services file (RISA_SERVICES_CONFIG), a
// fake host kept in memory with its unit files in a temp folder, and for the script a
// stub launchctl: nothing here touches the real ~/.risa, LaunchAgents or launchd.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { FOUND_FIXTURE } from "../test-support/test-env.mjs";
import { copies, portFor } from "./service-ports.ts";
import { releaseServices } from "./service-release.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./service-release.ts", import.meta.url).pathname;

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let tree;
/** @type {string} */ let servicesFile;
/** @type {NodeJS.ProcessEnv} */ let env;
/** @type {string} */ let label;

/** A host kept in memory: units are files under root/units; a loaded label is a set entry. */
function fakeHost(/** @type {string[]} */ up = []) {
  const loaded = new Set(up);
  return {
    kind: /** @type {const} */ ("launchd"),
    loaded,
    fileOf: (/** @type {string} */ l, atLogin = false) =>
      join(root, atLogin ? "login" : "units", `${l}.plist`),
    unload: (/** @type {string} */ l) => void loaded.delete(l),
    forget: () => ({ ok: true, out: "" }),
  };
}

/** Record a copy of web in TREE and write its unit file; its unit's file. */
async function recordCopy() {
  expect(await portFor(main, { name: "web", range: [5300, 5309] }, tree, { listening: () => false })).toBe(
    5300,
  );
  const unit = join(root, "units", `${label}.sample-7.plist`);
  mkdirSync(join(root, "units"), { recursive: true });
  writeFileSync(unit, "<plist/>");
  return unit;
}

beforeEach(() => {
  root = realpathSync(testTempDir("service-release-test-"));
  main = join(root, "main");
  tree = join(root, "trees", "sample-7");
  mkdirSync(main);
  mkdirSync(tree, { recursive: true });
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  config.services = { web: { command: "pnpm dev" } };
  writeFileSync(join(main, "risa.json"), JSON.stringify(config, null, 2));
  label = `com.${config.name}.service-web`;
  servicesFile = join(root, "services.json");
  writeFileSync(
    servicesFile,
    JSON.stringify({
      repos: [{ path: main, services: { web: { port: 5175, worktreePorts: [5300, 5309] } } }],
    }),
  );
  const { RISA_CONFIG: _, RISA_CONFIG_FOUND: __, ...rest } = process.env;
  env = { ...rest, ...FOUND_FIXTURE, HOME: join(root, "home"), RISA_SERVICES_CONFIG: servicesFile };
});

describe("releaseServices", () => {
  it("frees a recorded copy's port, unloads and removes its unit, and prints a line", async () => {
    const unit = await recordCopy();
    const host = fakeHost([`${label}.sample-7`]);
    expect(releaseServices(tree, { main, env, host })).toEqual([
      "released web@sample-7: unit removed, port 5300 freed",
    ]);
    expect(copies(main)).toEqual([]);
    expect(existsSync(unit)).toBe(false);
    expect(host.loaded.size).toBe(0);
  });

  it("does the same with the worktree's directory already deleted", async () => {
    const unit = await recordCopy();
    rmSync(tree, { recursive: true });
    expect(releaseServices(tree, { main, env, host: fakeHost() })).toEqual([
      "released web@sample-7: unit removed, port 5300 freed",
    ]);
    expect(copies(main)).toEqual([]);
    expect(existsSync(unit)).toBe(false);
  });

  it("prints nothing for a worktree with no copies, and leaves others' records", async () => {
    await recordCopy();
    const other = join(root, "trees", "sample-8");
    mkdirSync(other);
    expect(releaseServices(other, { main, env, host: fakeHost() })).toEqual([]);
    expect(copies(main).map((c) => c.worktree)).toEqual([tree]);
  });

  it("removes the unit by its label when the services file is broken, naming the problem", async () => {
    const unit = await recordCopy();
    writeFileSync(servicesFile, "{ not json");
    const lines = releaseServices(tree, { main, env, host: fakeHost() });
    expect(lines[0]).toMatch(/^service release: .*services\.json: not JSON/);
    expect(lines[1]).toBe("released web@sample-7: unit removed, port 5300 freed");
    expect(existsSync(unit)).toBe(false);
    expect(copies(main)).toEqual([]);
  });

  it("reads the main checkout's config over the worktree's found one (RISA-2020)", async () => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    config.name = "stale";
    delete config.services;
    const found = join(tree, "risa.json");
    writeFileSync(found, JSON.stringify(config, null, 2));
    mkdirSync(join(main, ".git")); // a checkout: its own config is found there
    const unit = await recordCopy();
    const host = fakeHost([`${label}.sample-7`]);
    const lines = releaseServices(tree, {
      main,
      env: { ...env, RISA_CONFIG: found, RISA_CONFIG_FOUND: found },
      host,
    });
    expect(lines).toEqual(["released web@sample-7: unit removed, port 5300 freed"]);
    expect(lines.some((l) => l.startsWith("service release:"))).toBe(false);
    expect(copies(main)).toEqual([]);
    expect(existsSync(unit)).toBe(false);
    expect(host.loaded.size).toBe(0);
  });

  it("reads a pinned RISA_CONFIG over the main checkout's own", async () => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    config.name = "pinned";
    config.services = { web: { command: "pnpm dev" } };
    const pinned = join(root, "pinned.json");
    writeFileSync(pinned, JSON.stringify(config, null, 2));
    await recordCopy();
    const pinnedLabel = `com.pinned.service-web.sample-7`;
    const host = fakeHost([`${label}.sample-7`, pinnedLabel]);
    const lines = releaseServices(tree, {
      main,
      env: { ...env, RISA_CONFIG: pinned, RISA_CONFIG_FOUND: join(tree, "risa.json") },
      host,
    });
    expect(lines).toEqual(["released web@sample-7: unit removed, port 5300 freed"]);
    expect([...host.loaded]).toEqual([`${label}.sample-7`]);
  });
});

describe("the script", () => {
  /**
   * The script's env: a stub launchctl whose unload works at once (no job is loaded at the next
   * look, or each run waits the whole settle time), and the units' folders under root.
   */
  const scriptEnv = () => {
    const sbin = join(root, "sbin");
    mkdirSync(sbin, { recursive: true });
    writeFileSync(join(sbin, "launchctl"), '#!/bin/sh\n[ "$1" != print ]\n');
    chmodSync(join(sbin, "launchctl"), 0o755);
    return {
      ...env,
      RISA_HOST_AUTOSTART: "launchd",
      RISA_LAUNCHCTL: join(sbin, "launchctl"),
      RISA_LAUNCH_AGENTS_DIR: join(root, "login"),
      RISA_SERVICES_DIR: join(root, "units"),
    };
  };

  it("prints a line per copy released", async () => {
    const unit = await recordCopy();
    const r = runGroup(process.execPath, [CLI, main, tree], {
      env: scriptEnv(),
      encoding: "utf8",
      limit: 30,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("released web@sample-7: unit removed, port 5300 freed\n");
    expect(existsSync(unit)).toBe(false);
  });

  it("prints a line and exits 0 with a broken services file", async () => {
    await recordCopy();
    writeFileSync(servicesFile, "[");
    const r = runGroup(process.execPath, [CLI, main, tree], {
      env: scriptEnv(),
      encoding: "utf8",
      limit: 30,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^service release: .*not JSON/m);
  });

  it("prints a line and exits 0 when it can't work at all", () => {
    const r = runGroup(process.execPath, [CLI], { env: scriptEnv(), encoding: "utf8", limit: 30 });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^service release: usage/);
  });
});
