// lease.sh under load: quiet runs, the load gate and the expected wait.
// The set-up they share, and its throwaway lease root: test-support/lease-fixture.ts.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runGroup, spawnGroup } from "./test-support/test-temp.mjs";
import { describe, expect, it } from "vitest";
import { LEASE_SH } from "./checks/lease.ts";
import {
  ROOT_VAR,
  PRIORITY_VAR,
  EXPECT_VAR,
  root,
  env,
  children,
  start,
  until,
  holdLine,
  hold,
  SLOW,
  GIVE_UP,
  holdAll,
  useLeaseFixture,
} from "./test-support/lease-fixture.ts";

useLeaseFixture();

// RISA-4065: a timing pass polled 3 h for a 1-minute load of 4 while other loops' checks
// kept the load up. A quiet run holds new check takes off until the load falls (stubbed
// here by a file the test rewrites as held checks end), or its ceiling passes.
describe("a quiet run gets a quiet machine (RISA-4065)", SLOW, () => {
  const RUN_SH = new URL("./lease-run.sh", import.meta.url).pathname;
  // quiet(name, extra, args, then) → `lease run --quiet ARGS` whose command writes the load
  // it ran at, then runs THEN (a shell line).
  const quiet = (name, extra, args = [], then = ":") => {
    const seen = join(root, `${name}.seen`);
    const child = spawnGroup(
      "bash",
      [
        RUN_SH,
        "run",
        "--quiet",
        ...args,
        "--label",
        name,
        "--",
        "bash",
        "-c",
        `echo "$RISA_QUIET_LOAD $RISA_QUIET" > "${seen}"; ${then}`,
      ],
      { env: { ...env, ...extra }, stdio: ["ignore", "ignore", "pipe"] },
    );
    children.push(child);
    const p = { err: "", seen: () => (existsSync(seen) ? readFileSync(seen, "utf8").trim() : null) };
    child.stderr.on("data", (d) => (p.err += d));
    p.exit = new Promise((r) => child.once("exit", (code, signal) => r(code ?? signal)));
    return p;
  };
  // setLoad(file, text) → the stubbed load, changed in one step: a write in place empties the file
  // first, and a quiet run polling just then reads no load and runs at once (RISA-4632).
  const setLoad = (file, text) => {
    writeFileSync(`${file}.new`, text);
    renameSync(`${file}.new`, file);
  };
  // pollLog(name) → env logging each poll's sleep of the lease run given it, and how many so far.
  const pollLog = (name) => {
    const log = join(root, `${name}.polls`);
    writeFileSync(log, "");
    return {
      env: { "BASH_FUNC_sleep%%": `() { echo >> "${log}"; command sleep "$@"; }` },
      count: () => statSync(log).size,
    };
  };
  // looked(...logs) → once each run has made a whole look begun after this call: the first sleep
  // may end a look begun before it, the second ends one begun after.
  const looked = async (...logs) => {
    const from = logs.map((l) => l.count());
    const counts = () => logs.map((l, i) => l.count() - from[i]);
    await until(
      () => counts().every((n) => n >= 2),
      10_000,
      () => `polls since: ${counts()}`,
    );
  };

  it("holds new check takes off while the load is high, runs once it falls, then lets them in", async () => {
    const load = join(root, "quiet-load");
    setLoad(load, "20.00 20.00 20.00\n");
    const extra = {
      [ROOT_VAR]: join(root, "quiet", "leases"),
      RISA_CHECK_SLOTS: "3",
      RISA_LEASE_LOAD_FILE: load,
      RISA_LEASE_CORES: "16",
    };
    const held = await holdAll("check", ["one", "two"], extra);
    const [quietPolls, slicePolls] = [pollLog("quiet"), pollLog("quiet-slice")];
    const q = quiet("quiet", { ...extra, ...quietPolls.env });
    await until(
      () => q.err.includes("waiting for the 1-minute load"),
      10_000,
      () => q.err,
    );
    expect(existsSync(join(extra[ROOT_VAR], "check", "3"))).toBe(true); // the quiet run holds the third slot
    // The load falls within twice the bound (RISA-4073): from here the quiet run holds new takes off.
    setLoad(load, "7.00 18.00 20.00\n");
    const slice = start(["hold", "check", "--label", "slice check"], { ...extra, ...slicePolls.env });
    await until(
      () => slice.err.includes("A quiet run holds new check takes off"),
      10_000,
      () => slice.err,
    );
    // A held check ends and its slot is free, yet the slice check takes none while the load is high.
    held[0].child.stdin.end();
    await held[0].exit;
    setLoad(load, "6.00 18.00 20.00\n");
    await looked(quietPolls, slicePolls);
    expect(holdLine(slice)).toBeNull();
    expect(q.seen()).toBeNull();
    // The other ends: the load falls under the bound (a quarter of 16 cores) and the quiet run runs.
    held[1].child.stdin.end();
    await held[1].exit;
    setLoad(load, "3.50 12.00 20.00\n");
    expect(await q.exit).toBe(0);
    expect(q.seen()).toBe("3.50 1");
    // Its hold ended with it: the slice check takes a slot.
    await until(() => holdLine(slice), 8000);
    slice.child.stdin.end();
    await slice.exit;
  });

  // RISA-4073: a quiet run held every check off for its whole 20-minute ceiling at a load
  // that never neared its bound. Above twice the bound it holds nothing off.
  it("lets a check take a free slot while the load stays well above the quiet run's bound", async () => {
    const load = join(root, "quiet-high-load");
    setLoad(load, "20.00 20.00 20.00\n");
    const extra = {
      [ROOT_VAR]: join(root, "quiet-high", "leases"),
      RISA_CHECK_SLOTS: "3",
      RISA_LEASE_LOAD_FILE: load,
      RISA_LEASE_CORES: "16",
    };
    const held = await holdAll("check", ["one", "two"], extra);
    const q = quiet("high", extra);
    await until(
      () => q.err.includes("waiting for the 1-minute load"),
      10_000,
      () => q.err,
    );
    const slicePolls = pollLog("high-slice");
    const slice = start(["hold", "check", "--label", "slice check"], { ...extra, ...slicePolls.env });
    await looked(slicePolls); // queued, not just starting
    held[0].child.stdin.end();
    await held[0].exit;
    await until(() => holdLine(slice), 8000);
    expect(slice.err).not.toContain("quiet run");
    expect(q.seen()).toBeNull(); // still waiting for its quiet machine, holding its slot
    slice.child.stdin.end();
    await slice.exit;
  });

  // RISA-4067: two quiet runs at once each waited behind the other's mark to their ceiling.
  it("lets two quiet runs at once run one after the other", async () => {
    const load = join(root, "quiet-two-load");
    const order = join(root, "quiet-two-order");
    setLoad(load, "20.00 20.00 20.00\n");
    const extra = {
      [ROOT_VAR]: join(root, "quiet-two", "leases"),
      RISA_CHECK_SLOTS: "1",
      RISA_CHECK_SHORT_SLOTS: "0",
      RISA_CHECK_WAIT: "15",
      RISA_LEASE_LOAD_FILE: load,
      RISA_LEASE_CORES: "16",
    };
    const one = await hold("check", "one", extra);
    const step = (name) => `echo "start ${name}" >> "${order}"; sleep 0.3; echo "end ${name}" >> "${order}"`;
    const runs = ["a", "b"].map((name) => quiet(`two-${name}`, extra, [], step(name)));
    // Both marked and queued before either takes: the case that waited.
    await until(
      () => runs.every((q) => q.err.includes("(up to")),
      10_000,
      () => runs.map((q) => q.err).join("\n--\n"),
    );
    expect(readdirSync(join(extra[ROOT_VAR], "check", ".quiet"))).toHaveLength(2);
    setLoad(load, "1.00 1.00 1.00\n");
    one.child.stdin.end();
    await one.exit;
    expect(await Promise.all(runs.map((q) => q.exit))).toEqual([0, 0]);
    const lines = readFileSync(order, "utf8").trim().split("\n");
    expect(lines.map((l) => l.split(" ")[0])).toEqual(["start", "end", "start", "end"]);
    expect(lines[0].split(" ")[1]).toBe(lines[1].split(" ")[1]);
  });

  // RISA-4068: with a landing's check queued, the hold went unread, and a short check took
  // the short slot past the waiting quiet run.
  it("keeps a short check off the short slot while a quiet run waits behind a landing", async () => {
    const load = join(root, "quiet-landing-load");
    setLoad(load, "6.00 6.00 6.00\n"); // within the quiet run's near bound: its hold stands
    const extra = {
      [ROOT_VAR]: join(root, "quiet-landing", "leases"),
      RISA_CHECK_SLOTS: "1",
      RISA_LEASE_LOAD_FILE: load,
      RISA_LEASE_CORES: "16",
    };
    await hold("check", "one", extra);
    const landing = start(["hold", "check", "--label", "landing"], { ...extra, [PRIORITY_VAR]: "1" });
    await until(
      () => landing.err.includes("as a landing's check"),
      10_000,
      () => landing.err,
    );
    const q = quiet("landing-quiet", extra, ["--expect", "600"]);
    await until(
      () => q.err.includes("(up to"),
      10_000,
      () => q.err,
    );
    const shortPolls = pollLog("landing-short");
    const short = start(["hold", "check", "--label", "short"], {
      ...extra,
      ...shortPolls.env,
      RISA_LEASE_EXPECT: "10",
    });
    await until(
      () => holdLine(short) || short.err.includes("A quiet run holds new check takes off"),
      10_000,
      () => short.err,
    );
    await looked(shortPolls);
    expect(holdLine(short)).toBeNull();
  });

  it("runs past its ceiling anyway and records the load it ran at", async () => {
    const load = join(root, "quiet-busy-load");
    setLoad(load, "40.00 40.00 40.00\n");
    const q = quiet("busy", {
      [ROOT_VAR]: join(root, "quiet-busy", "leases"),
      RISA_LEASE_LOAD_FILE: load,
      RISA_LEASE_CORES: "16",
      RISA_LEASE_QUIET_MAX: "1",
    });
    expect(await q.exit).toBe(0);
    expect(q.seen()).toBe("40.00 0");
    expect(q.err).toMatch(/past its ceiling .* at a 1-minute load of 40\.00/);
  });

  // RISA-4614: a quiet run waited its whole 20 minutes at a load of 22-32 on 16 cores while two
  // checks held leases, then ran at 32.19. waitAt(load, extra) → lease-run.sh's own wait at its
  // real ceiling, on a fake clock its sleeps move: LOAD is the 1-minute load (in hundredths) as
  // bash arithmetic on `s`, the seconds waited. Its stdout: those seconds, the load, RISA_QUIET.
  const waitAt = (load, extra) =>
    runGroup(
      "bash",
      [
        "-c",
        `source "$1"; set -euo pipefail
        t0=$(($(date +%s) * 1000)) s=0
        lease_clock() { lease_now_ms=$((t0 + s * 1000)) lease_now=$((t0 / 1000 + s)); }
        sleep() { s=$((s + $1)); }
        lease_loads() { local l=$((${load})); lease_l1=$(lease_run_load "$l") lease_l5=$lease_l1; }
        lease_run_quiet_bounds
        lease_run_quiet_wait "$t0"
        echo "$s $RISA_QUIET_LOAD $RISA_QUIET"`,
        "bash",
        RUN_SH,
      ],
      { env: { ...env, RISA_LEASE_POLL: "5", RISA_LEASE_CORES: "16", ...extra }, encoding: "utf8" },
    );

  it("ends its wait early when the load shows no way to the bound, naming the load and the holders", async () => {
    const extra = { [ROOT_VAR]: join(root, "quiet-noway", "leases") };
    await holdAll("check", ["one", "two"], extra);
    // Swings between 24 and 31, never nearing 4.
    const r = waitAt("s / 60 % 2 ? 2400 : 3100", extra);
    expect(r.status, r.stderr).toBe(0);
    const [waited, load, isQuiet] = r.stdout.trim().split(" ");
    expect(Number(waited)).toBeLessThan(600);
    expect(isQuiet).toBe("0");
    expect(r.stderr).toContain(`running at ${load}`);
    // Listed by slot, and the two took theirs at once: either may come first (RISA-4643).
    expect(r.stderr).toMatch(/Leases held: .*\bone \(pid /);
    expect(r.stderr).toMatch(/Leases held: .*\btwo \(pid /);
    expect(r.stderr).toContain("NOT a quiet timing");
  });

  it("waits on while the load falls to the bound, or its hold stands behind a held lease", async () => {
    const extra = { [ROOT_VAR]: join(root, "quiet-way", "leases") };
    await hold("check", "one", extra);
    // From 30 by 1.50 a minute: at the bound, 4, after 1040 s.
    const falling = waitAt("3000 - s * 5 / 2", extra);
    expect(falling.stdout.trim(), falling.stderr).toBe("1040 4.00 1");
    // Level at 7, within twice the bound, until the held check ends at 900 s.
    const held = waitAt("s < 900 ? 700 : 300", extra);
    expect(held.stdout.trim(), held.stderr).toBe("900 3.00 1");
  });
});

describe("a check that queued for its lease meets no load gate (RISA-2611)", SLOW, () => {
  const CHECK_RUN = new URL("./check-run.sh", import.meta.url).pathname;
  const LIB = new URL("./shared/lib.sh", import.meta.url).pathname;
  // A busy machine: the gate check-run.sh hands its command (lib.sh's check_gate, which
  // check-hook.sh calls after its static step; on here, vitest's config turns it off) waits RISA_LOAD_WAIT.
  const setup = (name) => {
    const at = join(root, name);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "load"), "9 9 9\n");
    return {
      at,
      extra: {
        [ROOT_VAR]: join(at, "leases"),
        RISA_LOAD_FILE: join(at, "load"),
        RISA_LOAD_GATE: "on",
        RISA_LOAD_BUSY: "4",
        RISA_LOAD_WAIT: "1",
        RISA_LOAD_POLL: "0.2",
        RISA_CHECK_POLL: "0.02",
      },
    };
  };
  // A slice check as check runs it: check-run.sh under `lease.sh run check`, its command
  // meeting the gate as check-hook.sh does, then writing its label to ORDER.
  const check = (label, order, extra) =>
    start(
      [
        "run",
        "check",
        "--label",
        label,
        "--",
        CHECK_RUN,
        "slice",
        label,
        "--",
        "bash",
        "-c",
        `source "${LIB}"; check_gate; echo "${label}" >> "${order}"`,
      ],
      extra,
    );
  // A slice check's command output is quiet: check-run.sh's own line names the gate's wait.
  const BUSY = /Waited \S+ for the load/;

  it("pays the gate with a free lease, as before", async () => {
    const { at, extra } = setup("gate-free");
    const lone = check("lone", join(at, "order"), extra);
    expect(await lone.exit).toBe(0);
    expect(lone.out).toMatch(BUSY);
  });

  it("skips it for the queued checks of 6 on 2 leases, the landing's first", async () => {
    const { at, extra } = setup("gate-queued");
    const order = join(at, "order");
    const held = await holdAll("check", ["one", "two"], extra);
    // Each slice's take beats into a state folder of its own at the end of each waiting round.
    const slices = [3, 4, 5].map((n) => {
      const state = join(at, `state-${n}`);
      mkdirSync(state);
      return Object.assign(check(`slice ${n}`, order, { ...extra, RISA_CHECK_STATE: state }), { state });
    });
    await until(() => slices.every((p) => p.err.includes("Expected wait")));
    const land = check("landing", order, { ...extra, [PRIORITY_VAR]: "1" });
    await until(() => land.err.includes("waiting as a landing's check"));
    // A slice's round that began before the landing queued could still claim the freed slot
    // past it (RISA-3332): wait for two beats of each slice, so its next round began after.
    const beat = (p) => {
      const st = statSync(join(p.state, "lease-wait"), { bigint: true, throwIfNoEntry: false });
      return st ? `${st.ino}:${st.mtimeNs}` : "";
    };
    const beats = slices.map((p) => ({ last: beat(p), seen: 0 }));
    await until(() =>
      slices.every((p, i) => {
        const now = beat(p);
        if (now !== beats[i].last) Object.assign(beats[i], { last: now, seen: beats[i].seen + 1 });
        return beats[i].seen >= 2;
      }),
    );
    // One slot freed at a time: two at once let a slice's command start beside the landing's and race its line.
    held[0].child.stdin.end();
    await until(() => existsSync(order) && readFileSync(order, "utf8").length > 0);
    held[1].child.stdin.end();
    const codes = await Promise.all([...slices, land].map((p) => p.exit));
    expect(codes.every((c) => c === 0)).toBe(true);
    for (const p of [...slices, land]) {
      expect(p.out).not.toMatch(BUSY);
      expect(p.out).toMatch(/queued for its lease and took a slot another check freed: no load gate wait/);
    }
    expect(readFileSync(order, "utf8").split("\n")[0]).toBe("landing");
    await Promise.all(held.map((h) => h.exit));
  });
});

