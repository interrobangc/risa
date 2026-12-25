// `risa install` (loops/fleet/install.ts) through bin/risa: the source is a temp repo
// holding a copy of this checkout's bin/, loops/ and backlog/, tagged v9.9.9 (an
// annotated tag, so the reuse check compares its peeled commit); HOME is a temp
// folder (its ~/.local/bin/risa the link install relinks, RISA-1456) and the machine
// config none. Nothing reaches the network, this checkout's config, the real ~/.risa or
// the real ~/.local/bin.
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { installPlan, reinstallAutostart, tagCommit } from "./install.ts";
import { jobLabel, plist } from "./autostart.ts";
import { relink } from "./link-check.ts";

const HERE = fileURLToPath(new URL("../..", import.meta.url));
const RISA = join(HERE, "bin", "risa");

let root = "",
  src = "",
  away = "";
const gitIn = (/** @type {string} */ dir, /** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

/** The environment with none of the running test's RISA_* variables. */
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));

/** A fresh temp HOME. */
const newHome = () => mkdtempSync(join(root, "home-"));

/** `bin/risa ...ARGS` with HOME at HOME, from a temp directory outside any checkout. */
const risa = (/** @type {string} */ home, /** @type {string[]} */ ...args) => risaWith(home, "", ...args);

