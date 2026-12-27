// incident (RISA-4351): the pure step that opens and closes a machine's incident, its quiet
// rule, and the watchdog's recover run while a record is open (a stub recover, a temp HOME and
// machine config: nothing reads this machine's ~/.risa).
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HERE as TOOL, plist } from "../fleet/autostart.ts";
import { quietFor, readRecord, step, tick } from "./incident.ts";
import { DEAD_PID, MIN, NOW, iso } from "./watchdog-fixture.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { toolChildEnv } from "../test-support/test-env.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const at = (/** @type {number} */ t) => iso(t).replace(".000Z", "Z");
const HERE = new URL(".", import.meta.url).pathname;
const up = [{ name: "alpha", state: "running" }];
const base = { now: NOW, bootAt: NOW - 600 * MIN, hubDown: null, projects: up, stillDownMin: 15 };
const last = { lastTick: iso(NOW - 5 * MIN) };

describe("step: what opens an incident", () => {
  it("a boot after the last tick, a gap over three intervals, a down hub, a dispatcher down", () => {
    const cases = [
      { bootAt: NOW - 2 * MIN },
      { record: { lastTick: iso(NOW - 16 * MIN) } },
      { hubDown: NOW - 3 * MIN },
      { projects: [{ name: "alpha", state: "down", since: null }] },
    ];
    for (const c of cases) {
      const s = step({ ...base, record: last, ...c });
      // The reboot and the gap are over by this tick: opened and closed at once, with a report.
      expect(s.record.incident ?? s.report).toBeTruthy();
    }
    const reboot = step({ ...base, record: last, bootAt: NOW - 2 * MIN });
    expect(reboot.closed).toBe(true);
    expect(reboot.record.incident?.things["this machine"]).toEqual({
      down: at(NOW - 5 * MIN),
      back: at(NOW - 2 * MIN),
    });
  });

  it("a clean stop, a capped dispatcher, or a short gap opens none", () => {
    for (const projects of [[{ name: "alpha", state: "stopped" }], [{ name: "alpha", state: "capped" }]]) {
      const s = step({ ...base, record: last, projects });
      expect(s).toMatchObject({ report: null, ask: null, closed: false });
      expect(s.record.incident).toBeUndefined();
    }
    expect(step({ ...base, record: { lastTick: iso(NOW - 14 * MIN) } }).record.incident).toBeUndefined();
  });
});

describe("step: one report, one ask", () => {
  it("everything back: one report naming each with its times, then the record closes", () => {
    const down = [
      { name: "alpha", state: "down", since: NOW - 4 * MIN },
      { name: "beta", state: "capped" },
    ];
    let s = step({ ...base, record: last, hubDown: NOW - 6 * MIN, projects: down });
    expect(s.report).toBeNull();
    // Both sources clear their since once back: the incident kept the first sighting's.
    s = step({ ...base, now: NOW + 5 * MIN, record: s.record, projects: [down[0], down[1]] });
    expect(s.report).toBeNull();
    const close = step({
      ...base,
      now: NOW + 10 * MIN,
      record: s.record,
      projects: [{ name: "alpha", state: "running" }, down[1]],
    });
    expect(close.closed).toBe(true);
    const things = close.record.incident.things;
    expect(things["the hub"]).toEqual({
      down: at(NOW - 6 * MIN),
      back: at(NOW + 5 * MIN),
    });
    expect(things["alpha's dispatcher"]).toEqual({
      down: at(NOW - 4 * MIN),
      back: at(NOW + 10 * MIN),
    });
    expect(close.report).toContain("alpha's dispatcher");
    expect(close.report).toContain("beta's dispatcher"); // named only
    // The tick drops the incident once its report is filed; the next closing tick files nothing.
    const again = step({ ...base, now: NOW + 15 * MIN, record: { lastTick: close.record.lastTick } });
    expect(again).toMatchObject({ report: null, ask: null, closed: false });
  });

  it("past 15 min with a project down: one ask; later ticks none; a short incident none", () => {
    const down = [{ name: "alpha", state: "down", since: null, failed: ["test Postgres: no answer"] }];
    let s = step({ ...base, record: last, projects: down });
    expect(s.ask).toBeNull();
    s = step({ ...base, now: NOW + 14 * MIN, record: s.record, projects: down });
    expect(s.ask).toBeNull();
    s = step({ ...base, now: NOW + 15 * MIN, record: s.record, projects: down });
    expect(s.ask).toContain("alpha's dispatcher");
    expect(s.ask).toContain("test Postgres: no answer");
    s = step({ ...base, now: NOW + 20 * MIN, record: s.record, projects: down });
    expect(s.ask).toBeNull();

    let short = step({ ...base, record: last, projects: down });
    short = step({ ...base, now: NOW + 10 * MIN, record: short.record });
    expect(short).toMatchObject({ ask: null, closed: true });
    // A capped dispatcher is its own ask's: none from the incident.
    let capped = step({ ...base, record: last, hubDown: NOW });
    capped = step({
      ...base,
      now: NOW + 20 * MIN,
      record: capped.record,
      projects: [{ name: "alpha", state: "capped" }],
    });
    expect(capped.ask).toBeNull();
  });
});

