// The machine move (machine-move.ts): when the link moves, the step against a temp releases
// folder and link, the machine-wide lock and state, and the lock's takeover race. Fictional
// versions; never this machine's link, releases folder or hub.
import { existsSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkLease } from "./check-lease-fixture.ts";
import { machineBusy } from "./machine-busy.ts";
import { LOCK_STALE_MS, moveDue, moveStep, readMoveState, runMove, takeMoveLock } from "./machine-move.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const HOUR = 3_600_000;
const T0 = 1_900_000_000_000; // a fictional "now", in ms
const REL = "/home/fict/.risa/releases";

describe("moveDue", () => {
  const base = {
    newest: "4.2.0",
    link: `${REL}/v4.1.0/bin/risa`,
    linked: "4.1.0",
    releases: REL,
    busy: null,
    lock: null,
    state: null,
    now: T0,
  };

  it("moves a release link below the newest", () => {
    expect(moveDue(base)).toEqual({ version: "4.2.0", failed: false });
  });

  it("skips a link outside the releases folder, one at or above the newest, and no release", () => {
    expect(moveDue({ ...base, link: "/home/fict/git/risa/bin/risa" })).toHaveProperty("skip");
    expect(moveDue({ ...base, link: `${REL}-old/v4.1.0/bin/risa` })).toHaveProperty("skip");
    expect(moveDue({ ...base, linked: "4.2.0" })).toHaveProperty("skip");
    expect(moveDue({ ...base, linked: "4.3.0" })).toHaveProperty("skip");
    expect(moveDue({ ...base, newest: null })).toHaveProperty("skip");
  });

  it("skips a busy machine: a check holder, a landing process", () => {
    const holder = machineBusy({ holders: () => [checkLease()], procs: () => [] });
    const landing = machineBusy({ holders: () => [], procs: () => ["4343 bash loops/land.sh slice/x/1"] });
    expect(holder).toBeTruthy();
    expect(landing).toBeTruthy();
    expect(moveDue({ ...base, busy: holder })).toHaveProperty("skip");
    expect(moveDue({ ...base, busy: landing })).toHaveProperty("skip");
  });

  it("skips a fresh lock, takes a stale one", () => {
    expect(moveDue({ ...base, lock: 60_000 })).toHaveProperty("skip");
    expect(moveDue({ ...base, lock: LOCK_STALE_MS + 1 })).toEqual({ version: "4.2.0", failed: false });
  });

  it("skips a retry under an hour; past it counts a failure, a put-off try none", () => {
    const state = { version: "4.2.0", attempts: 1, at: T0 - HOUR / 2, failures: 0 };
    expect(moveDue({ ...base, state })).toHaveProperty("skip");
    expect(moveDue({ ...base, state: { ...state, at: T0 - HOUR } })).toEqual({
      version: "4.2.0",
      failed: true,
    });
    expect(moveDue({ ...base, state: { ...state, putOff: true } })).toEqual({
      version: "4.2.0",
      failed: false,
    });
    expect(moveDue({ ...base, state: { ...state, version: "4.1.5" } })).toEqual({
      version: "4.2.0",
      failed: false,
    });
  });
});

/** A temp releases folder with v4.1.0 installed and a link to it; the env naming them. */
function machine() {
  const dir = testTempDir("move-");
  const releases = join(dir, "releases");
  const old = join(releases, "v4.1.0");
  mkdirSync(join(old, "bin"), { recursive: true });
  writeFileSync(join(old, "bin", "risa"), "#!/bin/sh\n");
  writeFileSync(join(old, "package.json"), JSON.stringify({ name: "risa", version: "4.1.0" }));
  mkdirSync(join(dir, "bin"));
  const link = join(dir, "bin", "risa");
  symlinkSync(join(old, "bin", "risa"), link);
  const env = {
    ...process.env,
    RISA_BIN_LINK: link,
    RISA_RELEASES_DIR: releases,
    RISA_MACHINE_CONFIG: "",
    RISA_MOVE: "",
  };
  return { dir, releases, link, env };
}

const hubWith = (/** @type {string} */ version) => () => [
  { project: "risa", version, commit: "f1c7", items: [] },
  { project: "fict-shop", version: "9.0.0", commit: "a1b2", items: [] },
];

/** A step's options: an idle machine, the hub at v4.2.0, jobs and signals recorded. */
function opts(env, extra = {}) {
  const jobs = [];
  const signals = [];
  const lines = [];
  return {
    jobs,
    signals,
    lines,
    o: {
      env,
      out: (l) => lines.push(l),
      list: hubWith("4.2.0"),
      busy: () => null,
      start: (job) => jobs.push(job),
      signal: (s) => void signals.push(s),
      now: T0,
      ...extra,
    },
  };
}

