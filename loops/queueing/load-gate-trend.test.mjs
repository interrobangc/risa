// ./load-gate.sh's load_gate_wait trend rule (RISA_LOAD_TREND, RISA-3314): a wait ends once a
// trend window shows the load isn't falling, or sooner once four polls in a row show it
// rising (RISA-2714) or two show the 1-minute load under the limit, and keeps waiting while
// the load falls. It comes from RISA_LOAD_FILE (load-gate.ts's stand-in), rewritten on each
// poll by the wait's own tick; `date` and `sleep` are shell functions on a fake clock, so a
// 600 s wait takes no wall time. The cases share one TMPDIR of the file's own, where lib.sh
// caches its config dump: a fresh one per case started Node for it each time (RISA-4594).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const LIB = new URL("../shared/lib.sh", import.meta.url).pathname;
// It sources ./load-gate.sh, and adds check_gate, a check's use of it.
const GATE = new URL("../testing/check-gate.sh", import.meta.url).pathname;
const CACHE = tempDir("load-trend-cache");
afterAll(() => removeTemp(CACHE));

/**
 * Run load_gate_wait with the 5-minute load NEXT(i) on poll i (1-minute: ONE(i); null: none);
 * from poll UNREAD on (when given), the file holds no load. ENV adds to the wait's env.
 * With START, check_gate runs instead, a check of LANE whose gate read START as it
 * started (check-run.sh's RISA_CHECK_GATE_START; the leases' folder is added), its state in STATE. SETUP runs in the
 * SHELL once they are sourced.
 */
function wait(next, one, { unread, env: more = {}, start, lane = "light", setup = "", shell = "bash" } = {}) {
  const dir = testTempDir("load-trend");
  const file = join(dir, "load");
  const state = join(dir, "state");
  mkdirSync(state);
  const leases = more.RISA_LEASE_ROOT ?? join(dir, "leases");
  const gate =
    start === undefined
      ? {}
      : {
          RISA_CHECK_GATE: lane,
          RISA_CHECK_GATE_START: start && `${start} ${leases}`,
          RISA_CHECK_STATE: state,
        };
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("RISA_")));
  const loads = one ? `$(( ${one("$i")} )) $(( ${next("$i")} )) 1` : `$(( ${next("$i")} ))`;
  const script = `
    source "${LIB}"
    source "${GATE}"
    clock=1000 i=0
    start_over_told() { echo "told: $*"; }
    date() { echo "$clock"; }
    sleep() { clock=$((clock + $1)); }
    load() { ${unread ? `if ((i >= ${unread})); then echo "not a load" > "$RISA_LOAD_FILE"; return; fi;` : ""} echo "${loads}" > "$RISA_LOAD_FILE"; }
    tick() { i=$((i + 1)); load; }
    load
    ${setup}
    ${start === undefined ? `load_wait_tick=tick load_gate_wait "the check's tests"` : "check_gate"}
    echo "waited=$load_waited gated=$load_gated end=$load_end"
  `;
  const r = runGroup(shell, ["-c", script], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...env,
      TMPDIR: CACHE,
      RISA_LOAD_FILE: file,
      RISA_LOAD_BUSY: "30",
      RISA_LEASE_ROOT: leases,
      ...gate,
      ...more,
    },
  });
  expect(r.status).toBe(0);
  const [, waited, gated, end] = r.stdout.match(/waited=(\d+) gated=(\S*) end=(.*)/) ?? [];
  const read = (name) =>
    existsSync(join(state, name)) ? readFileSync(join(state, name), "utf8").trim() : "";
  return {
    out: r.stdout,
    err: r.stderr,
    waited: Number(waited),
    gated,
    end,
    on: read("load-on"),
    notes: read("notes"),
  };
}

