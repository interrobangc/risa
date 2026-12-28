// `risa upgrade` (RISA-1676, RISA-1675): upgrade() over a temp project repo with a bare origin.
// git and the hook really run in it; `risa install`, `risa land` and `risa message` are
// injected fakes that record their calls (`risa pin` writes a marker file). Project and
// peers are fictional.
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, runShort, testTempDir } from "../test-support/test-temp.mjs";
import { STEP_TIMEOUT_MS } from "./install-hooks.ts";
import { BUSY_EXIT } from "./install.ts";
import { upgrade } from "./upgrade.ts";

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => {
  const r = runShort("git", args, { cwd, encoding: "utf8" });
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
  // A no-op install (the fixture's would run pnpm here); a test sets its own.
  config.commands.install = "true";
  edit(config);
  writeFileSync(file, JSON.stringify(config, null, 2));
  git(main, "add", "-A");
  git(main, "commit", "-qm", "chore: start");
  git(main, "remote", "add", "origin", origin);
  git(main, "push", "-q", "origin", "dev");
  return { root, main, origin, config };
};

/** An env with a Claude config dir the hook must not see. */
const envOf = () =>
  childEnv({
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    CLAUDE_CONFIG_DIR: "/somewhere",
    RISA_BIN_LINK: "",
  });

/**
 * upgrade() with fakes; CALLS lists each risa call as `<cmd> <args>`, in order.
 * @param {ReturnType<typeof project>} p
 * @param {{ install?: number, message?: boolean, peers?: { name: string }[], land?: (cwd: string) => boolean, hookSpawn?: import("./install-hooks.ts").StepSpawn }} [opts]
 */
const attempt = async (p, opts = {}) => {
  /** @type {string[]} */
  const calls = [];
  /** @type {string[]} */
  const lines = [];
  const code = await upgrade({
    cwd: p.main,
    version: "1.2.3",
    env: envOf(),
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    busy: () => null,
    backlogFiles: () => [],
    peers: () => opts.peers ?? [{ name: "pantry" }],
    ...(opts.hookSpawn ? { hookSpawn: opts.hookSpawn } : {}),
    run: (cmd, args, { cwd, env }) => {
      if (cmd === "risa") {
        calls.push(`risa ${args.join(" ")}`);
        if (args[0] === "pin") writeFileSync(join(cwd, "pinned.txt"), args[1] ?? "");
        if (args[0] === "install") {
          const exit = opts.install ?? 0;
          return { ok: exit === 0, code: exit, out: "" };
        }
        if (args[0] === "message" && opts.message === false) return { ok: false, code: 1, out: "no route" };
        if (args[0] === "land" && opts.land && !opts.land(cwd))
          return { ok: false, code: 1, out: "check failed" };
        return { ok: true, code: 0, out: "" };
      }
      const r = runGroup(cmd, args, { cwd, env, encoding: "utf8" });
      return { ok: r.status === 0, code: r.status, out: `${r.stdout}${r.stderr}` };
    },
  });
  return { code, calls, lines };
};

const SUBJECT = "build(tooling): pin Risa to v1.2.3";

