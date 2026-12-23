// A failed `risa upgrade` rolls back (RISA-1677): upgrade() over a temp project repo, a temp
// releases folder (v1.0.0, v1.2.3) and a temp link. git really runs; `risa install` (which
// may move the link), `risa pin`, `risa land`, `risa message` and `risa report` are fakes that
// record their calls; the busy check, the sleep and the autostart reinstall are injected.
// Project and peers are fictional.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { linkedVersion, relinkTo } from "./link-check.ts";
import { BUSY_RETRY_MS, BUSY_WAIT_MS, upgrade } from "./upgrade.ts";
import { childEnv } from "../test-support/test-env.mjs";

const BRANCH = "hotfix/risa-pin-1.2.3";

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => {
  const r = runGroup("git", args, { cwd, encoding: "utf8" });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`.trim() };
};

/** A release folder VERSION under RELEASES: bin/risa and its package.json. */
const release = (/** @type {string} */ releases, /** @type {string} */ version) => {
  const dir = join(releases, `v${version}`);
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "bin", "risa"), "#!/bin/sh\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version }));
  return dir;
};

/** Point LINK at DIR's bin/risa. */
const pointAt = (/** @type {string} */ link, /** @type {string} */ dir) => {
  const tmp = `${link}.tmp`;
  symlinkSync(join(dir, "bin", "risa"), tmp);
  renameSync(tmp, link);
};

/**
 * A project repo on the trunk (dev) with a bare origin, its config edited by EDIT; a
 * releases folder with v1.0.0 and v1.2.3 and a link running v1.0.0.
 * @param {(config: Record<string, any>) => void} [edit]
 */
const machine = (edit = () => {}) => {
  const root = realpathSync(testTempDir("upgrade-rollback-"));
  const main = join(root, "bakery");
  const origin = join(root, "origin.git");
  runGroup("git", ["init", "-q", "--bare", "-b", "dev", origin]);
  runGroup("git", ["init", "-q", "-b", "dev", main]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
  ])
    git(main, "config", k, v);
  const file = sampleFoldersConfig(main);
  const config = JSON.parse(readFileSync(file, "utf8"));
  config.name = "bakery";
  // A no-op install (the fixture's would run pnpm in the worktree's setup step).
  config.commands.install = "true";
  edit(config);
  writeFileSync(file, JSON.stringify(config, null, 2));
  git(main, "add", "-A");
  git(main, "commit", "-qm", "chore: start");
  git(main, "remote", "add", "origin", origin);
  git(main, "push", "-q", "origin", "dev");
  const releases = join(root, "releases");
  const old = release(releases, "1.0.0");
  const next = release(releases, "1.2.3");
  mkdirSync(join(root, "bin"));
  const link = join(root, "bin", "risa");
  symlinkSync(join(old, "bin", "risa"), link);
  return { root, main, releases, old, next, link };
};

/**
 * upgrade() with fakes. OPTS: install's exit and whether it moves the link to v1.2.3,
 * which risa verb fails, and BUSY's answers in turn (then idle).
 * @param {ReturnType<typeof machine>} m
 * @param {{ install?: number, moves?: boolean, failing?: string, busy?: string[] }} [opts]
 */
const attempt = async (m, opts = {}) => {
  /** @type {string[][]} */
  const reports = [];
  /** @type {string[]} */
  const autostarts = [];
  /** @type {number[]} */
  const sleeps = [];
  const busy = [...(opts.busy ?? [])];
  const code = await upgrade({
    cwd: m.main,
    version: "1.2.3",
    env: childEnv({
      PATH: process.env.PATH,
      HOME: m.root,
      RISA_BIN_LINK: m.link,
      RISA_RELEASES_DIR: m.releases,
    }),
    out: () => {},
    err: () => {},
    peers: () => [{ name: "pantry" }],
    busy: () => busy.shift() ?? null,
    backlogFiles: () => [],
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    autostart: async (folder) => {
      autostarts.push(folder);
      return `autostart=reinstalled ${m.main}`;
    },
    run: (cmd, args, { cwd, env }) => {
      if (cmd === "risa") {
        const verb = args[0] ?? "";
        if (verb === "report") reports.push(args);
        if (verb === "install" && opts.moves !== false) pointAt(m.link, m.next);
        if (verb === "pin") writeFileSync(join(cwd, "pinned.txt"), args[1] ?? "");
        const exit = verb === "install" ? (opts.install ?? 0) : opts.failing === verb ? 1 : 0;
        return { ok: exit === 0, code: exit, out: exit ? `${verb} broke` : "" };
      }
      const r = runGroup(cmd, args, { cwd, env, encoding: "utf8" });
      return { ok: r.status === 0, code: r.status, out: `${r.stdout}${r.stderr}` };
    },
  });
  return { code, reports, autostarts, sleeps };
};

const folderOf = (/** @type {ReturnType<typeof machine>} */ m) =>
  join(m.main, ".loops", "hotfix-risa-pin-1.2.3");
const branchThere = (/** @type {ReturnType<typeof machine>} */ m) =>
  git(m.main, "rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`).ok;

