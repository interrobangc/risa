// A project's install steps (RISA-1801; install-hooks.ts, run last by install.ts): each
// machine repo's `hooks.install`, in its main checkout, with no inherited RISA_* or
// CLAUDE* key and RISA_INSTALL_VERSION set. The release source is a temp repo tagged
// v9.9.9 (fictional) with a passing loops/machine.mjs; HOME, the link and the machine
// config (naming temp project repos, each a copy of the fixture project's config) are
// temp; the busy check and the autostart job are injected.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadConfig } from "../config/config.ts";
import { BUSY_EXIT, install } from "./install.ts";
import { runInstallSteps, STEP_SUPERVISOR } from "./install-hooks.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { pidAlive } from "../dispatch/dispatch-tick.ts";

/** A project config: the fixture project's, renamed NAME, with EXTRA's keys. */
const projectConfig = (/** @type {string} */ name, /** @type {Record<string, any>} */ extra = {}) => {
  const base = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  return { ...base, name, ...extra, hooks: { ...base.hooks, ...extra.hooks } };
};

/**
 * A release source tagged v9.9.9, a temp HOME, and a machine config naming REPOS
 * (name → its risa.json, an object or raw text; null: no config file).
 * @param {Record<string, Record<string, any> | string | null>} repos
 */
const fixture = (repos) => {
  const root = realpathSync(testTempDir("install-hooks-"));
  const src = join(root, "src");
  mkdirSync(join(src, "loops"), { recursive: true });
  writeFileSync(join(src, "package.json"), JSON.stringify({ name: "fixture", version: "9.9.9" }));
  writeFileSync(join(src, "loops", "machine.mjs"), "process.exit(0);\n");
  const g = (/** @type {string[]} */ ...a) => {
    const r = runGroup("git", ["-C", src, ...a], { stdio: "pipe" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  };
  g("init", "-q", "-b", "main");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "T");
  g("config", "core.hooksPath", "/dev/null");
  g("add", "-A");
  g("commit", "-qm", "chore: a release");
  g("tag", "v9.9.9");
  /** @type {Record<string, string>} */
  const dirs = {};
  for (const [name, config] of Object.entries(repos)) {
    const dir = join(root, name);
    mkdirSync(dir);
    if (config !== null)
      writeFileSync(join(dir, "risa.json"), typeof config === "string" ? config : JSON.stringify(config));
    dirs[name] = dir;
  }
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: Object.values(dirs).map((path) => ({ path })) }));
  const home = join(root, "home");
  const link = join(home, ".local", "bin", "risa");
  const env = childEnv({
    HOME: home,
    PATH: process.env.PATH,
    RISA_BIN_LINK: link,
    RISA_MACHINE_CONFIG: machine,
    RISA_ROOT: "/fixture/inherited-root",
    CLAUDE_CONFIG_DIR: "/fixture/inherited-claude",
  });
  return { root, home, dirs, link, env, argv: ["9.9.9", "--from", `file://${src}`] };
};

/** install() with its stdout lines captured. @param {string[]} argv @param {any} opts */
const run = async (argv, opts) => {
  /** @type {string[]} */
  const out = [];
  const log = vi.spyOn(console, "log").mockImplementation((l) => void out.push(String(l)));
  try {
    const code = await install(argv, opts.root, {
      busy: () => null,
      cycle: () => {},
      job: () => null,
      ...opts,
    });
    return { code, out };
  } finally {
    log.mockRestore();
  }
};

/** A hook writing its cwd and env into a marker file in its cwd. */
const MARKER_HOOK = "pwd -P > marker && env >> marker";

afterEach(() => vi.restoreAllMocks());

describe("install's project steps (RISA-1801)", () => {
  it("runs only the repo naming hooks.install, in its main checkout, with a clean env", async () => {
    const f = fixture({
      alpha: projectConfig("alpha", { hooks: { install: MARKER_HOOK } }),
      beta: projectConfig("beta"),
      gamma: null,
    });
    const r = await run(f.argv, f);
    expect(r.code).toBe(0);
    expect(r.out).toContain("hook=alpha ok");
    expect(r.out.filter((l) => l.startsWith("hook="))).toHaveLength(1);
    expect(existsSync(join(f.dirs.beta, "marker"))).toBe(false);
    const [cwd, ...env] = readFileSync(join(f.dirs.alpha, "marker"), "utf8").trim().split("\n");
    expect(cwd).toBe(f.dirs.alpha);
    expect(env).toContain("RISA_INSTALL_VERSION=9.9.9");
    expect(env.some((l) => l.startsWith("RISA_ROOT=") || l.startsWith("CLAUDE_CONFIG_DIR="))).toBe(false);
  });

  it("a failing step gives failed (exit 3) and a warning, and install still exits 0", async () => {
    const f = fixture({ alpha: projectConfig("alpha", { hooks: { install: "exit 3" } }) });
    const r = await run(f.argv, f);
    expect(r.code).toBe(0);
    expect(r.out).toContain("hook=alpha failed (exit 3)");
    expect(r.out.some((l) => l.startsWith("warning=") && l.includes("alpha"))).toBe(true);
  });

  it("--no-link runs none", async () => {
    const f = fixture({ alpha: projectConfig("alpha", { hooks: { install: MARKER_HOOK } }) });
    const r = await run([...f.argv, "--no-link"], f);
    expect(r.code).toBe(0);
    expect(existsSync(join(f.dirs.alpha, "marker"))).toBe(false);
    expect(r.out.some((l) => l.startsWith("hook="))).toBe(false);
  });

  it("runs on a link already at the release (exit 0) and on a busy machine (exit 75)", async () => {
    const f = fixture({ alpha: projectConfig("alpha", { hooks: { install: MARKER_HOOK } }) });
    const marker = join(f.dirs.alpha, "marker");
    expect((await run(f.argv, f)).code).toBe(0);
    rmSync(marker);
    const again = await run(f.argv, f);
    expect(again.code).toBe(0);
    expect(existsSync(marker)).toBe(true);

    rmSync(marker);
    rmSync(f.link);
    const busy = await run(f.argv, { ...f, busy: () => "a landing runs: 1 land.sh" });
    expect(busy.code).toBe(BUSY_EXIT);
    expect(existsSync(f.link)).toBe(false);
    expect(existsSync(marker)).toBe(true);
  });

  it("skips a repo whose config doesn't load, with its reason, and runs the rest", async () => {
    const f = fixture({
      broken: "{ not json",
      alpha: projectConfig("alpha", { hooks: { install: MARKER_HOOK } }),
    });
    const r = await run(f.argv, f);
    expect(r.code).toBe(0);
    const skipped = r.out.find((l) => l.startsWith(`hook=${f.dirs.broken} skipped (`));
    expect(skipped).toMatch(/not JSON/);
    expect(r.out).toContain("hook=alpha ok");
  });
});

