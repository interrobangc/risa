// The smoke hook's install step (release/ship.mjs, RISA-1347): smoke runs the new
// release's own loops/landing/install.mjs on its worktree, so the optional peers it needs come
// with it. The tags come from a throwaway clone of this checkout's HEAD; v9.9.7's
// landing/install.mjs logs each run to INSTALL_LOG, so the test sees the new release's install
// ran, not the running one's. The shipping repo is a sample project holding the tags;
// HOME and the machine config are temp paths, and npm is a stub that leaves each named
// peer in loops/node_modules (or, with NPM_FAIL set, fails); FAKE_BUSY makes v9.9.7's install
// exit 75 as a busy machine's relink would. Nothing reaches the network.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SAMPLE_CONFIG, makeRepo, sampleData } from "../loops/sample-project/repo.mjs";
import { removeTemp, tempDir } from "../loops/test-support/test-temp.mjs";
import { installDir } from "./ship.mjs";

const SCRIPT = fileURLToPath(new URL("./ship.mjs", import.meta.url));
const HERE = fileURLToPath(new URL("..", import.meta.url));
/** A release whose install logs its runs. */
const LOGGED = "9.9.7";
/** A release whose install refuses. */
const REFUSING = "9.9.6";
const BACKLOG = "# Backlog\n\n## Topics\n\n## Items\n\n### SAM-1 · bug · A sample item\n\n- status: ready\n";

let root = "",
  repo = "";
const gitIn = (/** @type {string} */ dir, /** @type {string[]} */ ...a) =>
  execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: "pipe" }).trim();

/** The environment with none of the running test's RISA_* variables. */
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));

/** The smoke hook for VERSION in the shipping repo, with HOME at a fresh folder. */
const smoke = (/** @type {string} */ version, extra = {}) => {
  const home = join(root, `home-${Math.random().toString(36).slice(2)}`);
  mkdirSync(home);
  const r = spawnSync(process.execPath, [SCRIPT, "smoke", version], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...clean(),
      PATH: `${join(root, "bin")}:${process.env.PATH}`,
      HOME: home,
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_CONFIG: join(repo, "risa.json"),
      RISA_CONFIG_FOUND: join(repo, "risa.json"),
      INSTALL_LOG: join(root, "install.log"),
      ...extra,
    },
  });
  const dir = installDir(version, home);
  return {
    status: r.status,
    out: r.stdout,
    err: r.stderr,
    dir,
    done: () => gitIn(repo, "worktree", "remove", "--force", dir),
  };
};

beforeAll(() => {
  root = realpathSync(tempDir("release-ship-install-"));
  const clone = join(root, "clone");
  mkdirSync(join(root, "bin"));
  writeFileSync(
    join(root, "bin", "npm"),
    '#!/bin/sh\n[ -n "$NPM_FAIL" ] && { echo "npm: no network" >&2; exit 1; }\n' +
      'for a in "$@"; do case "$a" in *@[0-9]*) mkdir -p "loops/node_modules/${a%@*}";; esac; done\n',
  );
  chmodSync(join(root, "bin", "npm"), 0o755);
  const c = (/** @type {string[]} */ ...a) => gitIn(clone, ...a);
  execFileSync("git", ["clone", "-q", "--no-checkout", HERE, clone]);
  c("remote", "remove", "origin");
  c("checkout", "-q", "-B", "main", gitIn(HERE, "rev-parse", "HEAD"));
  c("config", "user.email", "t@example.com");
  c("config", "user.name", "T");
  c("config", "core.hooksPath", "/dev/null");
  // v9.9.7: the release's install logs each run, its version and its folder.
  const install = join(clone, "loops", "landing", "install.mjs");
  const own = readFileSync(install, "utf8");
  writeFileSync(
    install,
    `import { appendFileSync as logRun } from "node:fs";\n` +
      `if (process.env.INSTALL_LOG) logRun(process.env.INSTALL_LOG, \`new install \${process.argv.slice(2).join(" ")}\\n\`);\n` +
      // A busy machine (FAKE_BUSY, as install's busy check would find it) waits on a relink.
      `if (process.env.FAKE_BUSY && !process.argv.includes("--no-link")) { console.log("link=waits: busy"); process.exit(75); }\n` +
      own,
  );
  c("commit", "-qam", "chore: an install that logs");
  c("tag", "-a", `v${LOGGED}`, "-m", `v${LOGGED}`);
  // v9.9.6: the release's install refuses.
  writeFileSync(install, `console.error("risa install: refused here");\nprocess.exit(2);\n`);
  c("commit", "-qam", "chore: an install that refuses");
  c("tag", "-a", `v${REFUSING}`, "-m", `v${REFUSING}`);
  const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
  config.name = "sample-ship";
  repo = join(root, "ship");
  makeRepo(repo, {
    files: {
      ...sampleData(),
      "work/backlog.md": BACKLOG,
      "risa.json": `${JSON.stringify(config, null, 2)}\n`,
    },
  });
  gitIn(repo, "fetch", "-q", clone, "refs/tags/*:refs/tags/*");
  writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: repo }] }));
}, 60_000);
afterAll(() => {
  if (root) removeTemp(root);
});

describe("smoke's install step (RISA-1347)", () => {
  it("runs the new release's own install on its worktree, so its optional peers come with it", () => {
    const r = smoke(LOGGED);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(r.out).toContain(`install=${r.dir}\nlink=ln -sf ${r.dir}/bin/risa ~/.local/bin/risa\n`);
    expect(readFileSync(join(root, "install.log"), "utf8")).toBe(
      `new install install ${LOGGED} --from ${repo} --no-link\n`,
    );
    expect(existsSync(join(r.dir, "loops", "node_modules", "postgres"))).toBe(true);
    // Its git tree stays clean: the peers are ignored, package.json untouched.
    expect(gitIn(r.dir, "status", "--porcelain")).toBe("");
    r.done();
  }, 60_000);

  it("installs with --no-link, so a busy machine's smoke still passes", () => {
    const r = smoke(LOGGED, { FAKE_BUSY: "1" });
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(r.out).toContain(`install=${r.dir}\n`);
    r.done();
  }, 60_000);

  it("refuses, naming the step, when the new release's install fails", () => {
    const r = smoke(REFUSING);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(
      `v${REFUSING}'s loops/landing/install.mjs install failed (exit 2): risa install: refused here`,
    );
    expect(r.out).not.toMatch(/install=/);
    r.done();
  }, 60_000);

  it("refuses, naming the step and the peer, when the install leaves an optional peer missing", () => {
    const r = smoke(LOGGED, { NPM_FAIL: "1" });
    expect(r.status).toBe(1);
    expect(r.err).toMatch(`v${LOGGED}'s loops/landing/install.mjs install left postgres missing: `);
    expect(r.err).toMatch("npm exited 1");
    expect(r.out).not.toMatch(/install=/);
    r.done();
  }, 60_000);
});
