// `installDeps` and `install()`'s optional-peer step (loops/landing/install.mjs), and Risa's own
// package.json: the runner is injected, so no installer runs and nothing reaches the
// network. The release source is a temp repo tagged v9.9.9 whose package.json lists one
// fictional optional peer and whose loops/machine.mjs passes; HOME is a temp folder.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { install, installDeps, peersCommand } from "./install.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const COMMAND =
  "npm install --prefix loops --no-save --no-package-lock --ignore-scripts --no-audit --no-fund db-client@1.0.0";
/** A package.json naming db-client as an optional peer. */
const PEER = {
  peerDependencies: { "db-client": "1.0.0" },
  peerDependenciesMeta: { "db-client": { optional: true } },
};
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** A runner that records each call and, like npm, leaves loops/node_modules/<peer> behind. */
const recorder = () => {
  /** @type {{ line: string, cwd: string }[]} */
  const calls = [];
  /** @type {import("./install.mjs").DepsRunner} */
  const run = (cmd, args, { cwd }) => {
    calls.push({ line: [cmd, ...args].join(" "), cwd });
    for (const spec of args.filter((a) => /@\d/.test(a)))
      mkdirSync(join(cwd, "loops", "node_modules", spec.replace(/@[^@]*$/, "")), { recursive: true });
    return { status: 0 };
  };
  return { calls, run };
};

/** A release folder whose package.json is { name, ...FIELDS }. */
const release = (/** @type {object} */ fields = {}) => {
  const dir = realpathSync(testTempDir("install-deps-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "fixture", ...fields }));
  return dir;
};

/** A source repo tagged v9.9.9 with one optional peer and a passing machine check. */
const source = (/** @type {string} */ root) => {
  const src = join(root, "src");
  mkdirSync(join(src, "loops"), { recursive: true });
  writeFileSync(join(src, "package.json"), JSON.stringify({ name: "fixture", ...PEER }));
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

describe("Risa's own package.json", () => {
  it("has no dependencies, and postgres as an optional peer at the exact version it holds as a dev dependency", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.peerDependencies.postgres).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pkg.peerDependenciesMeta.postgres).toEqual({ optional: true });
    expect(pkg.devDependencies.postgres).toBe(pkg.peerDependencies.postgres);
  });
});

