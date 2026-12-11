// `risa upgrade` (RISA-1676, RISA-1675): upgrade() over a temp project repo with a bare origin.
// git and the hook really run in it; `risa install`, `risa land` and `risa message` are
// injected fakes that record their calls, and so is the pin. Project and peers are fictional.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { BUSY_EXIT } from "./install.mjs";
import { upgrade, upgradeSteps } from "./upgrade.ts";

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`.trim() };
};

/**
 * A project repo on the trunk (dev) with a bare origin, its config edited by EDIT.
 * @param {(config: Record<string, any>) => void} [edit]
 */
const project = (edit = () => {}) => {
  const root = realpathSync(testTempDir("upgrade-"));
  const main = join(root, "bakery");
  const origin = join(root, "origin.git");
  spawnSync("git", ["init", "-q", "--bare", "-b", "dev", origin]);
  spawnSync("git", ["init", "-q", "-b", "dev", main]);
  for (const [k, v] of [
    ["user.email", "t@example.com"],
    ["user.name", "T"],
    ["core.hooksPath", "/dev/null"],
  ])
    git(main, "config", k, v);
  const file = sampleFoldersConfig(main);
  const config = JSON.parse(readFileSync(file, "utf8"));
  config.name = "bakery";
  edit(config);
  writeFileSync(file, JSON.stringify(config, null, 2));
  git(main, "add", "-A");
  git(main, "commit", "-qm", "chore: start");
  git(main, "remote", "add", "origin", origin);
  git(main, "push", "-q", "origin", "dev");
  return { root, main, origin, config };
};

/** An env with a Claude config dir the hook must not see. */
const envOf = () => ({ PATH: process.env.PATH, HOME: process.env.HOME, CLAUDE_CONFIG_DIR: "/somewhere" });

/**
 * upgrade() with fakes; CALLS lists each risa call as `<cmd> <args>`, in order.
 * @param {ReturnType<typeof project>} p
 * @param {{ install?: number, message?: boolean }} [opts]
 */
const attempt = (p, opts = {}) => {
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const lines = [];
  const code = upgrade({
    cwd: p.main,
    version: "1.2.3",
    env: envOf(),
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    peers: () => [{ name: "pantry" }],
    pin: (cwd, v) => {
      calls.push(`pin ${v}`);
      writeFileSync(join(cwd, "pinned.txt"), v);
      return { ok: true, out: "" };
    },
    run: (cmd, args, { cwd, env }) => {
      if (cmd === "risa") {
        calls.push(`risa ${args.join(" ")}`);
        if (args[0] === "install") {
          const exit = opts.install ?? 0;
          return { ok: exit === 0, code: exit, out: "" };
        }
        if (args[0] === "message" && opts.message === false) return { ok: false, code: 1, out: "no route" };
        return { ok: true, code: 0, out: "" };
      }
      const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
      return { ok: r.status === 0, code: r.status, out: `${r.stdout}${r.stderr}` };
    },
  });
  return { code, calls, lines };
};

const SUBJECT = "build(tooling): pin Risa to v1.2.3";

describe("upgradeSteps", () => {
  it("names the steps in order", () => {
    expect(upgradeSteps("1.2.3")).toEqual([
      "clean",
      "install",
      "worktree",
      "pin",
      "postUpgrade",
      "commit",
      "land",
      "message",
    ]);
  });
});

describe("upgrade", () => {
  it("runs the steps in order, commits once on the hotfix branch and lands it --local", () => {
    const p = project();
    const { code, calls } = attempt(p);
    expect(code).toBe(0);
    expect(calls.slice(0, 3)).toEqual([
      "risa install 1.2.3",
      "pin 1.2.3",
      `risa land hotfix/risa-pin-1.2.3 --local -m ${SUBJECT}`,
    ]);
    const folder = join(p.main, ".loops", "hotfix-risa-pin-1.2.3");
    expect(git(folder, "log", "-1", "--format=%s").out).toBe(SUBJECT);
    expect(git(folder, "rev-list", "--count", "dev..HEAD").out).toBe("1");
    expect(git(folder, "branch", "--show-current").out).toBe("hotfix/risa-pin-1.2.3");
  });

  it("refuses a dirty checkout with exit 2 and no worktree", () => {
    const p = project();
    writeFileSync(join(p.main, "stray.txt"), "x");
    const { code, calls } = attempt(p);
    expect(code).toBe(2);
    expect(calls).toEqual([]);
    expect(existsSync(join(p.main, ".loops", "hotfix-risa-pin-1.2.3"))).toBe(false);
  });

  it("refuses a trunk behind origin with exit 2 and no worktree", () => {
    const p = project();
    const other = join(p.root, "other");
    spawnSync("git", ["clone", "-q", p.origin, other]);
    git(other, "config", "user.email", "t@example.com");
    git(other, "config", "user.name", "T");
    git(other, "config", "core.hooksPath", "/dev/null");
    git(other, "commit", "-q", "--allow-empty", "-m", "chore: ahead");
    git(other, "push", "-q", "origin", "dev");
    const { code, calls } = attempt(p);
    expect(code).toBe(2);
    expect(calls).toEqual([]);
    expect(existsSync(join(p.main, ".loops", "hotfix-risa-pin-1.2.3"))).toBe(false);
  });

  it("stops before the commit when hooks.postUpgrade exits 1, the hook seeing no CLAUDE_CONFIG_DIR", () => {
    const p = project((c) => {
      c.hooks = {
        ...c.hooks,
        postUpgrade: 'echo "[${CLAUDE_CONFIG_DIR-unset}] $RISA_UPGRADE_VERSION" > seen.txt; exit 1',
      };
    });
    const { code, calls, lines } = attempt(p);
    expect(code).toBe(1);
    expect(lines).toContain("upgrade=failed step=postUpgrade");
    expect(calls.some((c) => c.startsWith("risa land"))).toBe(false);
    const folder = join(p.main, ".loops", "hotfix-risa-pin-1.2.3");
    expect(readFileSync(join(folder, "seen.txt"), "utf8").trim()).toBe("[unset] 1.2.3");
    expect(git(folder, "rev-list", "--count", "dev..HEAD").out).toBe("0");
  });

  it("goes on when install exits 75", () => {
    const p = project();
    const { code, calls } = attempt(p, { install: BUSY_EXIT });
    expect(code).toBe(0);
    expect(calls.some((c) => c.startsWith("risa land"))).toBe(true);
  });

  it("refuses when the branch already exists, leaving it as it was", () => {
    const p = project();
    git(p.main, "branch", "hotfix/risa-pin-1.2.3");
    const before = git(p.main, "rev-parse", "hotfix/risa-pin-1.2.3").out;
    const { code, calls } = attempt(p);
    expect(code).toBe(2);
    expect(calls.some((c) => c.startsWith("risa land"))).toBe(false);
    expect(git(p.main, "rev-parse", "hotfix/risa-pin-1.2.3").out).toBe(before);
    expect(existsSync(join(p.main, ".loops", "hotfix-risa-pin-1.2.3"))).toBe(false);
  });

  it("takes the branch's prefix from the config", () => {
    const p = project((c) => {
      c.branches.prefixes.hotfix = "fix/";
    });
    const { code, calls } = attempt(p);
    expect(code).toBe(0);
    expect(calls).toContain(`risa land fix/risa-pin-1.2.3 --local -m ${SUBJECT}`);
  });

  it("warns on a failed message and still exits 0", () => {
    const p = project();
    const { code, calls, lines } = attempt(p, { message: false });
    expect(code).toBe(0);
    expect(calls.at(-1)).toBe("risa message pantry bakery now pins v1.2.3");
    expect(lines.some((l) => l.startsWith("warning="))).toBe(true);
    expect(lines.at(-1)).toBe("upgrade=v1.2.3 landed");
  });
});
