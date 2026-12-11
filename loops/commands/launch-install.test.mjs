// A missing pinned release installs itself (RISA-1538): the launcher's installMissing with an
// injected install runner, and `install` (loops/landing/install.mjs) cloning one fictional tag
// into one temp releases folder twice at once, or failing its clone beside a release another
// run made. The source is a temp repo tagged v9.9.9 holding the modules the machine check
// runs; HOME is a temp folder. Nothing reaches the network or the real ~/.risa.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { decide, installMissing } from "./launch.ts";

const HERE = fileURLToPath(new URL("../..", import.meta.url));
const INSTALL = join(HERE, "loops", "landing", "install.mjs");

const missing = {
  kind: /** @type {const} */ ("missing"),
  line: "risa: this project pins v9.9.9 (risaVersion) but it isn't installed: risa install 9.9.9",
  version: "9.9.9",
  root: "/home/.risa/releases/v9.9.9",
};

describe("installMissing", () => {
  it("installs the pinned release with --no-link, then plans its bin/risa", () => {
    /** @type {string[][]} */
    const calls = [];
    const got = installMissing(missing, {
      root: "/tool",
      run: (program, args) => (calls.push([program, ...args]), { status: 0 }),
      executable: (file) => file === "/home/.risa/releases/v9.9.9/bin/risa",
    });
    expect(calls).toEqual([
      [process.execPath, "/tool/loops/landing/install.mjs", "install", "9.9.9", "--no-link"],
    ]);
    if (!("pin" in got)) throw new Error("no pin");
    expect(
      decide({ args: ["status"], root: "/tool", pin: got.pin, route: undefined, nodeMajor: 24 }),
    ).toEqual(["/home/.risa/releases/v9.9.9/bin/risa", "status"]);
  });

  it("refuses with the install line when the install fails or leaves no release", () => {
    for (const status of [2, 0]) {
      const got = installMissing(missing, {
        root: "/tool",
        run: () => ({ status }),
        executable: () => false,
      });
      if (!("refusal" in got)) throw new Error("no refusal");
      expect(got.refusal.split("\n").at(-1)).toBe(missing.line);
    }
  });
});

describe("the entry on a failed install", () => {
  it("exits 2 with the install line, planning nothing", () => {
    const home = testTempDir("risa-launch-install-home-");
    // A release with no origin: its install refuses (no source).
    const release = join(home, ".risa", "releases", "v0.2.0");
    copyLoops(release, {
      roots: ["loops/commands/launch.ts", "loops/landing/pin.mjs", "loops/landing/install.mjs"],
      shell: false,
    });
    const project = testTempDir("risa-launch-install-project-");
    mkdirSync(join(project, ".git"));
    writeFileSync(
      join(project, "risa.json"),
      `${JSON.stringify({ name: "sample", risaVersion: "0.1.0" })}\n`,
    );
    const env = { ...process.env, HOME: home, GIT_CEILING_DIRECTORIES: home };
    for (const k of Object.keys(env)) if (k.startsWith("RISA_")) delete env[k];
    let out = "",
      code = 0;
    try {
      out = execFileSync("node", [join(release, "loops/commands/launch.ts"), "status"], {
        cwd: project,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      const err = /** @type {{ status: number, stdout: string, stderr: string }} */ (e);
      code = err.status;
      out = err.stdout;
      expect(err.stderr.trim().split("\n").at(-1)).toBe(
        "risa: this project pins v0.1.0 (risaVersion) but it isn't installed: risa install 0.1.0",
      );
    }
    expect({ code, out }).toEqual({ code: 2, out: "" });
  });
});

describe("install's clone into a temporary folder", () => {
  let root = "",
    src = "",
    fakeBin = "";
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();

  beforeAll(() => {
    root = tempDir("risa-launch-install-");
    src = join(root, "src");
    copyLoops(src, { roots: ["loops/machine.mjs"], shell: false });
    cpSync(join(HERE, "bin"), join(src, "bin"), { recursive: true });
    writeFileSync(join(src, "package.json"), JSON.stringify({ name: "risa", version: "9.9.9" }));
    const g = (/** @type {string[]} */ ...a) => execFileSync("git", ["-C", src, ...a], { stdio: "pipe" });
    execFileSync("git", ["init", "-q", "-b", "main", src]);
    g("config", "user.email", "t@example.com");
    g("config", "user.name", "T");
    g("config", "core.hooksPath", "/dev/null");
    g("add", "-A");
    g("commit", "-qm", "chore: a release");
    g("tag", "-a", "v9.9.9", "-m", "v9.9.9");
    // A git whose clone waits a moment (so two runs clone at once), or fails after making
    // FAKE_MAKE (another run's release appearing while this one clones).
    fakeBin = join(root, "fake-bin");
    mkdirSync(fakeBin);
    writeFileSync(
      join(fakeBin, "git"),
      [
        "#!/bin/sh",
        'if [ "$1" = clone ]; then',
        '  if [ -n "$FAKE_MAKE" ]; then mkdir -p "$FAKE_MAKE" && echo theirs > "$FAKE_MAKE/mark"; exit 128; fi',
        "  sleep 1",
        "fi",
        `exec ${realGit} "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(join(fakeBin, "git"), 0o755);
  });
  afterAll(() => removeTemp(root));

  /** `install 9.9.9 --no-link` with HOME at HOME; resolves to its exit code. */
  const install = (/** @type {string} */ home, /** @type {Record<string, string>} */ extra = {}) => {
    const env = { ...process.env, HOME: home, RISA_MACHINE_CONFIG: "", ...extra };
    for (const k of Object.keys(env)) if (k.startsWith("RISA_") && k !== "RISA_MACHINE_CONFIG") delete env[k];
    env.PATH = `${fakeBin}:${process.env.PATH}`;
    const child = spawn("node", [INSTALL, "install", "9.9.9", "--from", `file://${src}`, "--no-link"], {
      cwd: home,
      env,
      stdio: "ignore",
    });
    return new Promise((done) => child.on("close", (code) => done(code)));
  };

  it("two runs at once both exit 0 and leave one intact release folder", async () => {
    const home = testTempDir("risa-launch-install-home-");
    const codes = await Promise.all([install(home), install(home)]);
    const releases = join(home, ".risa", "releases");
    const folder = join(releases, "v9.9.9");
    expect(codes).toEqual([0, 0]);
    expect(readdirSync(releases)).toEqual(["v9.9.9"]);
    expect(execFileSync("git", ["-C", folder, "rev-parse", "HEAD"], { encoding: "utf8" })).toBe(
      execFileSync("git", ["-C", src, "rev-parse", "v9.9.9^{commit}"], { encoding: "utf8" }),
    );
    expect(execFileSync("git", ["-C", folder, "status", "--porcelain"], { encoding: "utf8" })).toBe("");
    expect(existsSync(join(folder, "bin", "risa"))).toBe(true);
  }, 60_000);

  it("a failed clone leaves the release folder another run made untouched", async () => {
    const home = testTempDir("risa-launch-install-home-");
    const releases = join(home, ".risa", "releases");
    const folder = join(releases, "v9.9.9");
    expect(await install(home, { FAKE_MAKE: folder })).toBe(2);
    expect(readFileSync(join(folder, "mark"), "utf8")).toBe("theirs\n");
    expect(readdirSync(releases)).toEqual(["v9.9.9"]);
  }, 60_000);
});