// RISA-6117: over the ceiling a check waits, one on a slot another freed too, and a rising load doesn't end it.
describe("the load's ceiling", () => {
  const over = "busy 90 30 10 60";
  // A check's own tick stands where the wait's is: here it moves the loads on.
  const held = (next, one, more) => wait(next, one, { setup: "check_gate_beat() { tick; }", ...more });
  it("holds a check that queued for its slot while the load is over it, rising or not", () => {
    // 90, 100, 110, 120, then under 60.
    const r = held(
      (i) => `${i} < 4 ? 90 + 10 * ${i} : 50`,
      (i) => `${i} < 4 ? 95 + 10 * ${i} : 40`,
      {
        start: over,
        lane: "ceiling",
      },
    );
    expect(r).toMatchObject({ waited: 60, gated: "", end: "50 40 0", on: "the 5-minute load 90, over 60" });
  });

  // macOS's own bash (3.2) takes a character past ASCII for part of the variable's name before it.
  it("waits in a UTF-8 locale too, unset variables refused, on the machine's own bash (RISA-6284)", () => {
    const r = held(
      (i) => `${i} < 1 ? 90 : 50`,
      (i) => `${i} < 1 ? 95 : 40`,
      {
        ...{ start: over, lane: "ceiling", shell: "/bin/bash" },
        env: { LC_ALL: "en_US.UTF-8" },
        setup: "set -u; check_gate_beat() { tick; }",
      },
    );
    expect(r.waited).toBe(15);
    // A machine without that locale says so on stderr too.
    expect(r.err).not.toContain("unbound");
  });

  it("holds that check for nothing under it, busy as the load is", () => {
    expect(
      held(
        () => "59",
        () => "70",
        { start: "busy 59 30 10 60", lane: "ceiling" },
      ).waited,
    ).toBe(0);
  });

  it("holds a check whose load climbed over it since its start, which then waits no more", () => {
    const r = held(
      (i) => `${i} < 2 ? 90 : 45`,
      (i) => `${i} < 2 ? 95 : 44`,
      { start: "ok 9 30 10 60" },
    );
    expect(r.waited).toBe(30);
    expect(r.out).not.toContain("over 30");
  });

  it("goes on through a dip of the 1-minute load, and ends at RISA_LOAD_WAIT whatever the load", () => {
    expect(
      held(
        () => "90",
        () => "20",
        { start: over },
      ).waited,
    ).toBe(600);
    const r = held(
      () => "90",
      () => "95",
      { start: over, env: { RISA_LOAD_WAIT: "120" } },
    );
    expect(r.waited).toBe(120);
    expect(r.out).toContain("starting the check's tests anyway");
    // Told where it is seen, not in the check's log alone.
    expect(r.out).toContain("told: check the 5-minute load was 90, over 60, after 120s");
  });

  it("holds a check the ordinary wait let go on a rising load, for as long again, both told as one wait", () => {
    // Under the ceiling at first, over it at the fourth poll, where the ordinary wait ends; down from the eighth.
    const r = held(
      (i) => `${i} < 8 ? 48 + 10 * ${i} : 50`,
      (i) => `${i} < 8 ? 53 + 10 * ${i} : 40`,
      { start: "busy 48 30 10 60" },
    );
    expect(r.out).toContain("The load is rising");
    expect(r.waited).toBe(120);
    expect(r.on).toBe("the 5-minute load 48, over 30");
  });

  it("holds a small check too, and none with the gate off", () => {
    expect(
      held(
        () => "90",
        () => "95",
        { start: "ok 90 30 10 60" },
      ).waited,
    ).toBe(600);
    expect(
      held(
        () => "90",
        () => "95",
        { start: over, env: { RISA_LOAD_GATE: "off" } },
      ).waited,
    ).toBe(0);
  });

  it("waits on through an unread load, and says that it was unread at the end", () => {
    const r = held(
      () => "90",
      () => "95",
      { start: over, unread: 2, env: { RISA_LOAD_WAIT: "90" } },
    );
    expect(r.waited).toBe(90);
    expect(r.end).toMatch(/^unread /);
    expect(r.out).toMatch(/told: check the load couldn't be read .*last read, .* 90 \(the most is 60\)/);
  });

  it("waits once with a limit of 0, in the ceiling's turn alone", () => {
    const r = held(
      () => "90",
      () => "95",
      { start: over, env: { RISA_LOAD_WAIT: "0" } },
    );
    expect(r.waited).toBe(0);
    expect(r.gated).toBe("trend");
    expect(r.out.match(/told:/g)).toHaveLength(1);
    expect(r.out).not.toContain("over 30");
  });

  it("says so when no turn can be taken, and starts", () => {
    const at = testTempDir("load-turn-none");
    writeFileSync(join(at, "file"), "");
    const env = { RISA_LEASE_ROOT: join(at, "file"), RISA_LOAD_WAIT: "15" };
    const r = held(
      () => "90",
      () => "95",
      { start: over, env },
    );
    expect(r.waited).toBe(15);
    expect(r.err).toContain("no turn could be taken");
    expect(r.err.match(/no place could be kept/g)).toHaveLength(1);
  });
});

// Held together, they would raise the load again by starting together.
describe("the turns of those that waited over the ceiling", () => {
  /** NAMES' waits over it, on one machine, their loads down at 1015; when each started, in order. */
  const starts = (names, { max = 600, down = true } = {}) => {
    const root = testTempDir("load-turns");
    return names.map((name) => {
      const r = wait(
        (i) => (down ? `${i} < 1 ? 90 : 45` : "90"),
        (i) => (down ? `${i} < 1 ? 95 : 44` : "95"),
        {
          start: "busy 90 30 10 60",
          // Each run's clock starts anew, so an earlier turn's mark stays for the next run.
          setup: "check_gate_beat() { tick; }; rmdir() { :; }",
          env: { RISA_LEASE_ROOT: join(root, "leases"), RISA_LOAD_WAIT: String(max) },
        },
      );
      expect(r.out, name).toContain("starting the check's tests");
      return r.waited;
    });
  };

  it("come one in each half minute once the load is down", () => {
    const at = starts(["a", "b", "c", "d"]);
    const turns = at.map((s) => Math.floor((1000 + s) / 30));
    expect(new Set(turns).size).toBe(4);
    expect(Math.max(...at)).toBeLessThan(15 + 4 * 30);
  });

  /** A wait of a check whose limit is 60 s, beside another waiter whose place, NAME, reads PLACE until poll UNTIL. */
  const beside = (name, place, { until = 0, down = true } = {}) => {
    const root = testTempDir("load-place");
    const turns = join(root, ".load-turns");
    mkdirSync(turns);
    const file = join(turns, name);
    writeFileSync(file, `1000 ${place}\n`);
    const r = wait(
      (i) => (down ? `${i} < 1 ? 90 : 45` : "90"),
      (i) => (down ? `${i} < 1 ? 95 : 44` : "95"),
      {
        start: "busy 90 30 10 60",
        setup: `check_gate_beat() { tick; ((i >= ${until})) || echo "$clock ${place}" > "${file}"; }`,
        env: { RISA_LEASE_ROOT: root, RISA_LOAD_WAIT: "60" },
      },
    );
    return { waited: r.waited, left: existsSync(file) };
  };
  const older = "w000000000900-1-1";
  const later = "w000000001001-1-1";

  it("go to the oldest first: a later one waits while an older one does, and not for one that began after it", () => {
    // The older one is there up to 1150, its last beat, and counts for two minutes more.
    expect(beside(older, 5000, { until: 11 }).waited).toBeGreaterThan(150);
    expect(beside(later, 5000, { until: 11 })).toEqual({ waited: 15, left: true });
  });

  it("pass over a waiter that was killed, two minutes after its last word, and drop its place", () => {
    expect(beside(older, 5000)).toEqual({ waited: 135, left: false });
  });

  it("at the limit wait only for an older one that is past its own", () => {
    expect(beside(older, 5000, { until: 11, down: false }).waited).toBe(60);
    expect(beside(older, 1000, { until: 11, down: false }).waited).toBeGreaterThan(150);
  });

  it("come one in each half minute at the limit too, however many wait", () => {
    const at = starts(
      Array.from({ length: 13 }, (_, i) => `${i}`),
      { max: 60, down: false },
    );
    expect(new Set(at.map((s) => Math.floor((1000 + s) / 30))).size).toBe(13);
  });
});

describe("load_gate_wait's trend rule", () => {
  it("ends a wait on a load rising from its first reading after four polls, well inside the window (RISA-2714)", () => {
    // 5-minute load 48, 58, 68, …; the 1-minute load above it.
    const r = wait(
      (i) => `48 + 10 * ${i}`,
      (i) => `53 + 10 * ${i}`,
    );
    expect(r.gated).toBe("trend");
    expect(r.waited).toBe(45);
    expect(r.out).toContain(
      "The load is rising (5-minute load 78, 1-minute 83, on 4 polls in a row; over 30)",
    );
    // The loads at its end and the polls it counted, logged for a later look (RISA-3935).
    expect(r.end).toBe("78 83 4");
    expect(r.out).toContain("At its end: 5-minute load 78, 1-minute 83; 4 rising polls in a row.");
  });

  it("with no 1-minute load, a rising load ends the wait at the trend window", () => {
    const r = wait((i) => `48 + 10 * ${i}`, null);
    expect(r.gated).toBe("trend");
    expect(r.waited).toBe(150);
    expect(r.end).toBe("148 unread 0");
    expect(r.out).toContain("isn't falling");
  });

  it("starts on a 1-minute load under the limit, not waiting for the lagging 5-minute one (RISA-2714)", () => {
    // 5-minute load 64, 63, …, over 30 for 34 polls; the 1-minute one 60, 45, 30, 15, but for a burst.
    const falling = (burst) =>
      wait(
        (i) => `64 - ${i}`,
        (i) => `${i} == ${burst} ? 60 : ${i} < 4 ? 60 - 15 * ${i} : 15`,
      );
    const r = falling(-1);
    expect(r).toMatchObject({ waited: 45, gated: "", end: "61 15 0" });
    expect(r.out).toContain("The 1-minute load is down to 15, not over 30 on 2 polls in a row");
    // One low reading before a burst isn't enough: two in a row after it are.
    expect(falling(3).waited).toBe(75);
  });

  it("keeps waiting while the load falls, through a spike of the 1-minute load, until it is under the limit", () => {
    // 5-minute load 100, 95, …, 30 at poll 14; the 1-minute load just under it but on poll 3.
    const r = wait(
      (i) => `100 - 5 * ${i}`,
      (i) => `${i} == 3 ? 400 : 99 - 5 * ${i}`,
    );
    expect(r.gated).toBe("");
    expect(r.waited).toBe(210);
    expect(r.out).toContain("The load dropped to 30 ");
    expect(r.end).toBe("30 29 0");
    expect(r.out).toContain("At its end: 5-minute load 30, 1-minute 29; 0 rising polls in a row.");
  });

  it("keeps waiting on a falling 5-minute load whatever the 1-minute one lags at", () => {
    // Work that just ended: the 1-minute load still over the 5-minute one, which already
    // falls; under it from poll 8, before the window is judged.
    const r = wait(
      (i) => `100 - 5 * ${i}`,
      (i) => `${i} < 8 ? 110 - 5 * ${i} : 99 - 5 * ${i}`,
    );
    expect(r.gated).toBe("");
    expect(r.waited).toBe(210);
  });

  it("logs a 5-minute load unread at a wait's end as unread, and waits as long (RISA-3935)", () => {
    // Busy and falling, then no load in the file from poll 2 until the bounded wait gives up.
    const r = wait(
      (i) => `100 - ${i}`,
      (i) => `90 - ${i}`,
      { unread: 2, env: { RISA_LOAD_WAIT: "60" } },
    );
    expect(r.gated).toBe("");
    expect(r.waited).toBe(60);
    expect(r.out).toContain("Gave up waiting for the load after 60s (still 99, over 30)");
    expect(r.end).toBe("unread unread 0");
  });

  it("starts Node once in a 600 s wait, and no other program on its polls (RISA-4594)", () => {
    // Only a counting `node` is on the PATH: any other program a poll starts is an error on stderr.
    const bin = testTempDir("load-trend-bin");
    const log = join(bin, "starts");
    const node = join(bin, "node");
    writeFileSync(node, `#!/bin/sh\necho start >> "${log}"\nexec "${process.execPath}" "$@"\n`);
    chmodSync(node, 0o755);
    const r = wait(
      (i) => `1000 - ${i}`,
      (i) => `900 - ${i}`,
      { setup: `PATH="${bin}"` },
    );
    expect(r.waited).toBe(600);
    expect(r.err).toBe("");
    expect(readFileSync(log, "utf8")).toBe("start\n");
  });

  it("reads this machine's own loads with no RISA_LOAD_FILE (RISA-4594)", () => {
    const r = wait(
      () => "10",
      () => "9",
      { setup: `RISA_LOAD_FILE="" load_read; echo "own=$load_five/$load_one"` },
    );
    expect(r.out).toMatch(/^own=\d+(\.\d+)?\/\d+(\.\d+)?$/m);
  });

  it("logs nothing when the load was never busy", () => {
    const r = wait(
      () => "10",
      () => "9",
    );
    expect(r).toMatchObject({ waited: 0, gated: "", end: "" });
  });
});

describe("check_gate and the load as the check started (RISA-2714)", () => {
  // 5-minute load 48, 58, 68, …, the 1-minute load above it: over 30 by the gate.
  const rising = [(i) => `48 + 10 * ${i}`, (i) => `53 + 10 * ${i}`];

  it("starts the tests without a load wait when the load read under the limit as the check started", () => {
    // tick isn't set for check_gate: a wait would poll the same load until RISA_LOAD_WAIT.
    const r = wait(...rising, { start: "ok 10.5 30 16" });
    expect(r).toMatchObject({ waited: 0, gated: "", end: "", on: "" });
    expect(r.out).not.toMatch(/machine is busy/);
    // Said, and into the notes a slice check prints.
    expect(r.notes).toContain("The 5-minute load is 48, over 30, but read 10.5 (ok) as the check started");
  });

  it("waits as the trend rule says when the load was over the limit as the check started, naming what it waited on", () => {
    const r = wait(...rising, { start: "busy 40 30 16" });
    // No tick: the load holds at 48, the 1-minute one 53 over it, so four rising polls end it.
    expect(r).toMatchObject({ waited: 45, gated: "trend", end: "48 53 4" });
    expect(r.on).toBe("the 5-minute load 48, over 30");
    expect(r.notes).toBe("");
  });

  // A load held over the limit, no 1-minute load and no trend window to end the wait in time:
  // only the wait's bound ends it.
  const held = () => "48";
  const busy = { start: "busy 48 30 16" };
  const untrended = { RISA_LOAD_TREND: "100000" };

  it("bounds a slice check's wait by its own expected seconds, 240 s, under RISA_LOAD_WAIT's 600 (RISA-4087)", () => {
    const r = wait(held, null, { ...busy, env: { ...untrended, RISA_LOAD_CHECK_EXPECT: "240" } });
    expect(r.waited).toBe(240);
    expect(r.out).toContain("Gave up waiting for the load after 240s");
  });

  it("still holds a check back for RISA_LOAD_WAIT when its expected seconds are longer", () => {
    const r = wait(held, null, {
      ...busy,
      env: { ...untrended, RISA_LOAD_WAIT: "300", RISA_LOAD_CHECK_EXPECT: "400" },
    });
    expect(r.waited).toBe(300);
  });

  it("bounds the wait of a check holding its lease by one trend window, logged as the trend's (RISA-3314)", () => {
    // check-hook.sh drops RISA_LEASE_HELD for its tests and keeps it in lease_held.
    for (const name of ["RISA_LEASE_HELD", "lease_held"]) {
      const env = { RISA_LOAD_TREND: "90", RISA_LOAD_CHECK_EXPECT: "240", [name]: "check 1 4242" };
      const r = wait(held, null, { ...busy, env });
      expect(r).toMatchObject({ waited: 90, gated: "trend" });
      expect(r.out).toContain("waiting up to 90s");
    }
  });
});