describe("upgrade rollback", () => {
  it("a postUpgrade failure removes the worktree and branch, relinks the old release, reinstalls autostart from it and reports once", async () => {
    const m = machine((c) => {
      c.hooks = { ...c.hooks, postUpgrade: "exit 1" };
    });
    const { code, reports, autostarts } = await attempt(m);
    expect(code).toBe(1);
    expect(existsSync(folderOf(m))).toBe(false);
    expect(branchThere(m)).toBe(false);
    expect(linkedVersion(m.link)).toBe("1.0.0");
    expect(autostarts).toEqual([m.old]);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.[1]).toContain("postUpgrade");
  });

  it("an install failure that never moved the link leaves it alone", async () => {
    const m = machine();
    const before = readlinkSync(m.link);
    const { code, reports, autostarts } = await attempt(m, { install: 1, moves: false });
    expect(code).toBe(1);
    expect(readlinkSync(m.link)).toBe(before);
    expect(autostarts).toEqual([]);
    expect(reports).toHaveLength(1);
    expect(existsSync(folderOf(m))).toBe(false);
  });

  it("a busy machine waits, then relinks once it is free", async () => {
    const m = machine();
    const { code, sleeps, autostarts } = await attempt(m, {
      failing: "pin",
      busy: ["a check runs: slot 1", "a landing runs: 42 land.sh"],
    });
    expect(code).toBe(1);
    expect(sleeps).toHaveLength(2);
    expect(linkedVersion(m.link)).toBe("1.0.0");
    expect(autostarts).toEqual([m.old]);
  });

  it("a machine busy past the wait leaves the link on the new release", async () => {
    const m = machine();
    const { code, sleeps, autostarts } = await attempt(m, {
      failing: "pin",
      busy: Array.from({ length: 100 }, () => "a check runs: slot 1"),
    });
    expect(code).toBe(1);
    expect(sleeps).toHaveLength(BUSY_WAIT_MS / BUSY_RETRY_MS);
    expect(linkedVersion(m.link)).toBe("1.2.3");
    expect(autostarts).toEqual([]);
  });

  it("a failed message rolls nothing back", async () => {
    const m = machine();
    const { code, reports, autostarts } = await attempt(m, { failing: "message" });
    expect(code).toBe(0);
    expect(existsSync(folderOf(m))).toBe(true);
    expect(branchThere(m)).toBe(true);
    expect(linkedVersion(m.link)).toBe("1.2.3");
    expect(autostarts).toEqual([]);
    expect(reports).toHaveLength(1);
  });

  it("a worktree failure on an existing branch leaves the branch and its folder as they were", async () => {
    const m = machine();
    git(m.main, "worktree", "add", "-q", "-b", BRANCH, folderOf(m), "dev");
    writeFileSync(join(folderOf(m), "mine.txt"), "x");
    const at = git(m.main, "rev-parse", BRANCH).out;
    const { code } = await attempt(m);
    expect(code).toBe(2);
    expect(git(m.main, "rev-parse", BRANCH).out).toBe(at);
    expect(readFileSync(join(folderOf(m), "mine.txt"), "utf8")).toBe("x");
    expect(linkedVersion(m.link)).toBe("1.0.0");
  });
});

describe("relinkTo", () => {
  it("moves a link into the releases folder back to an older release", () => {
    const m = machine();
    pointAt(m.link, m.next);
    expect(relinkTo(m.link, m.old, {}).relinked).toBe(true);
    expect(linkedVersion(m.link)).toBe("1.0.0");
  });

  it("refuses a link that isn't a symlink into the releases folder", () => {
    const m = machine();
    const dev = release(join(m.root, "dev"), "1.2.3");
    pointAt(m.link, dev);
    expect(relinkTo(m.link, m.old, {}).relinked).toBe(false);
    expect(readlinkSync(m.link)).toBe(join(dev, "bin", "risa"));
    const file = join(m.root, "bin", "plain");
    writeFileSync(file, "x");
    expect(relinkTo(file, m.old, {}).relinked).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("x");
  });
});
