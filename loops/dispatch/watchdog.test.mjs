// The watchdog (dispatch/watchdog.ts): the pure decision and state, and the command
// against a throwaway main checkout with a stub recover and docker. Nothing here
// reads the real .loops, sessions, usage readings or launchd.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { drainDecision, probeAllowed, readDrain } from "./drain-core.mjs";
import {
  backoffMs,
  decide,
  dropIntent,
  keepIntent,
  limitedOf,
  nextState,
  pathsOf,
  signalIntent,
} from "./watchdog.ts";
import { followers, projectOf, readPause, setPause } from "./dispatch-pause.ts";
import { lastResume } from "../sessions/coordinator.mjs";
import { hubCall } from "../store/hub.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, runGroup, tempDir } from "../test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const MIN = 60_000;
const NOW = Date.parse("2026-11-24T12:00:00Z");
const iso = (t) => new Date(t).toISOString();
const DEAD_PID = 99_999_999;

/** A healthy machine: booted yesterday, the dispatcher live, a live session, a watchdog running for a day. */
const facts = (over = {}) => ({
  now: NOW,
  bootAt: NOW - 24 * 60 * MIN,
  stayDown: null,
  downRecord: null,
  dispatcher: { lock: "live", pid: 4242, paused: null },
  intent: false,
  recover: { running: false, pid: null },
  sessions: [{ name: "prd-alpha", kind: "prd", managed: true, started: iso(NOW - 60 * MIN), live: true }],
  usage: { limited: false, why: "under the limits" },
  state: { since: NOW - 24 * 60 * MIN },
  ...over,
});
/** After a reboot five minutes ago: every session dead, the dispatcher's lock left behind. */
const rebooted = (over = {}) =>
  facts({
    bootAt: NOW - 5 * MIN,
    dispatcher: { lock: "stale", pid: DEAD_PID, paused: null },
    sessions: [
      { name: "prd-alpha", kind: "prd", managed: true, started: iso(NOW - 60 * MIN), live: false },
      { name: "plan-beta", kind: "plan", managed: false, started: iso(NOW - 50 * MIN), live: false },
    ],
    ...over,
  });