describe(
  "under load: the wait counts slowed holders, and a short lease run takes the short slot (RISA-1844, RISA-1842)",
  SLOW,
  () => {
    const LEASE_RUN_SH = new URL("./lease-run.sh", import.meta.url).pathname;

    it("counts a holder past its usual time slowed by the load, and no load gate after its turn", async () => {
      // 4 cores at load 44: usual times count twice, the most; a 5-minute load over 8 would gate a check
      // for RISA_LOAD_WAIT, but a queued one meets no gate (RISA-2611).
      const extra = {
        [ROOT_VAR]: join(root, "load-wait", "leases"),
        RISA_LEASE_LOAD: "44",
        RISA_LEASE_CORES: "4",
        RISA_LOAD_WAIT: "120",
        RISA_LOAD_GATE: "on", // vitest's config turns it off
        RISA_LOAD_BUSY: "",
      };
      const held = await holdAll("check", ["over", "long"], { ...extra, [EXPECT_VAR]: "600" });
      // The first holder, 100 s usual, began 110 s ago: 200 s at this load, so 90 s left, not the 60 s floor.
      const name = join(held[0].path, "name");
      const was = readFileSync(name, "utf8");
      const now = Math.floor(Date.now() / 1000);
      writeFileSync(
        name,
        was.replace(/^expect=.*$/m, "expect=100").replace(/^started=.*$/m, `started=${now - 110}`),
      );
      const waiter = start(["hold", "check", "--label", "waiter"], { ...extra, [EXPECT_VAR]: "600" });
      await until(() => waiter.err.includes("Expected wait"));
      // 90 s left, no load gate after it: about 1m30s (a few seconds may pass).
      expect(waiter.err).toMatch(/over its usual 1m40s, 1m[23]\ds left at this load/);
      expect(waiter.err).toMatch(/Expected wait: about 1m[23]\ds \([^)]*2\.00x[^)]*\)\.\n/);
      for (const h of [...held, waiter]) h.child.stdin.end();
      await Promise.all([...held, waiter].map((h) => h.exit));
    });

    it("slows a usual time by what checks really lose to the load, not by the load over the cores (RISA-3877)", async () => {
      const extra = {
        [ROOT_VAR]: join(root, "load-real", "leases"),
        RISA_SOLO_SLOTS: "1",
        RISA_LEASE_CORES: "16",
        [EXPECT_VAR]: "900",
      };
      const [holder] = await holdAll("solo", ["fresh"], { ...extra, RISA_LEASE_LOAD: "158" });
      const told = async (load) => {
        const w = start(["hold", "solo", "--label", `at-${load}`], { ...extra, RISA_LEASE_LOAD: load });
        await until(() => w.err.includes("Expected wait"));
        w.child.kill("SIGTERM");
        await w.exit;
        return w;
      };
      // Load 158 on 16 cores is 9.87 times them: 900 s counts as 28m12s, where it was told 2h28m.
      const busy = await told("158");
      expect(busy.err).toContain("usual times at 1.88x for the 1-minute load 158.00 on 16 cores");
      expect(waitSecs(busy)).toBeGreaterThan(900);
      expect(waitSecs(busy)).toBeLessThanOrEqual(1692);
      // Under the cores a usual time counts as it is.
      const quiet = await told("12");
      expect(quiet.err).not.toContain("usual times at");
      expect(waitSecs(quiet)).toBeLessThanOrEqual(900);
      holder.child.stdin.end();
      await holder.exit;
    });

    // overrun(name, ago) → one solo lease, 100 s usual, rewritten as begun `ago` s back, no load.
    const overrun = async (name, ago) => {
      const extra = {
        [ROOT_VAR]: join(root, name, "leases"),
        RISA_SOLO_SLOTS: "1",
        RISA_LEASE_LOAD: "0.5",
        RISA_LEASE_CORES: "4",
      };
      const [holder] = await holdAll("solo", ["over"], { ...extra, [EXPECT_VAR]: "100" });
      const file = join(holder.path, "name");
      const now = Math.floor(Date.now() / 1000);
      writeFileSync(file, readFileSync(file, "utf8").replace(/^started=.*$/m, `started=${now - ago}`));
      return { extra, holder };
    };
    const waitSecs = (p) => {
      const [, m, s] = /Expected wait: about (\d+)m(\d+)s/.exec(p.err);
      return Number(m) * 60 + Number(s);
    };

    it("counts a holder long past its usual time as half its run more, never as free (RISA-1824)", async () => {
      const { extra, holder } = await overrun("overrun-long", 700);
      const waiter = start(["hold", "solo", "--label", "waiter"], { ...extra, [EXPECT_VAR]: "60" });
      await until(() => waiter.err.includes("Expected wait"));
      // Run 700 s: about 350 s more, not 0m00s.
      expect(waiter.err).toMatch(/over its usual 1m40s, 5m5\ds left at this load/);
      expect(waitSecs(waiter)).toBeGreaterThanOrEqual(300);
      // A taker behind that waiter waits the waiter's minute after the holder's floor figure.
      const taker = start(["hold", "solo", "--label", "taker"], { ...extra, [EXPECT_VAR]: "60" });
      await until(() => taker.err.includes("Expected wait"));
      expect(taker.err).toMatch(/then 1 waiter\(s\) ahead/);
      expect(waitSecs(taker)).toBeGreaterThanOrEqual(300 + 60);
      for (const h of [holder, waiter, taker]) h.child.stdin.end();
      await Promise.all([holder, waiter, taker].map((h) => h.exit));
    });

    it("counts a holder just past its usual time as at least a minute more (RISA-1824)", async () => {
      const { extra, holder } = await overrun("overrun-short", 105);
      const waiter = start(["hold", "solo", "--label", "waiter"], { ...extra, [EXPECT_VAR]: "60" });
      await until(() => waiter.err.includes("Expected wait"));
      expect(waiter.err).toMatch(/over its usual 1m40s, 1m00s left at this load/);
      expect(waitSecs(waiter)).toBeGreaterThanOrEqual(60);
      for (const h of [holder, waiter]) h.child.stdin.end();
      await Promise.all([holder, waiter].map((h) => h.exit));
    });

    it("gives a lease run --expect 60 the short checks' slot at once past long holders and long waiters", async () => {
      const extra = { [ROOT_VAR]: join(root, "run-short", "leases") };
      const held = await holdAll("check", ["one", "two"], { ...extra, [EXPECT_VAR]: "600" });
      const waiters = ["three", "four"].map((l) =>
        start(["hold", "check", "--label", l], { ...extra, [EXPECT_VAR]: "600" }),
      );
      await until(() => waiters.every((w) => w.err.includes("Expected wait")));
      const r = runGroup(
        "bash",
        [LEASE_RUN_SH, "run", "--expect", "60", "--wait", "5", "--", "sh", "-c", "echo ran"],
        {
          env: { ...env, ...extra },
          encoding: "utf8",
        },
      );
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("ran\n");
      expect(r.stderr).toMatch(/took check lease 3, the short checks' own\./);
      for (const h of [...held, ...waiters]) h.child.stdin.end();
      await Promise.all([...held, ...waiters].map((h) => h.exit));
    });

    it("runs a check of no test files at once with both check leases and the short slot held; one with tests waits (RISA-2939)", async () => {
      const extra = { [ROOT_VAR]: join(root, "no-tests", "leases"), ...GIVE_UP("check") };
      const held = await holdAll("check", ["one", "two"], { ...extra, [EXPECT_VAR]: "600" });
      held.push(await hold("check", "short", { ...extra, [EXPECT_VAR]: "60" }));
      expect(held.map((h) => h.n)).toEqual([1, 2, 3]);
      const runCheck = (more) =>
        runGroup("bash", [LEASE_SH, "run", "check", "--wait", "1", "--", "sh", "-c", "echo ran"], {
          env: { ...env, ...extra, [EXPECT_VAR]: "60", ...more },
          encoding: "utf8",
        });
      const none = runCheck({ RISA_LEASE_NO_TESTS: "1" });
      expect(none.status).toBe(0);
      expect(none.stdout).toBe("ran\n");
      const tests = runCheck({});
      expect(tests.status).toBe(75);
      expect(tests.stdout).toBe("");
      for (const h of held) h.child.stdin.end();
      await Promise.all(held.map((h) => h.exit));
    });
  },
);
