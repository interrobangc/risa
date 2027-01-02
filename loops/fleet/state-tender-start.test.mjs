// Starting the state tender (state-tender-start.ts): ensureTender against a temp home and
// machine config with a stub spawn and kill, and the watchdog's run, which must leave a
// tender alone for a checkout the machine config doesn't name and on a dry run. The live
// holder is this test's own pid; nothing reads the real ~/.risa or machine config.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { STOP_WAIT_MS, ensureTender } from "./state-tender-start.ts";
import { lockHolder } from "../shared/pid-lock.ts";
import { LOCK_FILE } from "./seat-beat-mark.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, spawnGroup, testTempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const DEAD_PID = 99_999_999;
const RELEASE = "0.7.0";
/** The front the watchdog names (loops/commands/state-tender.ts). */
const ENTRY = join(HERE, "..", "commands", "state-tender.ts");

/** A temp home, a main checkout and a machine config naming it (or OTHER). */
function machine({ names = true } = {}) {
  const root = testTempDir("tender-start-");
  const home = join(root, "home");
  const main = join(root, "main");
  const other = join(root, "other");
  for (const d of [join(home, ".risa"), main, other]) mkdirSync(d, { recursive: true });
  const config = join(root, "machine.json");
  writeFileSync(config, JSON.stringify({ repos: [{ path: names ? main : other }] }));
  const lock = join(home, ".risa", LOCK_FILE);
  const env = {
    HOME: home,
    RISA_MACHINE_CONFIG: config,
    RISA_MACHINE_NAME: "fictional-mac",
    RISA_HUB_URL: "pglite:/nowhere/fictional",
  };
  const hold = (pid, release) =>
    writeFileSync(lock, `${JSON.stringify({ pid, release, startedAt: "2026-11-30T12:00:00.000Z" })}\n`);
  return { root, home, main, config, lock, env, hold };
}

/** A stub spawn and kill: records the calls; KILL removes the lock unless STUBBORN. */
function stubs(lock, { stubborn = false, throws = false } = {}) {
  const spawned = [];
  const killed = [];
  const spawn = (cmd, args, opts) => {
    if (throws) throw new Error("no node here");
    spawned.push({ cmd, args, opts });
    return { pid: 4242, unref() {}, on() {} };
  };
  const kill = (pid, sig) => {
    killed.push({ pid, sig });
    if (!stubborn) rmSync(lock, { force: true });
  };
  return { spawned, killed, spawn, kill };
}

let clock = 0;
const fast = { entry: ENTRY, release: RELEASE, now: () => clock, sleep: async (ms) => void (clock += ms) };