describe("decide", () => {
  it("recovers after a reboot that follows a down record", () => {
    const d = decide(
      facts({
        bootAt: NOW - 5 * MIN,
        downRecord: { at: iso(NOW - 30 * MIN) },
        dispatcher: { lock: "none", pid: null, paused: null },
        sessions: [],
      }),
    );
    expect(d).toMatchObject({ action: "recover", report: true });
    expect(d.reason).toMatch(/a reboot since pnpm prd down/);
  });

  it("leaves a down record alone until a reboot, whatever else is dead", () => {
    const d = decide(rebooted({ bootAt: NOW - 60 * MIN, downRecord: { at: iso(NOW - 30 * MIN) } }));
    expect(d.action).toBe("nothing");
    expect(d.reason).toMatch(/pnpm prd down at 2026-11-24 11:30Z and no reboot since: left down/);
  });

  it("recovers a crash: the dispatcher's lock with its pid gone, and a hand-opened session gone", () => {
    const d = decide(rebooted());
    expect(d.action).toBe("recover");
    expect(d.reason).toBe(`the dispatcher's pid ${DEAD_PID} is gone; crashed: plan-beta`);
  });

  it("recovers a hand-opened orchestrator that crashed with no reboot", () => {
    const d = decide(
      facts({
        sessions: [
          { name: "prd-gamma", kind: "prd", managed: false, started: iso(NOW - 20 * MIN), live: false },
        ],
      }),
    );
    expect(d).toMatchObject({ action: "recover", reason: "crashed: prd-gamma" });
  });

  it("recovers on a kept dispatcher intent with no dispatcher", () => {
    const d = decide(facts({ intent: true, dispatcher: { lock: "none", pid: null, paused: null } }));
    expect(d).toMatchObject({ action: "recover", reason: "the dispatcher's kept intent to reopen" });
  });

  it("a stray SIGTERM keeps an intent the next tick recovers; a stop request keeps none (RISA-3416)", () => {
    const ended = (intent) =>
      decide(
        facts({
          intent: intent !== null,
          intentWhy: intent?.why ?? null,
          dispatcher: { lock: "none", pid: null, paused: null },
        }),
      );
    const stray = signalIntent("SIGTERM", "", NOW);
    expect(ended(stray).action).toBe("recover");
    expect(ended(stray).reason).toContain("SIGTERM");
    const asked = signalIntent("SIGTERM", "--stop", NOW);
    expect(asked).toBeNull();
    expect(ended(asked)).toMatchObject({ action: "nothing", healthy: true });
    expect(signalIntent("SIGINT", "", NOW)).toBeNull();
    expect(signalIntent("SIGHUP", "", NOW)).not.toBeNull();
  });

  it("a deliberate stop drops an intent an earlier stray signal kept (RISA-3416)", () => {
    const main = tempDir("watchdog-intent-");
    mkdirSync(join(main, ".loops"), { recursive: true });
    const file = pathsOf(main).intent;
    keepIntent(main, signalIntent("SIGTERM", "", NOW));
    expect(existsSync(file)).toBe(true);
    dropIntent(main);
    expect(existsSync(file)).toBe(false);
    dropIntent(main);
  });

  it("leaves a clean dispatch --stop alone, its managed sessions too", () => {
    const d = decide(
      facts({
        dispatcher: { lock: "none", pid: null, paused: null },
        sessions: [
          { name: "prd-alpha", kind: "prd", managed: true, started: iso(NOW - 60 * MIN), live: false },
        ],
      }),
    );
    expect(d).toMatchObject({ action: "nothing", healthy: true });
    expect(d.reason).toBe("all healthy (the dispatcher isn't running)");
  });

  it("ignores ended sessions, other kinds, and records the last recover already saw", () => {
    const d = decide(
      facts({
        state: { since: NOW - 24 * 60 * MIN, lastSuccess: NOW - 30 * MIN },
        sessions: [
          {
            name: "prd-a",
            kind: "prd",
            started: iso(NOW - 90 * MIN),
            ended: iso(NOW - 10 * MIN),
            live: false,
          },
          { name: "backlog", kind: "backlog", started: iso(NOW - 20 * MIN), live: false },
          { name: "hotfix-b", kind: "hotfix", started: iso(NOW - 20 * MIN), live: false },
          { name: "recover", kind: "recovery", started: iso(NOW - 20 * MIN), live: false },
          { name: "plan-old", kind: "plan", started: iso(NOW - 40 * MIN), live: false },
        ],
      }),
    );
    expect(d).toMatchObject({ action: "nothing", healthy: true, reason: "all healthy" });
  });

  it("on its first run, takes older dead records as history", () => {
    const d = decide(
      facts({
        state: {},
        sessions: [{ name: "plan-old", kind: "plan", started: iso(NOW - 40 * MIN), live: false }],
      }),
    );
    expect(d).toMatchObject({ action: "nothing", healthy: true });
  });

  it("does nothing while paused, even after a reboot", () => {
    const d = decide(
      rebooted({ dispatcher: { lock: "stale", pid: DEAD_PID, paused: { why: "profiling" } } }),
    );
    expect(d).toMatchObject({ action: "nothing", reason: "the dispatcher is paused (profiling)" });
  });

  it("does nothing while stay-down, even after a reboot that follows its down record", () => {
    const d = decide(
      rebooted({
        downRecord: { at: iso(NOW - 30 * MIN) },
        stayDown: { at: iso(NOW - 30 * MIN), why: "night off" },
      }),
    );
    expect(d.action).toBe("nothing");
    expect(d.reason).toMatch(/^stay-down: pnpm prd down --stay \(night off\); pnpm prd recover by hand/);
  });

  it("does nothing while a recover runs", () => {
    expect(decide(rebooted({ recover: { running: true, pid: 777 } }))).toMatchObject({
      action: "nothing",
      reason: "a recover is running (pid 777)",
    });
  });

  it("does nothing while the reading says limited", () => {
    const d = decide(rebooted({ usage: { limited: true, why: "the 5-hour limit is at 99%" } }));
    expect(d).toMatchObject({ action: "nothing", reason: "limited: the 5-hour limit is at 99%" });
  });

  it("does nothing when all is healthy", () => {
    expect(decide(facts())).toMatchObject({ action: "nothing", healthy: true, reason: "all healthy" });
  });

  it("recovers a live dispatcher whose last tick is past the stale limit, stopping it first (RISA-1461)", () => {
    const live = (tickAge) => ({ lock: "live", pid: 4242, paused: null, tickAge });
    const d = decide(facts({ dispatcher: live(20 * 60) }));
    expect(d).toMatchObject({
      action: "recover",
      report: true,
      stop: 4242,
      reason: "the dispatcher's pid 4242 is alive but last ticked 20 min ago",
    });
    expect(decide(facts({ dispatcher: live(2 * 60) }))).toMatchObject({
      action: "nothing",
      healthy: true,
      reason: "all healthy",
    });
    expect(decide(facts({ dispatcher: live(null) }))).toMatchObject({ action: "nothing", healthy: true });
    expect(decide(facts()).stop).toBeUndefined(); // no lastTickAt at all
    // Its own limit; and the same back-off as a dead one.
    expect(decide(facts({ dispatcher: { ...live(5 * 60), staleS: 120 } })).action).toBe("recover");
    const failed = { since: NOW - 24 * 60 * MIN, failures: 1, lastAttempt: NOW - 5 * MIN };
    expect(decide(facts({ dispatcher: live(20 * 60), state: failed })).reason).toMatch(
      /^backing off after 1 failed recover, until 2026-11-24 12:05Z \(the dispatcher's pid 4242 is alive but last ticked 20 min ago\)/,
    );
  });

  it("backs off after failures, up to 30 minutes, and reports only the first of an incident", () => {
    expect([1, 2, 3, 4, 9].map((n) => backoffMs(n) / MIN)).toEqual([10, 20, 30, 30, 30]);
    const failed = (failures, agoMin) => ({
      since: NOW - 24 * 60 * MIN,
      failures,
      lastAttempt: NOW - agoMin * MIN,
      incident: { since: NOW - 60 * MIN, reported: true },
    });
    const early = decide(rebooted({ state: failed(1, 5) }));
    expect(early.action).toBe("nothing");
    expect(early.reason).toMatch(
      /^backing off after 1 failed recover, until 2026-11-24 12:05Z \(the dispatcher's/,
    );
    expect(decide(rebooted({ state: failed(1, 10) }))).toMatchObject({ action: "recover", report: false });
    expect(decide(rebooted({ state: failed(5, 29) })).reason).toMatch(
      /after 5 failed recovers, until 2026-11-24 12:01Z/,
    );
    expect(decide(rebooted({ state: failed(5, 30) }))).toMatchObject({ action: "recover", report: false });
  });
});

describe("nextState", () => {
  const rec = { action: "recover", reason: "x", report: true };
  it("counts failures into one reported incident, and a success or a healthy tick ends it", () => {
    let s = nextState({}, rec, 1, NOW);
    expect(s).toEqual({
      since: NOW,
      lastAttempt: NOW,
      failures: 1,
      incident: { since: NOW, reported: true },
    });
    s = nextState(s, { ...rec, report: false }, 1, NOW + 10 * MIN);
    expect(s).toMatchObject({
      failures: 2,
      lastAttempt: NOW + 10 * MIN,
      incident: { since: NOW, reported: true },
    });
    expect(nextState(s, rec, 0, NOW + 30 * MIN)).toMatchObject({
      failures: 0,
      incident: null,
      lastSuccess: NOW + 30 * MIN,
    });
    expect(
      nextState(s, { action: "nothing", reason: "all healthy", healthy: true }, null, NOW),
    ).toMatchObject({
      failures: 0,
      incident: null,
    });
    expect(nextState(s, { action: "nothing", reason: "paused" }, null, NOW)).toMatchObject({ failures: 2 });
  });
  it("takes recover's 75 (another one runs) as neither", () => {
    const s = { since: 1, failures: 1, lastAttempt: 5, incident: { since: 5, reported: true } };
    expect(nextState(s, rec, 75, NOW)).toEqual(s);
  });
});

describe("limitedOf", () => {
  const u = (over) => ({
    known: true,
    fiveHour: null,
    sevenDay: null,
    spend: null,
    overage: false,
    stalled: [],
    resetsAt: null,
    ...over,
  });
  const drainOf = (usage, opts = {}) =>
    drainDecision(usage, { drain: 85, stop: 98, now: NOW, staleMs: 15 * MIN, timeZone: "UTC", ...opts });
  const win = (percent, resetsAt = NOW + 60 * MIN) => ({ percent, resetsAt, at: NOW });

  it("is limited at the stop line, on overage, or with a session stalled, in the drain's words", () => {
    expect(limitedOf(drainOf(u({ fiveHour: win(98.2) })))).toEqual({
      limited: true,
      why: "5h 98.2%, at or over the stop line 98% (until 13:00)",
    });
    expect(limitedOf(drainOf(u({ sevenDay: win(100), overage: true }))).why).toMatch(/^over the plan limit/);
    expect(
      limitedOf(
        drainOf(u({ stalled: [{ session: "prd-a", at: NOW, error: "rate_limit", resetsAt: NOW + MIN }] })),
      ).why,
    ).toMatch(/^stopped on a limit: prd-a/);
  });

  it("isn't limited draining, below the lines, with no reading, or with the watch off", () => {
    expect(limitedOf(drainOf(u({ fiveHour: win(90) }))).limited).toBe(false);
    expect(limitedOf(drainOf(u({ known: false })))).toMatchObject({ limited: false });
    expect(limitedOf(drainOf(u({ fiveHour: win(99) }), { off: true })).limited).toBe(false);
    expect(limitedOf(null)).toEqual({ limited: false, why: "no reading" });
  });

  it("agrees with the drain on every reading: limited exactly when nothing may open a claude (B-786)", () => {
    const stall = { session: "prd-a", at: NOW, error: "limited", resetsAt: NOW + MIN };
    const readings = [
      u({}),
      u({ known: false }),
      u({ fiveHour: win(84) }),
      u({ fiveHour: win(85) }),
      u({ sevenDay: win(97.9) }),
      u({ sevenDay: win(98) }),
      u({ fiveHour: win(100), overage: true }),
      u({ stalled: [stall], resetsAt: NOW + MIN }),
      u({ fiveHour: win(50), stalled: [stall] }),
    ];
    for (const r of readings)
      for (const opts of [{}, { stop: 90, drain: 80 }, { off: true }]) {
        const d = drainOf(r, opts);
        expect(limitedOf(d)).toEqual({ limited: d.state === "limited" && !probeAllowed(d), why: d.why });
        expect(limitedOf(d).limited).toBe(d.state === "limited");
      }
  });
});

describe("pnpm prd watchdog (stub recover)", () => {
  let root, main, loops, env, recoverLog;
  const run = (args = [], extra = {}) =>
    spawnSync(process.execPath, [join(HERE, "watchdog.ts"), "--main", main, ...args], {
      encoding: "utf8",
      env: { ...env, ...extra },
    });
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
        ["HOME", "TMPDIR", "TZ", "RISA_CONFIG"].flatMap((k) =>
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

    clock(5);
    expect(run().stdout).toMatch(/nothing: backing off after 1 failed recover/);
    expect(recovers()).toHaveLength(1);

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

  it("reads the limit as the drain does: its own reason, from the same readings (B-786)", () => {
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
      expect(JSON.parse(run(["--dry-run", "--json"]).stdout)).toMatchObject({
        action: "nothing",
        reason: `limited: ${d.why}`,
      });
      // Off for the drain is off for the watchdog too: the stale lock is acted on.
      const off = run(["--dry-run", "--json"], { RISA_USAGE_WATCH: "off" });
      expect(JSON.parse(off.stdout)).toMatchObject({ action: "recover" });
    } finally {
      rmSync(join(loops, ".usage"), { recursive: true, force: true });
      rmSync(join(loops, ".dispatch.lock"));
    }
  });

  it("a stuck dispatcher: keeps the intent, stops it (TERM, then KILL), then runs recover (RISA-1461)", () => {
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
      expect(JSON.parse(run(["--dry-run", "--json"]).stdout)).toMatchObject({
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

  it("stay-down wins over the stale lock", () => {
    writeFileSync(join(loops, ".dispatch.lock"), `${DEAD_PID}\n`);
    writeFileSync(join(loops, ".stay-down.json"), JSON.stringify({ at: iso(NOW), why: "profiling" }));
    expect(run().stdout).toMatch(/nothing: stay-down: pnpm prd down --stay \(profiling\)/);
    expect(recovers()).toEqual([]);
    rmSync(join(loops, ".stay-down.json"));
    rmSync(join(loops, ".dispatch.lock"));
  });

  describe("the project's pause on the hub (RISA-3491)", () => {
    const AT = iso(NOW - 60 * MIN);
    const PAUSE = { at: AT, why: "release freeze", by: "bo", machine: "pantry" };
    const project = projectOf() ?? "";
    let hubEnv, opts;
    let dropHub = async () => {};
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
        RISA_MACHINE_NAME: "galley",
      };
      opts = {
        hub: (op, args) => hubCall(op, args, { env: { ...process.env, ...hubEnv } }),
        log: () => {},
        dir: join(root, "cache"),
      };
    }, scaledWait(BASE.hookTimeout));
    afterAll(() => dropHub());
    beforeEach(() => {
      clock(0);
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
      run([], hubEnv);
      expect(recovers()).toEqual(["--unattended report=on"]);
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
      expect(r.stdout).toContain("nothing: the dispatcher is paused (release freeze)");
      expect(recovers()).toEqual([]);
      expect(readPause(project, opts)).toMatchObject(PAUSE);
      expect(followers(project, opts)).toEqual([]);
    });
  });

  it("a state file it can't parse leaves a line saying so (RISA-2817)", () => {
    const file = join(loops, ".stay-down.json");
    writeFileSync(file, "{ not json");
    try {
      expect(run().stdout).toMatch(`watchdog.ts: couldn't read ${file}: `);
    } finally {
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
