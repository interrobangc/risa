// `risa install` (loops/install.mjs) through bin/risa: the source is a temp repo
// holding a copy of this checkout's bin/, loops/ and backlog/, tagged v9.9.9 (an
// annotated tag, so the reuse check compares its peeled commit); HOME is a temp
// folder and the machine config none. Nothing reaches the network, this checkout's
// config or the real ~/.risa.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { installPlan, tagCommit } from "./install.mjs";

const HERE = fileURLToPath(new URL("..", import.meta.url));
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
const risa = (/** @type {string} */ home, /** @type {string[]} */ ...args) => {
  const r = spawnSync(RISA, args, {
    cwd: away,
    encoding: "utf8",
    env: { ...clean(), HOME: home, RISA_MACHINE_CONFIG: "" },
  });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "install-")));
  src = join(root, "src");
  away = join(root, "away");
  mkdirSync(away);
  for (const d of ["bin", "loops", "backlog"])
    cpSync(join(HERE, d), join(src, d), { recursive: true, filter: (p) => !p.includes("node_modules") });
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

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("risa install", () => {
  it("clones the tag, prints both lines, and the release answers --root; a second run reuses it", () => {
    const home = newHome();
    const folder = join(home, ".risa", "releases", "v9.9.9");
    const r = risa(home, "install", "9.9.9", "--from", `file://${src}`);
    expect(r.err).not.toMatch(/risa install:/);
    expect(r.status).toBe(0);
    expect(r.out).toContain(`install=${folder}\n`);
    expect(r.out).toContain(`link=ln -sf ${folder}/bin/risa ~/.local/bin/risa\n`);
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
    expect(existsSync(join(home, ".local", "bin"))).toBe(false);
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