describe("installDeps", () => {
  it("runs nothing for a release with no optional peer", () => {
    const { calls, run } = recorder();
    expect(installDeps(release(), { run })).toBe("none");
    expect(installDeps(release({ peerDependencies: {} }), { run })).toBe("none");
    // A required peer, or a runtime dependency, isn't one it installs.
    expect(installDeps(release({ peerDependencies: { "db-client": "1.0.0" } }), { run })).toBe("none");
    expect(installDeps(release({ dependencies: { "db-client": "1.0.0" } }), { run })).toBe("none");
    expect(calls).toEqual([]);
  });

  it("runs the exact command in the release folder once; a second install runs nothing", () => {
    const dir = release(PEER);
    const { calls, run } = recorder();
    expect(peersCommand([{ name: "db-client", version: "1.0.0" }]).join(" ")).toBe(COMMAND);
    expect(installDeps(dir, { run })).toBe("installed");
    expect(installDeps(dir, { run })).toBe("present");
    expect(calls).toEqual([{ line: COMMAND, cwd: dir }]);
  });

  it("installs only the peers the folder lacks, and counts one installed in node_modules as there", () => {
    const dir = release({
      peerDependencies: { "db-client": "1.0.0", "queue-client": "2.0.0" },
      peerDependenciesMeta: { "db-client": { optional: true }, "queue-client": { optional: true } },
    });
    mkdirSync(join(dir, "node_modules", "db-client"), { recursive: true });
    const { calls, run } = recorder();
    expect(installDeps(dir, { run })).toBe("installed");
    expect(calls.map((c) => c.line)).toEqual([COMMAND.replace("db-client@1.0.0", "queue-client@2.0.0")]);
    expect(installDeps(dir, { run })).toBe("present");
  });

  it("warns naming the command and the folder when npm is missing or fails, and doesn't throw", () => {
    const dir = release(PEER);
    const missing = Object.assign(new Error("spawnSync npm ENOENT"), { code: "ENOENT" });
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
  it("installs a fresh clone's optional peers once, and a reinstall runs nothing", async () => {
    const root = realpathSync(testTempDir("install-deps-"));
    const src = source(root);
    const home = join(root, "home");
    const { calls, run } = recorder();
    await install(["9.9.9", "--from", `file://${src}`], root, { home, run });
    await install(["9.9.9", "--from", `file://${src}`], root, { home, run });
    expect(calls).toEqual([{ line: COMMAND, cwd: join(home, ".risa", "releases", "v9.9.9") }]);
  });

  it("installs the optional peers of a release already there without them (the reused path)", async () => {
    const root = realpathSync(testTempDir("install-deps-"));
    const src = source(root);
    const home = join(root, "home");
    const folder = join(home, ".risa", "releases", "v9.9.9");
    // An older release's install: the clone, no installer.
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
    await install(["9.9.9", "--from", `file://${src}`], root, { home, run });
    expect(calls).toEqual([{ line: COMMAND, cwd: folder }]);
  });

  it("re-runs the peers install on an installed release whose peer is gone (the repair)", async () => {
    const root = realpathSync(testTempDir("install-deps-"));
    const src = source(root);
    const home = join(root, "home");
    const folder = join(home, ".risa", "releases", "v9.9.9");
    const { calls, run } = recorder();
    await install(["9.9.9", "--from", `file://${src}`], root, { home, run });
    rmSync(join(folder, "loops", "node_modules"), { recursive: true });
    await install(["9.9.9", "--from", `file://${src}`], root, { home, run });
    expect(calls).toEqual([
      { line: COMMAND, cwd: folder },
      { line: COMMAND, cwd: folder },
    ]);
    expect(existsSync(join(folder, "loops", "node_modules", "db-client"))).toBe(true);
  });
});

describe("install with a failing peers install (RISA-1678)", () => {
  /**
   * `install.mjs install 9.9.9` in a child (a refusal exits), with an npm on PATH that
   * exits 1 and HOME a temp folder; HUB, when given, is the machine config's hub.url.
   * @param {string | null} hub
   */
  const failing = (hub) => {
    const root = realpathSync(testTempDir("install-deps-fail-"));
    const src = source(root);
    const home = join(root, "home");
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "npm"), "#!/bin/sh\necho 'npm: no registry' >&2\nexit 1\n");
    chmodSync(join(bin, "npm"), 0o755);
    if (hub) {
      mkdirSync(join(home, ".risa"), { recursive: true });
      writeFileSync(join(home, ".risa", "machine.json"), JSON.stringify({ repos: [], hub: { url: hub } }));
    }
    const link = join(home, ".local", "bin", "risa");
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    // The link is named: the test run may set RISA_BIN_LINK empty (no link).
    const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, RISA_BIN_LINK: link };
    // A landing or check running on this machine never puts the relink off.
    Object.assign(env, { RISA_BUSY_CHECK: "off" });
    delete env.RISA_RELEASES_DIR;
    delete env.RISA_HUB_URL;
    delete env.RISA_MACHINE_CONFIG;
    const r = runGroup(
      process.execPath,
      [join(ROOT, "loops", "landing", "install.mjs"), "install", "9.9.9", "--from", `file://${src}`],
      { cwd: root, env, encoding: "utf8", limit: 60 },
    );
    const linked = (() => {
      try {
        return lstatSync(link).isSymbolicLink();
      } catch {
        return false;
      }
    })();
    return { r, linked, folder: join(home, ".risa", "releases", "v9.9.9") };
  };

  it("refuses to link on a machine whose hub is postgres, naming the command, the folder and the rerun", () => {
    const { r, linked, folder } = failing("postgres://fleet:secret@127.0.0.1:1/fleet");
    expect(r.status).toBe(2);
    expect(linked).toBe(false);
    expect(r.stdout).not.toContain("link=");
    const line = r.stderr.trim().split("\n").at(-1);
    expect(line).toContain("nothing linked");
    expect(line).toContain(`\`${COMMAND}\` in ${folder}`);
    expect(line).toContain("`risa install 9.9.9`");
  });

  it("warns and links as before on a machine with no postgres hub", () => {
    for (const hub of [null, "pglite:/tmp/fleet"]) {
      const { r, linked, folder } = failing(hub);
      expect(r.status).toBe(0);
      expect(r.stderr).toContain(`risa install: warning: the release's optional peers aren't installed`);
      expect(r.stdout).toContain(`install=${folder}`);
      expect(linked).toBe(true);
    }
  });
});

describe("hub-db's HubDown", () => {
  it("names `risa install <version>`, then the same command and folder, when a copy with no node_modules connects to a postgres URL", () => {
    const dir = realpathSync(testTempDir("install-deps-bare-"));
    mkdirSync(join(dir, "loops"));
    copyLoops(dir, { roots: ["loops/store/hub-db.mjs"] });
    copyFileSync(join(ROOT, "package.json"), join(dir, "package.json"));
    const script = `import("./loops/store/hub-db.mjs").then((m) => m.connect("postgres://fleet:secret@127.0.0.1:1/fleet")).then(
      () => console.log("connected"), (e) => console.log(e.name + ": " + e.message))`;
    const r = runGroup(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir,
      encoding: "utf8",
      limit: 30,
    });
    const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).peerDependencies.postgres;
    const command = peersCommand([{ name: "postgres", version }]).join(" ");
    const release = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
    expect(r.status).toBe(0);
    // `risa install <version>` first: a command an agent may run, which re-runs the peers install.
    expect(r.stdout.trim()).toBe(
      `HubDown: the postgres package isn't installed: run \`risa install ${release}\`, or \`${command}\` in ${dir}/`,
    );
  });
});