describe("upgrade", () => {
  it("installs, pins in the worktree, commits once on the hotfix branch, lands it --local, then messages", async () => {
    const p = project();
    const { code, calls } = await attempt(p);
    expect(code).toBe(0);
    expect(calls).toEqual([
      "risa install 1.2.3",
      "risa pin 1.2.3",
      `risa land hotfix/risa-pin-1.2.3 --local -m ${SUBJECT}`,
      "risa message pantry bakery now pins v1.2.3",
    ]);
    const folder = join(p.main, ".loops", "hotfix-risa-pin-1.2.3");
    expect(readFileSync(join(folder, "pinned.txt"), "utf8")).toBe("1.2.3");
    expect(git(folder, "show", "--name-only", "--format=", "HEAD").out).toBe("pinned.txt");
    expect(git(folder, "log", "-1", "--format=%s").out).toBe(SUBJECT);
    expect(git(folder, "rev-list", "--count", "dev..HEAD").out).toBe("1");
    expect(git(folder, "branch", "--show-current").out).toBe("hotfix/risa-pin-1.2.3");
  });

  it("refuses a dirty checkout with exit 2 and no worktree", async () => {
    const p = project();
    writeFileSync(join(p.main, "stray.txt"), "x");
    const { code, calls } = await attempt(p);
    expect(code).toBe(2);
    expect(calls).toEqual([]);
    expect(existsSync(join(p.main, ".loops", "hotfix-risa-pin-1.2.3"))).toBe(false);
  });

  it("refuses a trunk behind origin with exit 2 and no worktree", async () => {
    const p = project();
    const other = join(p.root, "other");
    runGroup("git", ["clone", "-q", p.origin, other]);
    git(other, "config", "user.email", "t@example.com");
    git(other, "config", "user.name", "T");
    git(other, "config", "core.hooksPath", "/dev/null");
    git(other, "commit", "-q", "--allow-empty", "-m", "chore: ahead");
    git(other, "push", "-q", "origin", "dev");
    const { code, calls } = await attempt(p);
    expect(code).toBe(2);
    expect(calls).toEqual([]);
    expect(existsSync(join(p.main, ".loops", "hotfix-risa-pin-1.2.3"))).toBe(false);
  });

  it("stops before the commit when hooks.postUpgrade exits 1, the hook seeing no CLAUDE_CONFIG_DIR", async () => {
    const p = project((c) => {
      c.hooks = {
        ...c.hooks,
        postUpgrade: 'echo "[${CLAUDE_CONFIG_DIR-unset}] $RISA_UPGRADE_VERSION" > ../../../seen.txt; exit 1',
      };
    });
    const { code, calls, lines } = await attempt(p);
    expect(code).toBe(1);
    expect(lines).toContain("upgrade=failed step=postUpgrade");
    expect(calls.some((c) => c.startsWith("risa land"))).toBe(false);
    expect(readFileSync(join(p.root, "seen.txt"), "utf8").trim()).toBe("[unset] 1.2.3");
  });

  it("fails at postUpgrade with what the hook printed, in the output and the report", async () => {
    const p = project((c) => {
      c.hooks = { ...c.hooks, postUpgrade: "echo 'the oven is cold'; echo 'no flour' >&2; exit 1" };
    });
    const { code, calls, lines } = await attempt(p);
    expect(code).toBe(1);
    expect(lines).toContain("upgrade=failed step=postUpgrade");
    expect(lines.join("\n")).toMatch(/the oven is cold\nno flour/);
    const report = calls.find((c) => c.startsWith("risa report risa upgrade v1.2.3 failed at postUpgrade"));
    expect(report).toMatch(/the oven is cold\nno flour/);
  });

  it("goes on after a passing hook that prints to stdout and stderr", async () => {
    const p = project((c) => {
      c.hooks = { ...c.hooks, postUpgrade: "echo proofed; echo baked >&2" };
    });
    const { code, calls } = await attempt(p);
    expect(code).toBe(0);
    expect(calls.some((c) => c.startsWith("risa land"))).toBe(true);
  });

  it("runs hooks.postUpgrade as an install step: bash -c in the worktree with RISA_UPGRADE_VERSION", async () => {
    const hook = "pnpm install";
    const p = project((c) => {
      c.hooks = { ...c.hooks, postUpgrade: hook };
    });
    /** @type {any[]} */
    const spawns = [];
    const { code } = await attempt(p, {
      hookSpawn: (cmd, args, o) => {
        spawns.push({ cmd, args, cwd: o.cwd, version: o.env.RISA_UPGRADE_VERSION, timeout: o.timeout });
        return { status: 0 };
      },
    });
    expect(code).toBe(0);
    expect(spawns.filter((s) => s.args[1] !== "true")).toEqual([
      {
        cmd: "bash",
        args: ["-c", hook],
        cwd: join(p.main, ".loops", "hotfix-risa-pin-1.2.3"),
        version: "1.2.3",
        timeout: STEP_TIMEOUT_MS,
      },
    ]);
  });

  it("skips the hook when none is configured", async () => {
    const p = project();
    /** @type {string[]} */
    const spawned = [];
    const { code } = await attempt(p, {
      hookSpawn: (_cmd, args) => {
        spawned.push(args[1] ?? "");
        return { status: 0 };
      },
    });
    expect(code).toBe(0);
    expect(spawned).toEqual(["true"]);
  });

  it("fails at postUpgrade on a timed-out hook, says so, and rolls the worktree and branch back", async () => {
    const p = project((c) => {
      c.hooks = { ...c.hooks, postUpgrade: "sleep 9999" };
    });
    const { code, calls, lines } = await attempt(p, {
      hookSpawn: (_cmd, args) =>
        args[1] === "sleep 9999"
          ? { status: null, error: Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }) }
          : { status: 0 },
    });
    expect(code).toBe(1);
    expect(lines).toContain("upgrade=failed step=postUpgrade");
    expect(lines.some((l) => /timed? ?out/.test(l))).toBe(true);
    expect(calls.some((c) => c.startsWith("risa land"))).toBe(false);
    expect(calls.some((c) => c.startsWith("risa report risa upgrade v1.2.3 failed at postUpgrade"))).toBe(
      true,
    );
    expect(existsSync(join(p.main, ".loops", "hotfix-risa-pin-1.2.3"))).toBe(false);
    expect(git(p.main, "rev-parse", "--verify", "--quiet", "refs/heads/hotfix/risa-pin-1.2.3").ok).toBe(
      false,
    );
  });

  it("runs the config's install in the worktree before the hook and the landing's check (RISA-3914)", async () => {
    const p = project((c) => {
      c.commands.install = "touch .risa-types";
      c.hooks = { ...c.hooks, postUpgrade: "test -e .risa-types" };
    });
    writeFileSync(join(p.main, ".gitignore"), ".risa-types\n");
    git(p.main, "add", "-A");
    git(p.main, "commit", "-qm", "chore: ignore the types link");
    git(p.main, "push", "-q", "origin", "dev");
    const folder = join(p.main, ".loops", "hotfix-risa-pin-1.2.3");
    const { code, lines } = await attempt(p, { land: () => existsSync(join(folder, ".risa-types")) });
    expect(lines.join("\n")).not.toMatch(/upgrade=failed/);
    expect(code).toBe(0);
    expect(git(folder, "show", "--name-only", "--format=", "HEAD").out).toBe("pinned.txt");
  });

  it("never messages the project's own mailbox (RISA-3905)", async () => {
    const p = project();
    const { code, calls } = await attempt(p, { peers: [{ name: "bakery" }, { name: "pantry" }] });
    expect(code).toBe(0);
    expect(calls.filter((c) => c.startsWith("risa message"))).toEqual([
      "risa message pantry bakery now pins v1.2.3",
    ]);
  });

  it("goes on when install exits 75", async () => {
    const p = project();
    const { code, calls } = await attempt(p, { install: BUSY_EXIT });
    expect(code).toBe(0);
    expect(calls.some((c) => c.startsWith("risa land"))).toBe(true);
  });

  it("refuses when the branch already exists, leaving it as it was", async () => {
    const p = project();
    git(p.main, "branch", "hotfix/risa-pin-1.2.3");
    const before = git(p.main, "rev-parse", "hotfix/risa-pin-1.2.3").out;
    const { code, calls } = await attempt(p);
    expect(code).toBe(2);
    expect(calls.some((c) => c.startsWith("risa land"))).toBe(false);
    expect(git(p.main, "rev-parse", "hotfix/risa-pin-1.2.3").out).toBe(before);
    expect(existsSync(join(p.main, ".loops", "hotfix-risa-pin-1.2.3"))).toBe(false);
  });

  it("takes the branch's prefix from the config", async () => {
    const p = project((c) => {
      c.branches.prefixes.hotfix = "fix/";
    });
    const { code, calls } = await attempt(p);
    expect(code).toBe(0);
    expect(calls).toContain(`risa land fix/risa-pin-1.2.3 --local -m ${SUBJECT}`);
  });

  it("warns on a failed message and still exits 0", async () => {
    const p = project();
    const { code, calls, lines } = await attempt(p, { message: false });
    expect(code).toBe(0);
    expect(calls).toContain("risa message pantry bakery now pins v1.2.3");
    expect(lines.some((l) => l.startsWith("warning="))).toBe(true);
    expect(lines.at(-1)).toBe("upgrade=v1.2.3 landed");
  });
});
