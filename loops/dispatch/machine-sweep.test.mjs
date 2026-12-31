// machine-sweep (RISA-4350): the leader test and the sweep over a temp machine config,
// temp repos and a temp LaunchAgents folder, with the install injected: nothing here
// touches the real ~/.risa, a LaunchAgent or launchd.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { plist, units } from "../fleet/autostart.ts";
import { leads, sweep, sweepIfLeader } from "./machine-sweep.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

/** A machine of repos (name, work, job): its env, repos and tool folder. */
function machine(/** @type {{ name: string, work: boolean, job: "live" | "none" | "gone" }[]} */ specs) {
  const root = testTempDir("machine-sweep");
  const tool = join(root, "loops"); // the release's loops folder: its launcher is ../bin/risa
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(join(root, "bin", "risa"), "#!/bin/sh\n");
  const agents = join(root, "agents");
  mkdirSync(agents, { recursive: true });
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  const repos = specs.map((s) => {
    const path = join(root, s.name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "risa.json"), JSON.stringify({ ...config, name: s.name }));
    if (s.job !== "none") {
      const t = s.job === "live" ? tool : join(root, "gone", "loops");
      writeFileSync(
        join(agents, `com.${s.name}.prd-watchdog.plist`),
        plist({ main: path, path: "/usr/bin", tool: t }),
      );
    }
    return { path, work: s.work };
  });
  const file = join(root, "machine.json");
  writeFileSync(file, JSON.stringify({ repos }));
  const env = {
    ...process.env,
    HOME: join(root, "home"),
    RISA_MACHINE_CONFIG: file,
    RISA_HOST_AUTOSTART: "launchd",
    RISA_LAUNCH_AGENTS_DIR: agents,
    RISA_LAUNCHCTL: "/bin/false",
  };
  return { env, repos, tool, agents };
}

const runs = () => {
  /** @type {{ cmd: string, args: string[], cwd: string }[]} */
  const calls = [];
  return {
    calls,
    run: (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {{ cwd: string }} */ o) => (
      calls.push({ cmd, args, cwd: o.cwd }),
      { status: 0, out: "" }
    ),
  };
};

describe("leads", () => {
  it("is the first working repo whose job runs this release, and no other", () => {
    const m = machine([
      { name: "off", work: false, job: "live" },
      { name: "first", work: true, job: "live" },
      { name: "second", work: true, job: "live" },
    ]);
    const machineConfig = JSON.parse(readFileSync(m.env.RISA_MACHINE_CONFIG, "utf8"));
    const lead = (/** @type {number} */ i) =>
      leads(m.repos[i].path, machineConfig, { env: m.env, tool: m.tool });
    expect([lead(0), lead(1), lead(2)]).toEqual([false, true, false]);
  });
  it("skips a first repo whose job is missing", () => {
    const m = machine([
      { name: "a", work: true, job: "none" },
      { name: "b", work: true, job: "live" },
    ]);
    const machineConfig = JSON.parse(readFileSync(m.env.RISA_MACHINE_CONFIG, "utf8"));
    expect(leads(m.repos[1].path, machineConfig, { env: m.env, tool: m.tool })).toBe(true);
    expect(leads(m.repos[0].path, machineConfig, { env: m.env, tool: m.tool })).toBe(false);
  });
});