/**
 * Wait for PID's exit, up to a load-scaled 5 s. A zombie counts as gone: the step's
 * orphan, killed with its group, waits for init to reap it, which a loaded runner can
 * take seconds over (RISA-3542). Past the bound it fails with what ps shows of PID.
 */
const expectGone = async (/** @type {number} */ pid) => {
  const bound = scaledWait(5000);
  const until = Date.now() + bound;
  while (pidAlive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  if (!pidAlive(pid)) return;
  const ps = runGroup("ps", ["-o", "pid=,ppid=,pgid=,stat=,command=", "-p", String(pid)], {
    encoding: "utf8",
  });
  throw new Error(
    `the step's child ${pid} still runs ${bound} ms after its group's stop: ${ps.stdout.trim()}`,
  );
};

/** SIGKILL PID if a test left it running. */
const kill9 = (/** @type {number} */ pid) => {
  try {
    if (pid > 0) process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
};

describe("runInstallSteps", () => {
  // Each step is compound (bash keeps running after its child), and the child writes its
  // own pid, so the test sees whether the group's kill reached it.
  it.each([
    ["a compound step", "bash -c 'echo $$ > child.pid; exec sleep 30'; true"],
    [
      "one ignoring SIGTERM",
      "trap '' TERM; bash -c 'echo $$ > child.pid; while [ -e child.pid ]; do sleep 0.1; done'; true",
    ],
  ])("stops %s past its timeout with its whole group: failed (timeout)", async (_, command) => {
    const cwd = realpathSync(testTempDir("install-hooks-timeout-"));
    const lines = runInstallSteps([{ where: "alpha", cwd, command }], {
      env: childEnv({ PATH: process.env.PATH }),
      timeoutMs: 500,
      graceMs: 300,
    });
    expect(lines).toEqual(["hook=alpha failed (timeout)"]);
    const pid = Number(readFileSync(join(cwd, "child.pid"), "utf8"));
    try {
      expect(pid).toBeGreaterThan(0);
      await expectGone(pid);
    } finally {
      kill9(pid);
    }
  });

  it.each(["SIGINT", "SIGTERM", "SIGHUP"])(
    "a %s to the supervisor stops the step's whole group and ends the supervisor",
    async (signal) => {
      const cwd = realpathSync(testTempDir("install-hooks-signal-"));
      const sup = spawnGroup(
        process.execPath,
        [
          "-e",
          STEP_SUPERVISOR,
          "60000",
          "300",
          "1000",
          "bash",
          "-c",
          "bash -c 'echo $$ > child.pid; exec sleep 30'; true",
        ],
        { cwd, env: childEnv({ PATH: process.env.PATH }), stdio: "ignore", limit: 30 },
      );
      const ended = new Promise((r) => sup.on("exit", (code, sig) => r({ code, sig })));
      const pidFile = join(cwd, "child.pid");
      for (let i = 0; i < 100 && !(existsSync(pidFile) && readFileSync(pidFile, "utf8").trim()); i++)
        await new Promise((r) => setTimeout(r, 50));
      const pid = Number(readFileSync(pidFile, "utf8"));
      try {
        expect(pid).toBeGreaterThan(0);
        expect(pidAlive(pid)).toBe(true);
        process.kill(/** @type {number} */ (sup.pid), signal);
        expect(await ended).toEqual({ code: null, sig: signal });
        await expectGone(pid);
      } finally {
        kill9(pid);
      }
    },
  );

  it("reports a step's own exit code through the supervisor", () => {
    const cwd = realpathSync(testTempDir("install-hooks-exit-"));
    const lines = runInstallSteps([{ where: "alpha", cwd, command: "true; exit 3" }], {
      env: childEnv({ PATH: process.env.PATH }),
    });
    expect(lines).toEqual(["hook=alpha failed (exit 3)"]);
  });
});

describe("the config's upgrade keys", () => {
  it("accepts hooks.install, hooks.postUpgrade and pin.package", () => {
    const dir = realpathSync(testTempDir("install-hooks-config-"));
    const path = join(dir, "risa.json");
    const extra = { hooks: { install: "true", postUpgrade: "true" }, pin: { package: "risa" } };
    writeFileSync(path, JSON.stringify(projectConfig("alpha", extra)));
    const { config } = loadConfig({ path, env: { HOME: dir } });
    expect(config.hooks.postUpgrade).toBe("true");
    expect(config.pin.package).toBe("risa");
  });
});