describe("quiet", () => {
  it("is on while an incident is open, or a reboot or gap is about to open one", () => {
    const opts = { now: NOW, bootAt: NOW - 600 * MIN };
    expect(quietFor(last, opts)).toBe(false);
    expect(quietFor({}, opts)).toBe(false);
    expect(
      quietFor({ ...last, incident: { start: iso(NOW), cause: "x", things: {}, asked: false } }, opts),
    ).toBe(true);
    expect(quietFor(last, { ...opts, bootAt: NOW - MIN })).toBe(true);
    expect(quietFor({ lastTick: iso(NOW - 20 * MIN) }, opts)).toBe(true);
  });

  it("the watchdog's recover runs with RISA_RECOVER_REPORT=off while the record is open", () => {
    const root = testTempDir("incident-watchdog");
    const main = join(root, "main");
    const loops = join(main, ".loops");
    mkdirSync(join(loops, ".sessions"), { recursive: true });
    writeFileSync(join(loops, ".dispatch.lock"), `${DEAD_PID}\n`);
    const bin = join(root, "bin");
    mkdirSync(bin);
    const log = join(root, "recover.log");
    writeFileSync(join(bin, "recover"), `#!/bin/sh\necho "report=\${RISA_RECOVER_REPORT:-on}" >> "${log}"\n`);
    writeFileSync(join(bin, "docker"), "#!/bin/sh\nexit 1\n");
    for (const f of ["recover", "docker"]) chmodSync(join(bin, f), 0o755);
    writeFileSync(join(root, "clock"), String(NOW / 1000));
    const home = join(root, "home");
    mkdirSync(join(home, ".risa"), { recursive: true });
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work: true }] }));
    const record = {
      lastTick: iso(NOW - 5 * MIN),
      incident: { start: iso(NOW - 5 * MIN), cause: "the hub is down", things: {}, asked: false },
    };
    writeFileSync(join(home, ".risa", "incident.json"), JSON.stringify(record));
    const env = toolChildEnv({
      PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: home,
      TMPDIR: process.env.TMPDIR ?? "",
      RISA_RECOVER_BIN: join(bin, "recover"),
      RISA_CLOCK_FILE: join(root, "clock"),
      RISA_BOOT_TIME: String(NOW / 1000 - 3600),
      RISA_FREE_GB: "50",
      RISA_SESSIONS_DIR: join(loops, ".sessions"),
      RISA_USAGE_DIR: join(loops, ".usage"),
      RISA_LEASE_ROOT: join(loops, ".lease"),
      RISA_LANDING_DIR: join(loops, ".landing"),
      RISA_HUB_URL: "",
      RISA_STATE_TENDER: "off",
      RISA_COURIER: "off",
      RISA_MACHINE_CONFIG: machine,
    });
    const run = () =>
      runGroup(process.execPath, [join(HERE, "watchdog.ts"), "--main", main], { encoding: "utf8", env });
    const again = (/** @type {boolean} */ work) => {
      writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work }] }));
      writeFileSync(join(home, ".risa", "incident.json"), JSON.stringify({ lastTick: iso(NOW - 5 * MIN) }));
      writeFileSync(join(loops, ".dispatch.lock"), `${DEAD_PID}\n`);
      writeFileSync(join(loops, ".watchdog.json"), "{}");
      run();
    };
    run();
    // No record open yet, but a working repo's dispatcher down is an incident cause the leader's
    // tick opens after this recover: its recover leaves the dispatcher to the incident's report
    // and reports anything else (recover.sh's own test). A repo off on this machine opens no
    // incident, so its recover reports.
    again(true);
    again(false);
    expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual([
      "report=off",
      "report=dispatcher",
      "report=on",
    ]);

    // The dispatcher-only path closes cleanly: recover brings it back (a live lock), so the
    // watchdog's own incident clears and the leader's tick (this repo leads: its job, in a temp
    // LaunchAgents folder, runs this release) finds nothing to open or report.
    const agents = join(root, "agents");
    mkdirSync(agents);
    writeFileSync(
      join(main, "risa.json"),
      JSON.stringify({ ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), name: "alpha" }),
    );
    writeFileSync(
      join(agents, "com.alpha.prd-watchdog.plist"),
      plist({ main, path: "/usr/bin", tool: TOOL }),
    );
    Object.assign(env, {
      RISA_HOST_AUTOSTART: "launchd",
      RISA_LAUNCH_AGENTS_DIR: agents,
      RISA_LAUNCHCTL: "/bin/false",
    });
    writeFileSync(
      join(bin, "recover"),
      `#!/bin/sh\necho "report=\${RISA_RECOVER_REPORT:-on}" >> "${log}"\necho ${process.pid} > "${join(loops, ".dispatch.lock")}"\n`,
    );
    writeFileSync(log, "");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work: true }] }));
    writeFileSync(join(home, ".risa", "incident.json"), JSON.stringify({ lastTick: iso(NOW - 5 * MIN) }));
    writeFileSync(join(loops, ".dispatch.lock"), `${DEAD_PID}\n`);
    writeFileSync(join(loops, ".watchdog.json"), "{}");
    const out = run();
    expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual(["report=dispatcher"]);
    expect(out.stdout).toMatch(/recover succeeded/);
    expect(out.stdout).not.toMatch(/incident: (opened|closed|still down)/);
    expect(JSON.parse(readFileSync(join(loops, ".watchdog.json"), "utf8")).incident ?? null).toBeNull();
    // The leader ticked (its lastTick moved) and left no incident open.
    expect(readRecord({ HOME: home })).toEqual({ lastTick: at(NOW) });
  });
});

