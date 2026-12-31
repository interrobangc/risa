// The watchdog's command (dispatch/watchdog.ts) against a throwaway main checkout with
// a stub recover and docker; its pure rules are in watchdog-rules.test.mjs. Nothing
// here reads the real .loops, sessions, usage readings or launchd.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { readDrain } from "../scheduling/drain-facts.ts";
import { followers, pauseProject as projectOf, readPause, setPause } from "../scheduling/pause.ts";
import { DEAD_PID, MIN, NOW, iso } from "./watchdog-fixture.ts";
import { lastResume } from "./resume-line.ts";
import { heldHub } from "../store/hub-worker.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { NO_TAILSCALE } from "../test-support/test-env.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { readDispatchLock } from "./marks.ts";
import { collect } from "./watchdog-facts.ts";
import { decide } from "./watchdog-rules.ts";

const HERE = new URL(".", import.meta.url).pathname;

describe("pnpm prd watchdog (stub recover)", () => {
  let root, main, loops, env, recoverLog;
  const run = (args = [], extra = {}) =>
    spawnSync(process.execPath, [join(HERE, "watchdog.ts"), "--main", main, ...args], {
      encoding: "utf8",
      // The connect's wait as the runner raised it for this case: the plain 5 s is a down hub to a loaded machine (RISA-5674).
      env: { ...env, RISA_HUB_CONNECT_SECS: process.env.RISA_HUB_CONNECT_SECS, ...extra },
    });
  /** What a run would decide now, as --dry-run --json prints it, without the command's start. */
  const decided = async (extra = {}) => decide(await collect(main, { ...env, ...extra }));
  const state = () => JSON.parse(readFileSync(join(loops, ".watchdog.json"), "utf8"));
  beforeAll(() => {
    root = tempDir("watchdog-test-");
    main = join(root, "main");
    loops = join(main, ".loops");
    mkdirSync(join(loops, ".sessions"), { recursive: true });
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "docker"), "#!/bin/sh\nexit 1\n");
    recoverLog = join(root, "recover.log");
    // Logs its args and whether it may report; exits with $root/recover-exit (0).
    writeFileSync(
      join(bin, "recover"),
      `#!/bin/sh\necho "$* report=\${RISA_RECOVER_REPORT:-on}" >> "${recoverLog}"\nexit $(cat "${root}/recover-exit" 2>/dev/null || echo 0)\n`,
    );
    for (const f of ["docker", "recover"]) chmodSync(join(bin, f), 0o755);
    writeFileSync(join(root, "clock"), String(NOW / 1000));
    // Hermetic: nothing from the shell, so a session's own settings (the usage watch off) can't leak in (B-818).
    env = {
      ...Object.fromEntries(
        ["HOME", "TMPDIR", "TZ", "RISA_CONFIG", "RISA_MAIN", "RISA_TEST_TOOL_ROOT"].flatMap((k) =>
          k in process.env ? [[k, process.env[k]]] : [],
        ),
      ),
      PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      RISA_RECOVER_BIN: join(bin, "recover"),
      RISA_CLOCK_FILE: join(root, "clock"),
      RISA_BOOT_TIME: String(NOW / 1000 - 300),
      RISA_FREE_GB: "50",
      RISA_SESSIONS_DIR: join(loops, ".sessions"),
      RISA_USAGE_DIR: join(loops, ".usage"),
      RISA_LEASE_ROOT: join(loops, ".lease"),
      RISA_LANDING_DIR: join(loops, ".landing"),
      RISA_HUB_URL: "", // no hub: the outage check never reads or writes this machine's ~/.risa
      RISA_TAILSCALE: NO_TAILSCALE, // no tailscale: never a preview unit on this machine's own launchd
      RISA_MACHINE_CONFIG: "", // no machine config: never this machine's fleet (RISA-4206)
      // A run is a Node start that strips the types of its whole import graph: once for the file, or for CI's whole run.
      NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE || join(root, "compile-cache"),
    };
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  beforeEach(() => rmSync(recoverLog, { force: true }));
  const clock = (min) => writeFileSync(join(root, "clock"), String(NOW / 1000 + min * 60));
  const recovers = () =>
    existsSync(recoverLog) ? readFileSync(recoverLog, "utf8").split("\n").filter(Boolean) : [];

  it("a healthy first run records its start and runs nothing", () => {
    const r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/nothing: all healthy \(the dispatcher isn't running\)/);
    expect(recovers()).toEqual([]);
    expect(state()).toMatchObject({
      since: NOW,
      lastLine: "nothing: all healthy (the dispatcher isn't running)",
    });
    expect(run().stdout).toBe(""); // the same decision prints nothing
  });

  it("keeps the machine's courier, whose failure is one line and changes nothing else", () => {
    const hub = { url: "postgres://127.0.0.1:1/none" };
    writeFileSync(join(root, "machine.json"), JSON.stringify({ hub, repos: [{ path: main }] }));
    const up = join(root, "courier-up");
    const launchctl = join(root, "launchctl");
    const answers = (/** @type {string} */ body) => {
      writeFileSync(launchctl, `#!/bin/sh\n${body}\n`);
      chmodSync(launchctl, 0o755);
    };
    writeFileSync(join(root, "node"), "#!/bin/sh\necho v24.9.0\n");
    chmodSync(join(root, "node"), 0o755);
    const here = {
      HOME: join(root, "courier-home"),
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_HUB_URL: hub.url,
      RISA_STATE_TENDER: "off",
      RISA_HOST_AUTOSTART: "launchd",
      RISA_LAUNCH_AGENTS_DIR: join(root, "agents"),
      RISA_SERVICES_DIR: join(root, "services"),
      RISA_LAUNCHCTL: launchctl,
      RISA_NODE_BIN: join(root, "node"),
    };
    answers("exit 1");
    const failed = run([], here);
    expect(failed.stdout).toMatch(/courier failed: launchctl bootstrap failed/);
    expect(failed.status).toBe(0);
    expect(state().since).toBe(NOW);
    answers(`case $1 in bootstrap) touch "${up}";; print) [ -f "${up}" ];; esac`);
    expect(run(["--dry-run"], here).stdout).not.toContain("courier");
    expect(existsSync(up)).toBe(false);
    expect(run([], here).stdout).toMatch(/courier started/);
    expect(run([], here).stdout).not.toContain("courier");
  });

  it("keeps the machine's preview server, whose failure is one line and changes nothing else", () => {
    const up = join(root, "preview-up");
    const stub = (/** @type {string} */ name, /** @type {string} */ body) => {
      const file = join(root, "preview-bin", name);
      mkdirSync(join(root, "preview-bin"), { recursive: true });
      writeFileSync(file, `#!/bin/sh\n${body}\n`);
      chmodSync(file, 0o755);
      return file;
    };
    writeFileSync(join(root, "preview-machine.json"), JSON.stringify({ repos: [{ path: main }] }));
    const here = {
      HOME: join(root, "preview-home"),
      RISA_MACHINE_CONFIG: join(root, "preview-machine.json"),
      RISA_STATE_TENDER: "off",
      RISA_HOST_AUTOSTART: "launchd",
      RISA_LAUNCH_AGENTS_DIR: join(root, "preview-agents"),
      RISA_SERVICES_DIR: join(root, "services"),
      RISA_LAUNCHCTL: stub("launchctl", "exit 1"),
      RISA_NODE_BIN: stub("node", "echo v24.9.0"),
      RISA_TAILSCALE: stub("tailscale", "exit 1"),
    };
    const failed = run([], here);
    expect(failed.stdout.match(/preview server .*/g)).toEqual([expect.stringContaining("failed")]);
    expect(failed.status).toBe(0);
    expect(state().since).toBe(NOW);
    stub("launchctl", `case $1 in bootstrap) touch "${up}";; print) [ -f "${up}" ];; esac`);
    expect(run(["--dry-run"], here).stdout).not.toContain("preview");
    expect(existsSync(up)).toBe(false);
    expect(run([], here).stdout).toContain("preview server started");
    expect(run([], here).stdout).not.toContain("preview");
  });

  it("a stale dispatcher lock runs recover --unattended; failures report once and back off", () => {
    writeFileSync(join(loops, ".dispatch.lock"), `${DEAD_PID}\n`);
    expect(JSON.parse(run(["--dry-run", "--json"]).stdout)).toMatchObject({
      action: "recover",
      report: true,
    });
    expect(recovers()).toEqual([]); // a dry run runs nothing

    writeFileSync(join(root, "recover-exit"), "1");
    let r = run();
    expect(r.stdout).toMatch(/recover failed \(exit 1\); reported/);
    expect(recovers()).toEqual(["--unattended report=on"]);
    expect(state()).toMatchObject({ failures: 1, lastAttempt: NOW, incident: { reported: true } });

    clock(10);
    r = run();
    expect(r.stdout).toMatch(/already reported this incident/);
    expect(recovers().at(-1)).toBe("--unattended report=off");

    writeFileSync(join(root, "recover-exit"), "75");
    clock(31);
    expect(run().stdout).toMatch(/recover was already running/);
    expect(state()).toMatchObject({ failures: 2 });

    writeFileSync(join(root, "recover-exit"), "0");
    clock(61);
    expect(run().stdout).toMatch(/recover succeeded/);
    expect(state()).toMatchObject({ failures: 0, incident: null, lastSuccess: NOW + 61 * MIN });
    rmSync(join(loops, ".dispatch.lock"));
  });

  it("reads the limit as the drain does: its own reason, from the same readings (B-786)", async () => {
    clock(0);
    writeFileSync(join(loops, ".dispatch.lock"), `${DEAD_PID}\n`);
    mkdirSync(join(loops, ".usage"), { recursive: true });
    writeFileSync(
      join(loops, ".usage", "prd-a.json"),
      JSON.stringify({
        session: "prd-a",
        windows: { fiveHour: { percent: 99.6, at: iso(NOW), resetsAt: iso(NOW + 60 * MIN) } },
      }),
    );
    try {
      // The drain on the same readings, at the watchdog's (fake) clock.
      const d = readDrain(join(loops, ".usage"), { now: NOW, env });
      expect(d.state).toBe("limited");
      expect(await decided()).toMatchObject({
        action: "nothing",
        reason: `limited: ${d.why}`,
      });
      // Off for the drain is off for the watchdog too: the stale lock is acted on.
      expect(await decided({ RISA_USAGE_WATCH: "off" })).toMatchObject({ action: "recover" });
    } finally {
      rmSync(join(loops, ".usage"), { recursive: true, force: true });
      rmSync(join(loops, ".dispatch.lock"));
    }
  });

  it("a stuck dispatcher: keeps the intent, stops it (TERM, then KILL), then runs recover (RISA-1461)", async () => {
    clock(0);
    // A stand-in that ignores TERM, as a dispatcher whose event loop is stuck would.
    const g = runGroup(
      "bash",
      ["-c", "trap '' TERM; (while :; do sleep 0.2; done) </dev/null >/dev/null 2>&1 & echo $!"],
      { encoding: "utf8", hold: true, limit: 60 },
    );
    onTestFinished(() => g.stopGroup());
    const pid = Number(String(g.stdout).trim());
    expect(alive(pid)).toBe(true);
    writeFileSync(join(loops, ".dispatch.lock"), `${pid}\n`);
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ lastTickAt: NOW - 2 * MIN }));
    try {
      expect(await decided()).toMatchObject({
        action: "nothing",
        healthy: true,
      });
      writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ lastTickAt: NOW - 20 * MIN }));
      const r = run([], { RISA_DISPATCH_STOP_SECS: "0.3" });
      expect(r.stdout).toMatch(`recover: the dispatcher's pid ${pid} is alive but last ticked 20 min ago`);
      expect(r.stdout).toMatch(`stopped the stuck dispatcher (pid ${pid})`);
      expect(r.stdout).toMatch(/recover succeeded/);
      expect(alive(pid)).toBe(false);
      expect(recovers()).toEqual(["--unattended report=on"]);
      expect(JSON.parse(readFileSync(join(loops, ".dispatch-intent.json"), "utf8"))).toMatchObject({
        why: "the watchdog stopped a stuck dispatcher",
      });
    } finally {
      for (const f of [".dispatch.lock", ".dispatch.json", ".dispatch-intent.json"])
        rmSync(join(loops, f), { force: true });
    }
  });

  it("stay-down wins over the stale lock", async () => {
    writeFileSync(join(loops, ".dispatch.lock"), `${DEAD_PID}\n`);
    writeFileSync(join(loops, ".stay-down.json"), JSON.stringify({ at: iso(NOW), why: "profiling" }));
    expect(await decided()).toMatchObject({
      action: "nothing",
      reason: expect.stringMatching(/^stay-down: pnpm prd down --stay \(profiling\)/),
    });
    rmSync(join(loops, ".stay-down.json"));
    rmSync(join(loops, ".dispatch.lock"));
  });

  describe("the project's pause on the hub (RISA-3491)", () => {
    const AT = iso(NOW - 60 * MIN);
    const PAUSE = { at: AT, why: "release freeze", by: "bo", machine: "pantry" };
    const project = projectOf() ?? "";
    let hubEnv, opts;
    let dropHub = async () => {};
    /** The test's own calls, over one connection: each would else be a Node of its own. */
    const held = heldHub();
    // The dispatcher's own sync marks galley a follower: the watchdog syncs only then (RISA-3533).
    const setCopy = (paused) =>
      writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ paused, pauseFollower: "galley" }));
    const copy = () => JSON.parse(readFileSync(join(loops, ".dispatch.json"), "utf8")).paused;
    beforeAll(async () => {
      const hub = await freshHub(join(root, "hub"));
      dropHub = hub.drop;
      // A home of its own: the hub's down state is kept there, and no tender is started.
      hubEnv = {
        HOME: join(root, "home"),
        RISA_HUB_URL: hub.url,
        RISA_STATE_TENDER: "off",
        RISA_COURIER: "off",
        RISA_MACHINE_NAME: "galley",
      };
      opts = {
        hub: (op, args) => held.call(op, args, { env: { ...process.env, ...hubEnv } }),
        log: () => {},
        dir: join(root, "cache"),
      };
    }, scaledWait(BASE.hookTimeout));
    afterAll(() => {
      held.drop();
      return dropHub();
    });
    beforeEach(() => {
      clock(0);
      // A hub one case found down is quiet for 30 s, which would fail the next one too (RISA-5674).
      rmSync(hubEnv.HOME, { recursive: true, force: true });
      rmSync(join(loops, ".watchdog.json"), { force: true });
      writeFileSync(join(loops, ".dispatch.lock"), `${DEAD_PID}\n`);
      return () => {
        for (const f of [".dispatch.lock", ".dispatch.json", ".dispatch.log"])
          rmSync(join(loops, f), { force: true });
      };
    });

    it("recovers a dead dispatcher whose pause was lifted on another machine, the resume in its log", () => {
      setCopy({ ...PAUSE, hub: true });
      expect(JSON.parse(run(["--dry-run", "--json"], hubEnv).stdout).action).toBe("nothing");
      expect(copy()).toMatchObject(PAUSE); // a dry run follows nothing
      const r = run([], hubEnv);
      expect(recovers(), r.stderr).toEqual(["--unattended report=on"]); // its stderr names a hub that didn't serve
      expect(copy()).toBeNull();
      expect(lastResume(join(loops, ".dispatch.log"))).toBe(NOW);
    });

    it("with the hub down, leaves a paused one alone", () => {
      setCopy({ ...PAUSE, hub: true });
      const r = run([], {
        ...hubEnv,
        HOME: join(root, "home-down"),
        RISA_HUB_URL: "postgres://nobody@127.0.0.1:1/none",
      });
      expect(r.stdout).toContain("nothing: the dispatcher is paused (release freeze)");
      expect(recovers()).toEqual([]);
      expect(copy()).toMatchObject(PAUSE);
    });

    it("leaves one paused on the hub alone down, and marks no follower", () => {
      setPause(project, PAUSE, opts);
      setCopy(null);
      const r = run([], hubEnv);
      expect(r.stdout, r.stderr).toContain("nothing: the dispatcher is paused (release freeze)");
      expect(recovers()).toEqual([]);
      expect(readPause(project, opts)).toMatchObject(PAUSE);
      expect(followers(project, opts)).toEqual([]);
    });
  });

  it("tells no lock, a stale one, a live one and a zombie's apart", async () => {
    const lock = join(loops, ".dispatch.lock");
    onTestFinished(() => rmSync(lock, { force: true }));
    const read = (/** @type {string | null} */ text) => {
      if (text === null) rmSync(lock, { force: true });
      else writeFileSync(lock, text);
      return readDispatchLock(main);
    };
    expect(read(null)).toEqual({ lock: "none", pid: null });
    expect(read("not a pid\n")).toEqual({ lock: "stale", pid: null });
    expect(read(`${DEAD_PID}\n`)).toEqual({ lock: "stale", pid: DEAD_PID });
    expect(read(`${process.pid}\n`)).toEqual({ lock: "live", pid: process.pid });
    // The exec'd sleep never reaps its finished child: a zombie, which kill(pid, 0) still finds. The child
    // ends only once the exec is done: the shell would reap one that ended before it (RISA-5321).
    const go = join(root, "zombie-go");
    onTestFinished(() => rmSync(go, { force: true }));
    const line = `(until [ -e "${go}" ]; do sleep 0.05; done) & echo $!; exec sleep 300`;
    const child = spawnGroup("sh", ["-c", line], { stdio: ["ignore", "pipe", "inherit"] });
    onTestFinished(() => child.stopGroup());
    const zombie = await new Promise((r) => child.stdout.once("data", (d) => r(Number(String(d)))));
    const ps = (/** @type {string} */ field, /** @type {number | undefined} */ pid) =>
      runGroup("ps", ["-o", `${field}=`, "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
    for (
      const end = Date.now() + scaledWait(10_000);
      !/sleep$/.test(ps("comm", child.pid)) && Date.now() < end;
    )
      await new Promise((r) => setTimeout(r, 50));
    writeFileSync(go, "");
    const stat = () => ps("stat", zombie);
    for (const end = Date.now() + scaledWait(10_000); !stat().startsWith("Z") && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 50));
    expect(stat()).toMatch(/^Z/);
    expect(read(`${zombie}\n`)).toEqual({ lock: "live", pid: zombie });
  });

  it("a state file it can't parse leaves a line saying so (RISA-2817)", async () => {
    const file = join(loops, ".stay-down.json");
    writeFileSync(file, "{ not json");
    const said = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await decided();
      expect(said.mock.calls.flat().join("\n")).toMatch(`watchdog.ts: couldn't read ${file}: `);
    } finally {
      said.mockRestore();
      rmSync(file);
    }
  });

  it("never fails: a main it can't write to exits 0 with one line", () => {
    writeFileSync(join(root, "a-file"), "");
    const r = spawnSync(process.execPath, [join(HERE, "watchdog.ts"), "--main", join(root, "a-file")], {
      encoding: "utf8",
      env,
    });
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/^watchdog: /);
  });
});