describe("sweep", () => {
  it("skips a work:false repo, calls a live job ok and installs a missing one once, with that repo's --main", () => {
    const m = machine([
      { name: "lead", work: true, job: "live" },
      { name: "off", work: false, job: "none" },
      { name: "fine", work: true, job: "live" },
      { name: "bare", work: true, job: "none" },
    ]);
    const r = runs();
    /** @type {string[]} */ const lines = [];
    const res = sweep({
      main: m.repos[0].path,
      env: m.env,
      run: r.run,
      out: (l) => lines.push(l),
      tool: m.tool,
    });
    expect(res.map((x) => [x.repo, x.job])).toEqual([
      [m.repos[2].path, "ok"],
      [m.repos[3].path, "installed"],
    ]);
    expect(r.calls).toEqual([
      {
        cmd: join(m.tool, "..", "bin", "risa"),
        args: ["autostart", "install", "--main", m.repos[3].path],
        cwd: m.repos[3].path,
      },
    ]);
    expect(lines).toEqual([res[1].line]);
  });
  it("installs a job whose launcher is gone", () => {
    const m = machine([
      { name: "lead", work: true, job: "live" },
      { name: "gone", work: true, job: "gone" },
    ]);
    const r = runs();
    const res = sweep({ main: m.repos[0].path, env: m.env, run: r.run, tool: m.tool });
    expect(res.map((x) => x.job)).toEqual(["installed"]);
    expect(r.calls).toHaveLength(1);
  });
  it("reports a failed install as one line and goes on to the next repo", () => {
    const m = machine([
      { name: "lead", work: true, job: "live" },
      { name: "bad", work: true, job: "none" },
      { name: "next", work: true, job: "none" },
    ]);
    /** @type {string[]} */ const cwds = [];
    const run = (/** @type {string} */ _c, /** @type {string[]} */ _a, /** @type {{ cwd: string }} */ o) => {
      cwds.push(o.cwd);
      return o.cwd === m.repos[1].path ? { status: 1, out: "boom\nno node" } : { status: 0, out: "" };
    };
    const res = sweep({ main: m.repos[0].path, env: m.env, run, tool: m.tool });
    expect(res.map((x) => x.job)).toEqual(["failed", "installed"]);
    expect(res[0].line.split("\n")).toHaveLength(1);
    expect(cwds).toEqual([m.repos[1].path, m.repos[2].path]);
  });
  it("fails a repo with two project configs, as configIn does, and goes on", () => {
    const m = machine([
      { name: "lead", work: true, job: "live" },
      { name: "both", work: true, job: "live" },
    ]);
    mkdirSync(join(m.repos[1].path, ".risa"));
    writeFileSync(
      join(m.repos[1].path, ".risa", "config.json"),
      readFileSync(join(m.repos[1].path, "risa.json")),
    );
    const r = runs();
    const res = sweep({ main: m.repos[0].path, env: m.env, run: r.run, tool: m.tool });
    expect(res.map((x) => x.job)).toEqual(["failed"]);
    expect(res[0].line).toContain("two project configs");
    expect(r.calls).toEqual([]);
  });
  it("installs a systemd job whose timer is missing", () => {
    const m = machine([
      { name: "lead", work: true, job: "none" },
      { name: "half", work: true, job: "none" },
    ]);
    const dir = join(m.agents, "systemd");
    mkdirSync(dir);
    const env = {
      ...m.env,
      RISA_HOST_AUTOSTART: "systemd",
      RISA_SYSTEMD_USER_DIR: dir,
      RISA_SYSTEMCTL: "/bin/false",
    };
    for (const [i, name] of ["lead", "half"].entries()) {
      const u = units({
        main: m.repos[i].path,
        path: "/usr/bin",
        label: `com.${name}.prd-watchdog`,
        tool: m.tool,
      });
      writeFileSync(join(dir, `com.${name}.prd-watchdog.service`), u.service);
      writeFileSync(join(dir, `com.${name}.prd-watchdog.timer`), u.timer);
    }
    rmSync(join(dir, "com.half.prd-watchdog.timer"));
    const r = runs();
    const res = sweep({ main: m.repos[0].path, env, run: r.run, tool: m.tool });
    expect(res.map((x) => x.job)).toEqual(["installed"]);
    expect(r.calls.map((c) => c.cwd)).toEqual([m.repos[1].path]);
  });
  it("never throws: a repo with no config is a failed line", () => {
    const m = machine([
      { name: "lead", work: true, job: "live" },
      { name: "bad", work: true, job: "none" },
    ]);
    writeFileSync(join(m.repos[1].path, "risa.json"), "not json");
    const res = sweep({ main: m.repos[0].path, env: m.env, run: runs().run, tool: m.tool });
    expect(res.map((x) => x.job)).toEqual(["failed"]);
  });
});

describe("sweepIfLeader", () => {
  it("sweeps only in the leader's watchdog", () => {
    const m = machine([
      { name: "lead", work: true, job: "live" },
      { name: "other", work: true, job: "live" },
      { name: "bare", work: true, job: "none" },
    ]);
    const follower = runs();
    expect(sweepIfLeader({ main: m.repos[1].path, env: m.env, run: follower.run, tool: m.tool })).toBeNull();
    expect(follower.calls).toEqual([]);
    const leader = runs();
    const res = sweepIfLeader({ main: m.repos[0].path, env: m.env, run: leader.run, tool: m.tool });
    expect(res?.map((x) => x.job)).toEqual(["ok", "installed"]);
    expect(leader.calls.map((c) => c.cwd)).toEqual([m.repos[2].path]);
  });
  it("says why a repo whose job can't be read can't lead, and the next one leads", () => {
    const m = machine([
      { name: "broken", work: true, job: "live" },
      { name: "lead", work: true, job: "live" },
    ]);
    writeFileSync(join(m.repos[0].path, "risa.json"), "not json");
    /** @type {string[]} */ const lines = [];
    const res = sweepIfLeader({
      main: m.repos[1].path,
      env: m.env,
      run: runs().run,
      tool: m.tool,
      out: (l) => lines.push(l),
    });
    expect(res?.map((x) => x.job)).toEqual(["failed"]);
    expect(lines[0]).toContain("can't lead");
  });
  it("says so when the machine config can't be read, and sweeps nothing", () => {
    const m = machine([{ name: "lead", work: true, job: "live" }]);
    writeFileSync(m.env.RISA_MACHINE_CONFIG, "not json");
    /** @type {string[]} */ const lines = [];
    const r = runs();
    expect(
      sweepIfLeader({
        main: m.repos[0].path,
        env: m.env,
        run: r.run,
        tool: m.tool,
        out: (l) => lines.push(l),
      }),
    ).toBeNull();
    expect(lines).toHaveLength(1);
    expect(r.calls).toEqual([]);
  });
});

