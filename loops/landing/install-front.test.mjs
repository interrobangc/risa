// `loops/landing/install.ts` run by its path, as bin/risa, an older release's ship and launch.ts run it:
// the words, the exits and the callbacks it hands fleet's install. The source is a temp repo tagged
// v9.9.9 (fictional) whose machine check passes; HOME and the link are temp, npm a stub.
import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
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

const git = (/** @type {string[]} */ ...args) => {
  const r = runGroup("git", args, { encoding: "utf8", limit: 30 });
  if (r.status !== 0) throw new Error(String(r.stderr));
};

/** A source repo tagged v9.9.9 with one optional peer and a passing machine check. */
const source = (/** @type {string} */ root, /** @type {object} */ fields = PEER) => {
  const src = join(root, "src");
  mkdirSync(join(src, "loops"), { recursive: true });
  writeFileSync(join(src, "package.json"), JSON.stringify({ name: "fixture", ...fields }));
  writeFileSync(join(src, "loops", "machine.mjs"), "process.exit(0);\n");
  const g = (/** @type {string[]} */ ...a) => git("-C", src, ...a);
  git("init", "-q", "-b", "main", src);
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "T");
  g("config", "core.hooksPath", "/dev/null");
  g("add", "-A");
  g("commit", "-qm", "chore: a release");
  g("tag", "v9.9.9");
  return src;
};

describe("install with a failing peers install (RISA-1678)", () => {
  /**
   * `install.ts install 9.9.9` in a child (a refusal exits), with an npm on PATH that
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
      [join(ROOT, "loops", "landing", "install.ts"), "install", "9.9.9", "--from", `file://${src}`],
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

describe("the front by its path", () => {
  /** A temp HOME, a source with no peers, and an environment with none of this run's RISA_ variables. */
  const fixture = () => {
    const root = realpathSync(testTempDir("install-front-"));
    const home = join(root, "home");
    mkdirSync(home);
    const link = join(home, ".local", "bin", "risa");
    /** @type {Record<string, string | undefined>} */
    const env = { ...process.env, HOME: home, RISA_BIN_LINK: link };
    for (const k of Object.keys(env)) if (k.startsWith("RISA_") && k !== "RISA_BIN_LINK") delete env[k];
    const from = ["--from", `file://${source(root, {})}`];
    const linked = () => lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
    return { root, home, env, from, linked, folder: join(home, ".risa", "releases", "v9.9.9") };
  };
  const front = (
    /** @type {ReturnType<typeof fixture>} */ f,
    /** @type {string[]} */ args,
    /** @type {{ at?: string, env?: Record<string, string> }} */ { at = ROOT, env = {} } = {},
  ) =>
    runGroup(process.execPath, [join(at, "loops", "landing", "install.ts"), ...args], {
      cwd: f.root,
      env: { ...f.env, ...env },
      encoding: "utf8",
      limit: 60,
    });

  it("says its usage and refuses with 2: another verb, no version, an unknown tag", () => {
    const f = fixture();
    const help = front(f, ["install", "--help"]);
    expect([help.status, String(help.stdout)]).toEqual([0, expect.stringContaining("risa install")]);
    for (const args of [["remove"], ["install"], ["install", "8.8.8", ...f.from]]) {
      const r = front(f, args);
      expect([args[0], r.status, String(r.stdout)]).toEqual([args[0], 2, ""]);
      expect(String(r.stderr)).not.toMatch(/\n\s+at /);
    }
    expect(existsSync(f.folder)).toBe(false);
  });

  it("waits with 75 while a check holds a machine repo's lease, and links once it is over", () => {
    const f = fixture();
    const repo = join(f.root, "fixture");
    const lease = join(repo, ".loops", ".lease", "check", "1");
    mkdirSync(lease, { recursive: true });
    const name = (/** @type {number} */ pid) =>
      writeFileSync(join(lease, "name"), `worktree=fixture-1\ncheck=pnpm check\npid=${pid}\nstarted=1\n`);
    const machine = join(f.root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: repo }] }));
    const env = { RISA_MACHINE_CONFIG: machine };
    name(process.pid);
    const busy = front(f, ["install", "9.9.9", ...f.from], { env });
    expect(busy.status).toBe(75);
    expect(String(busy.stdout)).toContain("link=waits: a check runs: fixture-1: pnpm check");
    expect(f.linked()).toBe(false);
    const idle = front(f, ["install", "9.9.9", ...f.from], { env: { ...env, RISA_BUSY_CHECK: "off" } });
    expect([idle.status, f.linked()]).toEqual([0, true]);
  });

  it("installs from a release folder with no packages and no machine config, whatever RISA_CONFIG names", () => {
    const f = fixture();
    const release = join(f.root, "older");
    copyLoops(release, { roots: ["loops/landing/install.ts"], shell: false });
    const bad = join(f.root, "risa.json");
    writeFileSync(bad, JSON.stringify({ name: "sample", keyOfTomorrow: true }));
    for (const RISA_CONFIG of [join(f.root, "none.json"), bad]) {
      const r = front(f, ["install", "9.9.9", ...f.from, "--no-link"], { at: release, env: { RISA_CONFIG } });
      expect([r.status, String(r.stderr)]).toEqual([0, expect.not.stringContaining("Error")]);
    }
    expect(f.linked()).toBe(false);
    const r = front(f, ["install", "9.9.9", ...f.from], { at: release, env: { RISA_BUSY_CHECK: "off" } });
    expect([r.status, f.linked()]).toEqual([0, true]);
  });
});