describe("moveStep", () => {
  it("starts one job running install <x>, leaving the lock for it; a second call starts none", () => {
    const m = machine();
    const { jobs, o } = opts(m.env);
    expect(moveStep({ main: m.dir }, o)).toBe("4.2.0");
    expect(moveStep({ main: m.dir }, o)).toBe(null);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].label).toBe("move-v4.2.0");
    expect(jobs[0].cmd.slice(-5, -3)).toEqual(["run", expect.stringMatching(/releases$/)]);
    expect(jobs[0].cmd.at(-3)).toBe("4.2.0");
    expect(existsSync(join(m.releases, ".moving"))).toBe(true);
    expect(readMoveState(m.releases)).toMatchObject({ version: "4.2.0", attempts: 1, failures: 0 });
  });

  it("drops RISA_NO_LINK and RISA_NO_PIN from the job's environment", () => {
    const m = machine();
    const { jobs, o } = opts({ ...m.env, RISA_NO_LINK: "1", RISA_NO_PIN: "1" });
    moveStep({ main: m.dir }, o);
    expect(jobs[0].env.RISA_NO_LINK).toBeUndefined();
    expect(jobs[0].env.RISA_NO_PIN).toBeUndefined();
  });

  it("leaves a development checkout's link and a busy machine alone", () => {
    const m = machine();
    const { jobs, o } = opts(m.env, { busy: () => "a check runs: fict" });
    expect(moveStep({ main: m.dir }, o)).toBe(null);
    const dev = join(m.dir, "dev", "bin");
    mkdirSync(dev, { recursive: true });
    writeFileSync(join(dev, "risa"), "#!/bin/sh\n");
    const { o: o2 } = opts({ ...m.env, RISA_BIN_LINK: join(dev, "risa") });
    expect(moveStep({ main: m.dir }, { ...o2, start: (j) => jobs.push(j) })).toBe(null);
    expect(jobs).toHaveLength(0);
  });

  it("two dispatchers share one state: a failing install counts once an hour, the third signals once", () => {
    const m = machine();
    // The fake job fails at once: the link stays behind and the job frees the lock.
    const failing = (job) => runMove({ ...jobArgs(job), install: () => 1 });
    const a = opts(m.env, { start: failing });
    const b = opts(m.env, { start: failing, signal: a.o.signal });
    const failures = [];
    for (let h = 0; h <= 4; h++) {
      for (const d of [a, b])
        moveStep({ main: join(m.dir, d === a ? "a" : "b") }, { ...d.o, now: T0 + h * HOUR });
      failures.push(readMoveState(m.releases)?.failures);
    }
    expect(failures).toEqual([0, 1, 2, 3, 4]);
    expect(readMoveState(m.releases)?.attempts).toBe(5);
    expect(a.signals).toHaveLength(1);
    expect(a.signals[0].key).toBe("move-v4.2.0");
    expect(existsSync(join(m.releases, ".moving"))).toBe(false);
  });

  it("the job's exit 75 frees the lock and counts no failure", () => {
    const m = machine();
    const busyJob = (job) => expect(runMove({ ...jobArgs(job), install: () => 75 })).toBe(75);
    const { o } = opts(m.env, { start: busyJob });
    moveStep({ main: m.dir }, o);
    expect(existsSync(join(m.releases, ".moving"))).toBe(false);
    moveStep({ main: m.dir }, { ...o, now: T0 + 2 * HOUR });
    expect(readMoveState(m.releases)).toMatchObject({ attempts: 2, failures: 0 });
  });

  it("a down hub logs one line and starts nothing", () => {
    const m = machine();
    const { jobs, lines, o } = opts(m.env, {
      list: () => {
        throw new Error("hub down");
      },
    });
    expect(moveStep({ main: m.dir }, o)).toBe(null);
    expect(jobs).toHaveLength(0);
    expect(lines).toHaveLength(1);
  });

  it("reports a machine config followOff can't read, and moves anyway", () => {
    const m = machine();
    const config = join(m.dir, "machine.json");
    writeFileSync(config, "{ fictional");
    const { o } = opts({ ...m.env, RISA_MACHINE_CONFIG: config });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(moveStep({ main: m.dir }, o)).toBe("4.2.0");
      expect(error).toHaveBeenCalledWith(expect.stringContaining("machine-move: "));
    } finally {
      error.mockRestore();
    }
  });

  it('"followReleases": false in the machine config, or RISA_MOVE=off, starts nothing', () => {
    const m = machine();
    const config = join(m.dir, "machine.json");
    writeFileSync(config, JSON.stringify({ repos: [], followReleases: false }));
    const { jobs, o } = opts({ ...m.env, RISA_MACHINE_CONFIG: config });
    expect(moveStep({ main: m.dir }, o)).toBe(null);
    expect(moveStep({ main: m.dir }, { ...o, env: { ...m.env, RISA_MOVE: "off" } })).toBe(null);
    expect(jobs).toHaveLength(0);
  });
});

/** The releases folder, version and token a started job's command carries. */
const jobArgs = (/** @type {{ cmd: string[] }} */ job) => {
  const [releases, version, token, risa] = job.cmd.slice(-4);
  return { releases, version, token, risa };
};

describe("takeMoveLock", () => {
  it("a forced takeover race: one racer holds the lock", () => {
    const m = machine();
    const lock = join(m.releases, ".moving");
    mkdirSync(lock);
    writeFileSync(join(lock, "owner"), "dead-mover");
    const old = (Date.now() - LOCK_STALE_MS - 60_000) / 1000;
    utimesSync(lock, old, old);
    let second = /** @type {string | null} */ (null);
    const first = takeMoveLock(m.releases, {
      afterStaleCheck: () => {
        second = takeMoveLock(m.releases);
      },
    });
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(readFileSync(join(lock, "owner"), "utf8")).toBe(first ?? second);
    expect(existsSync(join(m.releases, ".moving.takeover"))).toBe(false);
  });
});