describe("the sweep's clone of a configured project with no checkout (RISA-4170)", () => {
  const HOUR = 60 * 60_000;
  const T0 = Date.parse("2026-12-01T09:00:00Z");
  /** A machine led by `lead`, with `acme` configured (WORK) and its folder gone; URL: whether the user's file names it. */
  function scene({ work = true, url = true } = {}) {
    const m = machine([
      { name: "lead", work: true, job: "live" },
      { name: "acme", work, job: "none" },
    ]);
    const acme = m.repos[1].path;
    const config = readFileSync(join(acme, "risa.json"), "utf8");
    rmSync(acme, { recursive: true });
    mkdirSync(join(m.env.HOME, ".risa"), { recursive: true });
    if (url)
      writeFileSync(
        join(m.env.HOME, ".risa", "clone-urls.json"),
        JSON.stringify({ [acme]: "git@example.invalid:pat/acme.git" }),
      );
    /** @type {string[]} */ const cloned = [];
    /** @type {string[]} */ const lines = [];
    const r = runs();
    /** The command that fails, by its first word. */
    let failing = /** @type {string | null} */ (null);
    /** One sweep at AT; FAILS: the clone's failure. */
    const go = (
      /** @type {number} */ at,
      /** @type {string | null} */ fails = null,
      main = m.repos[0].path,
    ) =>
      sweep({
        main,
        env: m.env,
        run: (cmd, args, o) => {
          const done = r.run(cmd, args, o);
          return args[0] === failing ? { status: 1, out: "no such unit" } : done;
        },
        out: (l) => lines.push(l),
        tool: m.tool,
        now: at,
        clone: (path, from) => {
          cloned.push(`${path} <- ${from}`);
          if (fails) return { cloned: false, why: fails };
          mkdirSync(path, { recursive: true });
          writeFileSync(join(path, "risa.json"), config);
          return { cloned: true };
        },
      });
    const reports = () => r.calls.filter((c) => c.args.includes("--report"));
    const fail = (/** @type {string | null} */ command) => void (failing = command);
    return { m, acme, cloned, lines, calls: r.calls, go, reports, fail };
  }

  it("clones it, installs its watchdog job and starts its dispatcher", () => {
    const s = scene();
    const res = s.go(T0);
    expect(s.cloned).toEqual([`${s.acme} <- git@example.invalid:pat/acme.git`]);
    expect(res.map((x) => [x.repo, x.job])).toEqual([[s.acme, "installed"]]);
    const risa = join(s.m.tool, "..", "bin", "risa");
    expect(s.calls).toEqual([
      { cmd: risa, args: ["autostart", "install", "--main", s.acme], cwd: s.acme },
      { cmd: risa, args: ["dispatch", "--restart"], cwd: s.acme },
    ]);
    expect(s.lines.some((l) => l.includes("cloned from"))).toBe(true);
    // The next sweep finds a checkout: nothing is cloned or started again.
    s.go(T0 + 1000);
    expect(s.cloned).toHaveLength(1);
    expect(s.calls.filter((c) => c.args[0] === "dispatch")).toHaveLength(1);
  });

  it.each([
    ["dispatch", "its dispatcher didn't start"],
    ["autostart", "installing the watchdog job failed"],
  ])(
    "owes a clone its first start while its %s fails: reported once, made by a later sweep (RISA-5470)",
    (step, why) => {
      const s = scene();
      s.fail(step);
      s.go(T0);
      s.go(T0 + 60_000);
      expect(s.reports()).toHaveLength(1);
      expect(s.reports()[0].args.join(" ")).toContain(why);
      s.fail(null);
      s.go(T0 + HOUR);
      s.go(T0 + 3 * HOUR);
      expect(s.cloned).toHaveLength(1);
      const starts = s.calls.filter((c) => c.args[0] === "dispatch");
      // The failed start is tried again an hour on, not each sweep; the one whose job failed was never tried before.
      expect(starts).toHaveLength(step === "dispatch" ? 2 : 1);
      expect(s.lines.some((l) => l.includes("started its dispatcher"))).toBe(true);
      expect(existsSync(join(s.m.env.HOME, ".risa", "clone-tries.json"))).toBe(false);
    },
  );

  it("a clone that leads the next sweep makes its own owed start (RISA-5470)", () => {
    const s = scene();
    s.fail("dispatch");
    s.go(T0);
    s.fail(null);
    s.go(T0 + HOUR, null, s.acme);
    expect(s.calls.filter((c) => c.args[0] === "dispatch").map((c) => c.cwd)).toEqual([s.acme, s.acme]);
  });

  it.each([
    ["runs", ".dispatch.lock", String(process.pid)],
    ["was stopped on purpose", ".dispatch.json", JSON.stringify({ stopped: { by: "--stop" } })],
  ])("forgets an owed start once the dispatcher %s", (_, file, text) => {
    const s = scene();
    s.fail("dispatch");
    s.go(T0);
    s.fail(null);
    mkdirSync(join(s.acme, ".loops"), { recursive: true });
    writeFileSync(join(s.acme, ".loops", file), text);
    s.go(T0 + HOUR);
    expect(s.calls.filter((c) => c.args[0] === "dispatch")).toHaveLength(1);
    expect(existsSync(join(s.m.env.HOME, ".risa", "clone-tries.json"))).toBe(false);
  });

  it("holds an owed start while the project was taken down, until a reboot", () => {
    const s = scene();
    s.fail("dispatch");
    s.go(T0);
    s.fail(null);
    mkdirSync(join(s.acme, ".loops"), { recursive: true });
    const down = { at: new Date(T0 + 60_000).toISOString() };
    writeFileSync(join(s.acme, ".loops", ".down.json"), JSON.stringify(down));
    const starts = () => s.calls.filter((c) => c.args[0] === "dispatch");
    s.m.env.RISA_BOOT_TIME = String(T0 / 1000);
    s.go(T0 + HOUR);
    expect(starts()).toHaveLength(1);
    s.m.env.RISA_BOOT_TIME = String((T0 + HOUR) / 1000);
    s.go(T0 + 2 * HOUR);
    expect(starts()).toHaveLength(2);
  });

  it("forgets the start owed to a project this machine no longer works on", () => {
    const s = scene();
    s.fail("dispatch");
    s.go(T0);
    const file = s.m.env.RISA_MACHINE_CONFIG;
    const config = JSON.parse(readFileSync(file, "utf8"));
    config.repos[1].work = false;
    writeFileSync(file, JSON.stringify(config));
    s.go(T0 + 60_000);
    expect(existsSync(join(s.m.env.HOME, ".risa", "clone-tries.json"))).toBe(false);
  });

  it("starts the dispatcher of a clone made though the record of failed clones can't be read or kept", () => {
    const s = scene();
    // A folder where the record's file belongs: unreadable, and not removable as a file.
    mkdirSync(join(s.m.env.HOME, ".risa", "clone-tries.json", "kept"), { recursive: true });
    s.go(T0);
    expect(s.cloned).toHaveLength(1);
    expect(s.calls.filter((c) => c.args[0] === "dispatch")).toHaveLength(1);
    expect(s.lines.filter((l) => l.includes("clone-tries.json")).length).toBeGreaterThan(0);
  });

  it("leaves alone one with work off, and one the user's file gives no URL", () => {
    for (const given of [{ work: false }, { url: false }]) {
      const s = scene(given);
      s.go(T0);
      expect(s.cloned).toEqual([]);
      expect(s.calls).toEqual([]);
      expect(existsSync(s.acme)).toBe(false);
    }
  });

  it("reports a failed clone once, and tries again no sooner than an hour on", () => {
    const s = scene();
    s.go(T0, "no route to the host");
    expect(s.cloned).toHaveLength(1);
    expect(s.reports()).toHaveLength(1);
    expect(s.reports()[0].args.join(" ")).toContain("no route to the host");
    expect(s.reports()[0].cwd).toBe(s.m.repos[0].path);
    expect(s.calls.some((c) => c.args[0] === "autostart" || c.args[0] === "dispatch")).toBe(false);
    s.go(T0 + HOUR - 1, "no route to the host");
    expect(s.cloned).toHaveLength(1);
    s.go(T0 + HOUR, "no route to the host");
    expect(s.cloned).toHaveLength(2);
    expect(s.reports()).toHaveLength(1);
    // Once it goes through, the try is forgotten.
    s.go(T0 + 2 * HOUR);
    expect(s.cloned).toHaveLength(3);
    expect(existsSync(join(s.m.env.HOME, ".risa", "clone-tries.json"))).toBe(false);
  });

  it("says a broken URL file once, in a report, and clones nothing", () => {
    const s = scene();
    writeFileSync(join(s.m.env.HOME, ".risa", "clone-urls.json"), "{ not json");
    s.go(T0);
    s.go(T0 + 1000);
    expect(s.cloned).toEqual([]);
    expect(s.reports()).toHaveLength(1);
    expect(s.lines.filter((l) => l.includes("clone-urls.json"))).toHaveLength(1);
  });
});