describe("tick", () => {
  it("a filed report drops the incident; a failed filing keeps it for the next tick", async () => {
    const root = testTempDir("incident-tick");
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [] }));
    const env = { ...process.env, HOME: join(root, "home"), RISA_HUB_URL: "", RISA_MACHINE_CONFIG: machine };
    const open = {
      start: at(NOW - 5 * MIN),
      cause: "the hub is down",
      things: { "the hub": { down: at(NOW - 5 * MIN), back: null } },
      asked: false,
    };
    mkdirSync(join(root, "home", ".risa"), { recursive: true });
    writeFileSync(
      join(root, "home", ".risa", "incident.json"),
      JSON.stringify({ lastTick: at(NOW - 5 * MIN), incident: open }),
    );
    const calls = [];
    const filer = (status) => (cmd, args) => (
      calls.push(args),
      { status, out: status === 0 ? "a7\n" : "no" }
    );
    await tick({ main: root, env, run: filer(1), now: NOW, bootAt: null });
    expect(readRecord(env).incident).toBeTruthy();
    await tick({ main: root, env, run: filer(0), now: NOW + 5 * MIN, bootAt: null });
    expect(readRecord(env)).toEqual({ lastTick: at(NOW + 5 * MIN) });
    expect(calls.map((a) => a.includes("--report"))).toEqual([true, true]);
  });
});