describe("ensureTender", () => {
  it("no hub URL: no-hub; RISA_STATE_TENDER=off: off; nothing spawned", async () => {
    const m = machine();
    const s = stubs(m.lock);
    expect(await ensureTender({ main: m.main, env: { ...m.env, RISA_HUB_URL: "" }, ...s, ...fast })).toEqual({
      did: "no-hub",
    });
    expect(
      await ensureTender({ main: m.main, env: { ...m.env, RISA_STATE_TENDER: "off" }, ...s, ...fast }),
    ).toEqual({ did: "off" });
    expect(s.spawned).toEqual([]);
  });

  it("no lock, a hub URL: started, one detached spawn of the entry it is given", async () => {
    const m = machine();
    const s = stubs(m.lock);
    expect(await ensureTender({ main: m.main, env: m.env, ...s, ...fast })).toEqual({
      did: "started",
      pid: 4242,
    });
    expect(s.spawned).toHaveLength(1);
    const [{ cmd, args, opts }] = s.spawned;
    expect(cmd).toBe(process.execPath);
    expect(args).toEqual([ENTRY, "run"]);
    expect(opts.detached).toBe(true);
    expect(opts.env.HOME).toBe(m.home);
    expect(existsSync(join(m.home, ".risa", "state-tender.log"))).toBe(true);
    expect(s.killed).toEqual([]);
  });

  it("a main named with a trailing slash still counts as configured", async () => {
    const m = machine();
    const s = stubs(m.lock);
    expect((await ensureTender({ main: `${m.main}/`, env: m.env, ...s, ...fast })).did).toBe("started");
  });

  it("a live holder on the same or a newer release: running, nothing spawned or killed", async () => {
    for (const release of [RELEASE, "0.7.1", "1.0.0"]) {
      const m = machine();
      m.hold(process.pid, release);
      const s = stubs(m.lock);
      expect(await ensureTender({ main: m.main, env: m.env, ...s, ...fast })).toEqual({
        did: "running",
        pid: process.pid,
      });
      expect(s.spawned).toEqual([]);
      expect(s.killed).toEqual([]);
    }
  });

  it("a live holder on an older release: SIGTERM to it, then one spawn: replaced", async () => {
    for (const release of ["0.6.9", null]) {
      const m = machine();
      m.hold(process.pid, release);
      const s = stubs(m.lock);
      expect(await ensureTender({ main: m.main, env: m.env, ...s, ...fast })).toEqual({
        did: "replaced",
        pid: 4242,
      });
      expect(s.killed).toEqual([{ pid: process.pid, sig: "SIGTERM" }]);
      expect(s.spawned).toHaveLength(1);
    }
  });

  it("an older holder past the wait: this release's start is left behind, and runs once that one ends (RISA-5047)", async () => {
    const m = machine();
    const old = spawnGroup(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    m.hold(old.pid, "0.6.0");
    const s = stubs(m.lock, { stubborn: true });
    const ran = join(m.root, "ran");
    const entry = join(m.root, "tender.mjs");
    writeFileSync(entry, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(ran)}, process.argv[2]);\n`); // prettier-ignore
    const start = clock;
    const r = await ensureTender({ main: m.main, env: m.env, ...s, ...fast, entry });
    expect(r.did).toBe("waiting");
    expect(clock - start).toBeGreaterThanOrEqual(STOP_WAIT_MS);
    expect(s.spawned).toHaveLength(1);
    const late = spawnGroup(s.spawned[0].cmd, s.spawned[0].args, { stdio: "ignore" });
    const ended = new Promise((done) => late.on("exit", done));
    // Seen waiting: its shell sleeps between two looks at the old one, as one that starts the entry at once never does.
    const waits = () =>
      runGroup("ps", ["-A", "-o", "ppid=,comm="], { encoding: "utf8" })
        .stdout.split("\n")
        .some((l) => new RegExp(`^\\s*${late.pid}\\s+(\\S*/)?sleep$`).test(l));
    await vi.waitFor(() => expect(waits()).toBe(true), { timeout: scaledWait(10_000), interval: 50 });
    expect(existsSync(ran)).toBe(false);
    const gone = new Promise((done) => old.on("exit", done));
    old.kill("SIGKILL");
    await gone;
    expect(await ended).toBe(0);
    expect(readFileSync(ran, "utf8")).toBe("run");
  });

  it("a lock naming a dead pid: started", async () => {
    const m = machine();
    m.hold(DEAD_PID, "0.9.0");
    const s = stubs(m.lock);
    expect((await ensureTender({ main: m.main, env: m.env, ...s, ...fast })).did).toBe("started");
    expect(s.killed).toEqual([]);
    expect(s.spawned).toHaveLength(1);
  });

  it("a spawn that throws: failed, and ensureTender does not throw", async () => {
    const m = machine();
    const s = stubs(m.lock, { throws: true });
    expect(await ensureTender({ main: m.main, env: m.env, ...s, ...fast })).toEqual({
      did: "failed",
      message: "no node here",
    });
  });

  it("a main the machine config doesn't name, or no machine config: not-configured, nothing touched", async () => {
    const m = machine({ names: false });
    m.hold(process.pid, "0.1.0");
    for (const env of [
      m.env,
      { ...m.env, RISA_MACHINE_CONFIG: "" },
      { ...m.env, RISA_MACHINE_CONFIG: join(m.root, "none.json") },
    ]) {
      const s = stubs(m.lock);
      expect(await ensureTender({ main: m.main, env, ...s, ...fast })).toEqual({ did: "not-configured" });
      expect(s.spawned).toEqual([]);
      expect(s.killed).toEqual([]);
    }
    expect(existsSync(m.lock)).toBe(true);
  });
});

describe("a tender an older release started by its own path", () => {
  /**
   * A live process run as `<release folder>/loops/fleet/state-tender.ts run`, as every release up to this
   * one's started its tender: it holds the lock in its fields and removes it on SIGTERM.
   */
  async function olderTender(m, release) {
    const dir = join(m.root, `v${release}`, "loops", "fleet");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "state-tender.ts");
    writeFileSync(
      file,
      `import { rmSync, writeFileSync } from "node:fs";
const lock = ${JSON.stringify(m.lock)};
process.on("SIGTERM", () => (rmSync(lock), process.exit(0)));
writeFileSync(lock, JSON.stringify({ pid: process.pid, release: ${JSON.stringify(release)}, startedAt: null }));
setInterval(() => {}, 1000);
console.log(process.pid);
`,
    );
    const child = spawnGroup(process.execPath, [file, "run"], { stdio: ["ignore", "pipe", "inherit"] });
    const gone = new Promise((r) => child.on("exit", (code) => r(code)));
    const pid = await new Promise((r) => child.stdout.once("data", (d) => r(Number(String(d)))));
    return { pid, gone };
  }

  it(
    "is found by its lock, stopped, and replaced by this release's front, which takes the lock",
    async () => {
      const m = machine();
      const old = await olderTender(m, "0.6.9");
      const env = { ...process.env, ...m.env, RISA_CLAUDE_BIN: "no-such-claude-for-the-test" };
      const r = await ensureTender({ main: m.main, entry: ENTRY, env, release: RELEASE });
      onTestFinished(() => {
        try {
          process.kill(r.pid, "SIGKILL");
        } catch {
          // fallback: it already ended
        }
      });
      expect(r.did).toBe("replaced");
      expect(await old.gone).toBe(0);
      const until = Date.now() + scaledWait(20_000);
      while (!lockHolder(m.lock) && Date.now() < until) await new Promise((w) => setTimeout(w, 50));
      expect(lockHolder(m.lock)?.pid).toBe(r.pid);
      // It says so once it holds the lock.
      const log = () => readFileSync(join(m.home, ".risa", "state-tender.log"), "utf8");
      while (!log().includes("started, pid") && Date.now() < until)
        await new Promise((w) => setTimeout(w, 50));
      expect(log()).toContain(`started, pid ${r.pid}`);
    },
    scaledWait(30_000),
  );

  it("is left running when it is of this release or a newer one", async () => {
    for (const release of [RELEASE, "0.8.0"]) {
      const m = machine();
      const old = await olderTender(m, release);
      const s = stubs(m.lock);
      const r = await ensureTender({ main: m.main, env: m.env, ...fast, spawn: s.spawn });
      expect(r).toEqual({ did: "running", pid: old.pid });
      expect(s.spawned).toEqual([]);
      expect(lockHolder(m.lock)?.pid).toBe(old.pid);
    }
  });
});

describe("the watchdog's run", () => {
  const watchdog = (m, args, more = {}) =>
    runGroup(process.execPath, [join(HERE, "..", "dispatch", "watchdog.ts"), "--main", m.main, ...args], {
      encoding: "utf8",
      limit: 60,
      env: childEnv({
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        ...m.env,
        RISA_RECOVER_BIN: "/usr/bin/false",
        // Never a unit on this machine's own launchd or systemd.
        RISA_COURIER: "off",
        RISA_BOOT_TIME: String(Math.floor(Date.now() / 1000) - 300),
        RISA_FREE_GB: "50",
        RISA_SESSIONS_DIR: join(m.main, ".loops", ".sessions"),
        RISA_USAGE_DIR: join(m.main, ".loops", ".usage"),
        RISA_LEASE_ROOT: join(m.main, ".loops", ".lease"),
        RISA_LANDING_DIR: join(m.main, ".loops", ".landing"),
        ...more,
      }),
    });

  it("starts this release's front, which takes the lock", async () => {
    const m = machine();
    const r = watchdog(m, [], { RISA_CLAUDE_BIN: "no-such-claude-for-the-test" });
    const pid = Number(/state tender started \(pid (\d+)\)/.exec(r.stdout)?.[1]);
    onTestFinished(() => {
      try {
        if (pid) process.kill(pid, "SIGKILL");
      } catch {
        // fallback: it already ended
      }
    });
    expect(pid, `${r.stdout}${r.stderr}`).toBeGreaterThan(0);
    const until = Date.now() + scaledWait(10_000);
    while (!lockHolder(m.lock) && Date.now() < until) await new Promise((w) => setTimeout(w, 50));
    expect(lockHolder(m.lock)?.pid).toBe(pid);
  });

  it("a checkout the machine config doesn't name: the older live holder and its lock are left as they were", () => {
    const m = machine({ names: false });
    m.hold(process.pid, "0.1.0");
    const before = readFileSync(m.lock, "utf8");
    const r = watchdog(m, []);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/state tender/);
    expect(readFileSync(m.lock, "utf8")).toBe(before);
    expect(() => process.kill(process.pid, 0)).not.toThrow();
  });

  it("--dry-run, with a config naming the checkout: the same", () => {
    const m = machine();
    m.hold(process.pid, "0.1.0");
    const before = readFileSync(m.lock, "utf8");
    const r = watchdog(m, ["--dry-run"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/state tender/);
    expect(readFileSync(m.lock, "utf8")).toBe(before);
    expect(existsSync(join(m.home, ".risa", "state-tender.log"))).toBe(false);
  });
});