/** `risa` as above, with the machine config at MACHINE ("": none). */
const risaWith = (
  /** @type {string} */ home,
  /** @type {string} */ machine,
  /** @type {string[]} */ ...args
) => {
  const r = spawnSync(RISA, args, {
    cwd: away,
    encoding: "utf8",
    // A landing or check running on this machine never puts a relink off here.
    env: { ...clean(), HOME: home, RISA_MACHINE_CONFIG: machine, RISA_BUSY_CHECK: "off" },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

beforeAll(() => {
  root = realpathSync(tempDir("install-"));
  src = join(root, "src");
  away = join(root, "away");
  mkdirSync(away);
  for (const d of ["bin", "loops", "backlog"])
    cpSync(join(HERE, d), join(src, d), { recursive: true, filter: (p) => !p.includes("node_modules") });
  writeFileSync(
    join(src, "package.json"),
    JSON.stringify({ name: "risa", version: "9.9.9", type: "module" }),
  );
  execFileSync("git", ["init", "-q", "-b", "main", src]);
  const g = (/** @type {string[]} */ ...a) => gitIn(src, ...a);
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "T");
  g("config", "core.hooksPath", "/dev/null");
  g("add", "-A");
  g("commit", "-qm", "chore: a release");
  g("tag", "-a", "v9.9.9", "-m", "v9.9.9");
  g("commit", "-q", "--allow-empty", "-m", "chore: after the release");
});

afterAll(() => removeTemp(root));

describe("risa install", () => {
  it("clones the tag, links it, and the release answers --root; a second run reuses it", () => {
    const home = newHome();
    const folder = join(home, ".risa", "releases", "v9.9.9");
    const r = risa(home, "install", "9.9.9", "--from", `file://${src}`);
    expect(r.err).not.toMatch(/risa install:/);
    expect(r.status).toBe(0);
    expect(r.out).toContain(`install=${folder}\n`);
    // No link yet: install makes it (RISA-1456).
    expect(r.out).toContain("link=relinked ~/.local/bin/risa: none → v9.9.9\n");
    expect(readlinkSync(join(home, ".local", "bin", "risa"))).toBe(join(folder, "bin", "risa"));
    const at = execFileSync(join(folder, "bin", "risa"), ["--root"], {
      cwd: away,
      encoding: "utf8",
      env: { ...clean(), HOME: home, RISA_MACHINE_CONFIG: "" },
    }).trim();
    expect(realpathSync(at)).toBe(realpathSync(folder));
    // The tag's peeled commit, not the annotated tag object, is the folder's HEAD.
    expect(gitIn(folder, "rev-parse", "HEAD")).toBe(gitIn(src, "rev-parse", "v9.9.9^{commit}"));
    expect(gitIn(src, "rev-parse", "v9.9.9")).not.toBe(gitIn(src, "rev-parse", "v9.9.9^{commit}"));

    const again = risa(home, "install", "v9.9.9", "--from", `file://${src}`);
    expect(again.status).toBe(0);
    expect(again.out).toContain(`reused=${folder}\n`);
    expect(again.out).not.toContain("install=");
    expect(again.out).toContain("link=left ~/.local/bin/risa: it runs v9.9.9 already\n");
  });

  it("refuses a folder at another commit with one line", () => {
    const home = newHome();
    const folder = join(home, ".risa", "releases", "v9.9.9");
    execFileSync("git", ["clone", "-q", src, folder]);
    const r = risa(home, "install", "9.9.9", "--from", `file://${src}`);
    expect(r.status).toBe(2);
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toMatch(/is at [0-9a-f]{8}, not v9\.9\.9 .*move it aside/);
    expect(r.out).toBe("");
    expect(existsSync(join(home, ".local", "bin"))).toBe(false);
  });

  it("refuses an unknown tag before cloning", () => {
    const home = newHome();
    const r = risa(home, "install", "9.9.8", "--from", `file://${src}`);
    expect(r.status).toBe(2);
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toMatch(/^risa install: .* has no tag v9\.9\.8$/m);
    // Not even the releases folder: the refusal comes before the clone makes it.
    expect(existsSync(join(home, ".risa", "releases"))).toBe(false);
    expect(existsSync(join(home, ".local", "bin"))).toBe(false);
  });

  it("refuses a clone a same-named branch took off the tag, and leaves no folder (RISA-1162)", () => {
    const forked = join(root, "forked");
    execFileSync("git", ["clone", "-q", src, forked]);
    // The clone's main is the commit after the release; a branch v9.9.9 points there.
    gitIn(forked, "branch", "v9.9.9", "main");
    const branchAt = gitIn(forked, "rev-parse", "refs/heads/v9.9.9");
    const tagAt = gitIn(forked, "rev-parse", "refs/tags/v9.9.9^{commit}");
    expect(branchAt).not.toBe(tagAt);
    const home = newHome();
    const r = risa(home, "install", "9.9.9", "--from", `file://${forked}`);
    expect(r.status).toBe(2);
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toContain(`is at ${branchAt.slice(0, 8)}, not the tag's ${tagAt.slice(0, 8)}`);
    expect(r.out).toBe("");
    expect(existsSync(join(home, ".risa", "releases", "v9.9.9"))).toBe(false);
    expect(existsSync(join(home, ".local", "bin"))).toBe(false);
  });

  it("refuses a missing source with one line", () => {
    const home = newHome();
    const r = risa(home, "install", "9.9.9", "--from", `file://${join(root, "nowhere")}`);
    expect(r.status).toBe(2);
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(existsSync(join(home, ".risa", "releases", "v9.9.9"))).toBe(false);
  });
});

describe("risa install's account links (RISA-1521)", () => {
  /**
   * A machine config in HOME naming a main account (a project memory) and a backup,
   * `personal`, holding the entries setup doesn't know (as v0.6.8's smoke saw them);
   * with MEMORY, a real folder where the backup's project memory link goes.
   */
  const accounts = (/** @type {string} */ home, { memory = false } = {}) => {
    const main = join(home, ".claude");
    const backup = join(home, ".claude-personal");
    mkdirSync(join(main, "projects", "-x", "memory"), { recursive: true });
    writeFileSync(join(main, "projects", "-x", "memory", "MEMORY.md"), "- a fictional memory\n");
    mkdirSync(join(backup, "daemon"), { recursive: true });
    mkdirSync(join(backup, "jobs"));
    writeFileSync(join(backup, "daemon.log"), "");
    writeFileSync(join(backup, "mcp-needs-auth-cache.json"), "{}\n");
    writeFileSync(join(backup, "settings.json.bak-2026-11-28"), "{}\n");
    const own = join(backup, "projects", "-x", "memory");
    mkdirSync(join(own, ".."), { recursive: true });
    if (memory) {
      mkdirSync(own);
      writeFileSync(join(own, "MEMORY.md"), "- the backup's own fictional memory\n");
    } else symlinkSync(join(main, "projects", "-x", "memory"), own);
    const file = join(home, "machine.json");
    writeFileSync(
      file,
      JSON.stringify({
        repos: [],
        accounts: [
          { name: "main", dir: main },
          { name: "personal", dir: backup },
        ],
      }),
    );
    return file;
  };

  it("leaves the exit 0 when the backup has only unknown entries, each a note", () => {
    const home = newHome();
    const r = risaWith(home, accounts(home), "install", "9.9.9", "--no-link", "--from", `file://${src}`);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    for (const n of [
      "daemon",
      "daemon.log",
      "jobs",
      "mcp-needs-auth-cache.json",
      "settings.json.bak-2026-11-28",
    ])
      expect(r.out).toMatch(
        new RegExp(`^note: accounts: personal: unknown {2}.*/${n.replace(/\./g, "\\.")}: `, "m"),
      );
    expect(r.out).toContain(`install=${join(home, ".risa", "releases", "v9.9.9")}\n`);
  });

  it("exits 3, naming the skip, when a real memory folder stands where its link goes", () => {
    const home = newHome();
    const r = risaWith(
      home,
      accounts(home, { memory: true }),
      "install",
      "9.9.9",
      "--no-link",
      "--from",
      `file://${src}`,
    );
    expect(r.status).toBe(3);
    expect(r.err).toMatch(
      /^accounts: personal: skip {2}.*\/projects\/-x\/memory: a real folder, not replaced/m,
    );
    expect(r.err).toMatch(/risa install: v9\.9\.9 is at .* but this machine's account links have problems/);
    expect(r.out).not.toMatch(/install=/);
  });

  it("relinks all the same, exiting 3 with the links named last (RISA-3270)", () => {
    const home = newHome();
    const old = join(home, ".risa", "releases", "v9.9.0");
    mkdirSync(join(old, "bin"), { recursive: true });
    writeFileSync(join(old, "bin", "risa"), "#!/bin/sh\n");
    writeFileSync(join(old, "package.json"), JSON.stringify({ version: "9.9.0" }));
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    const link = join(home, ".local", "bin", "risa");
    symlinkSync(join(old, "bin", "risa"), link);
    const machine = accounts(home, { memory: true });
    const r = risaWith(home, machine, "install", "9.9.9", "--from", `file://${src}`);
    expect(r.status).toBe(3);
    expect(r.err).toContain("this machine's account links have problems");
    expect(r.out).toContain("link=relinked ~/.local/bin/risa: v9.9.0 → v9.9.9\n");
    expect(readlinkSync(link)).toBe(join(home, ".risa", "releases", "v9.9.9", "bin", "risa"));
  });
});

describe("risa install's relink (RISA-1456)", () => {
  /** HOME's ~/.local/bin/risa, linked to TARGET; its path. */
  const linkTo = (/** @type {string} */ home, /** @type {string} */ target) => {
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    const link = join(home, ".local", "bin", "risa");
    symlinkSync(target, link);
    return link;
  };
  /** A release's folder under DIR (its bin/risa and package.json at VERSION); its bin/risa. */
  const release = (/** @type {string} */ dir, /** @type {string} */ version) => {
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin", "risa"), "#!/bin/sh\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version }));
    return join(dir, "bin", "risa");
  };
  const releases = (/** @type {string} */ home) => join(home, ".risa", "releases");

  it("relinks a link to an older installed release, touching nothing else in its folder", () => {
    const home = newHome();
    const link = linkTo(home, release(join(releases(home), "v9.9.0"), "9.9.0"));
    writeFileSync(join(home, ".local", "bin", "other"), "x");
    const r = risa(home, "install", "9.9.9", "--from", `file://${src}`);
    expect(r.status).toBe(0);
    expect(r.out).toContain("link=relinked ~/.local/bin/risa: v9.9.0 → v9.9.9\n");
    expect(readlinkSync(link)).toBe(join(releases(home), "v9.9.9", "bin", "risa"));
    expect(execFileSync("ls", ["-A", join(home, ".local", "bin")], { encoding: "utf8" })).toBe(
      "other\nrisa\n",
    );
  });

  it("leaves a link to a newer release, saying why", () => {
    const home = newHome();
    const newer = release(join(releases(home), "v10.0.0"), "10.0.0");
    const link = linkTo(home, newer);
    const r = risa(home, "install", "9.9.9", "--from", `file://${src}`);
    expect(r.status).toBe(0);
    expect(r.out).toContain("link=left ~/.local/bin/risa: it runs v10.0.0, newer than v9.9.9\n");
    expect(readlinkSync(link)).toBe(newer);
  });

  it("leaves a link outside the releases folder (a dev checkout's), saying why", () => {
    const home = newHome();
    const dev = release(join(root, `dev-${Math.random().toString(36).slice(2)}`), "1.0.0");
    const link = linkTo(home, dev);
    const r = risa(home, "install", "9.9.9", "--from", `file://${src}`);
    expect(r.status).toBe(0);
    expect(r.out).toContain(`link=left ~/.local/bin/risa: it links ${dev}, outside ${releases(home)}\n`);
    expect(readlinkSync(link)).toBe(dev);
  });

  it("with --no-link prints the ln line and leaves the link", () => {
    const home = newHome();
    const old = release(join(releases(home), "v9.9.0"), "9.9.0");
    const link = linkTo(home, old);
    const folder = join(releases(home), "v9.9.9");
    const r = risa(home, "install", "9.9.9", "--no-link", "--from", `file://${src}`);
    expect(r.status).toBe(0);
    expect(r.out).toContain(`link=ln -sf ${folder}/bin/risa ~/.local/bin/risa\n`);
    expect(readlinkSync(link)).toBe(old);
  });

  it("relink leaves a file that isn't a symlink, and names a link outside HOME by its path", () => {
    const dir = mkdtempSync(join(root, "plain-"));
    const file = join(dir, "risa");
    writeFileSync(file, "#!/bin/sh\n");
    const to = join(dir, "releases", "v2.0.0");
    release(to, "2.0.0");
    expect(relink(file, to, { HOME: dir })).toEqual({
      relinked: false,
      line: `left ${file}: it isn't a symlink`,
    });
    const link = join(dir, "bin", "risa");
    expect(relink(link, to, { HOME: dir })).toEqual({
      relinked: true,
      line: `relinked ${link}: none → v2.0.0`,
    });
  });
});

describe("installPlan", () => {
  const home = "/h";
  it("takes the version with or without its v, from --from before origin", () => {
    expect(installPlan({ version: "v1.2.3", from: "file:///a", origin: "git@x:y", home })).toEqual({
      tag: "v1.2.3",
      folder: "/h/.risa/releases/v1.2.3",
      source: "file:///a",
    });
    expect(installPlan({ version: "1.2.3", origin: "git@x:y", home })).toMatchObject({ source: "git@x:y" });
  });
  it("refuses with no --from and no origin, naming --from", () => {
    const p = installPlan({ version: "1.2.3", from: null, origin: null, home });
    expect(p).toEqual({ refusal: expect.stringContaining("--from") });
  });
  it("refuses a missing or malformed version", () => {
    expect(installPlan({ version: "", origin: "o", home })).toHaveProperty("refusal");
    expect(installPlan({ version: "latest", origin: "o", home })).toHaveProperty("refusal");
  });
});

describe("tagCommit", () => {
  it("takes an annotated tag's peeled commit, else the tag's own, else null", () => {
    const out = "aaa\trefs/tags/v1.0.0\nbbb\trefs/tags/v1.0.0^{}\nccc\trefs/tags/v1.0.01\n";
    expect(tagCommit(out, "v1.0.0")).toBe("bbb");
    expect(tagCommit("ddd\trefs/tags/v2.0.0\n", "v2.0.0")).toBe("ddd");
    expect(tagCommit(out, "v3.0.0")).toBeNull();
  });
});

describe("a relink's autostart job (RISA-1785)", () => {
  it("reports a pin-following job of a pinned project current and reinstalls nothing; reinstalls an old --no-pin job on another release, and a pin-following one of an unpinned project", async () => {
    const dir = tempDir("install-autostart-");
    try {
      const agents = join(dir, "agents");
      mkdirSync(agents);
      const release = join(dir, "home", ".risa", "releases", "v0.5.0");
      mkdirSync(join(release, "bin"), { recursive: true });
      writeFileSync(join(release, "bin", "risa"), "");
      const env = {
        HOME: join(dir, "home"),
        VITEST: "true",
        RISA_HOST_AUTOSTART: "launchd",
        RISA_LAUNCH_AGENTS_DIR: agents,
        RISA_LAUNCHCTL: join(dir, "no-launchctl"),
      };
      const main = join(dir, "main");
      mkdirSync(join(main, ".git"), { recursive: true });
      writeFileSync(join(main, "risa.json"), JSON.stringify({ risaVersion: "0.5.0" }));
      const file = join(agents, `${jobLabel()}.plist`);
      /** @type {string[][]} */
      const runs = [];
      const run = (/** @type {string} */ _cmd, /** @type {string[]} */ args) => {
        runs.push(args);
        return { status: 0, stdout: "", stderr: "" };
      };
      // Installed from v0.5.0, relinked to this checkout's release: it follows the pin.
      const job = plist({ main, path: "/usr/bin", tool: join(release, "loops") });
      writeFileSync(file, job);
      expect(await reinstallAutostart(HERE, { env, run })).toBe(`autostart=current ${main}`);
      expect(runs).toEqual([]);
      writeFileSync(
        file,
        job.replace("<string>watchdog</string>", "<string>--no-pin</string>\n    <string>watchdog</string>"),
      );
      expect(await reinstallAutostart(HERE, { env, run })).toBe(`autostart=reinstalled ${main}`);
      const reinstall = [join(HERE, "loops", "dispatch", "autostart.ts"), "install", "--main", main];
      expect(runs).toEqual([reinstall]);
      // A project with no pin: the launcher runs its own, older release, so it is reinstalled.
      writeFileSync(file, job);
      writeFileSync(join(main, "risa.json"), "{}");
      expect(await reinstallAutostart(HERE, { env, run })).toBe(`autostart=reinstalled ${main}`);
      expect(runs).toEqual([reinstall, reinstall]);
    } finally {
      removeTemp(dir);
    }
  });
});
