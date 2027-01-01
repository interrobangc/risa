// lease-run.sh (`risa lease run`): a load script under a check lease, with the free
// cores exported and its workers killed with it (RISA-1485). A throwaway lease root.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readLoadGate } from "./queueing/door.ts";
import { noted } from "./shared/noted-run.ts";
import { scaledWait } from "./test-support/test-limits.mjs";
import { alive, runGroup, spawnGroup, testTempDir } from "./test-support/test-temp.mjs";
import { lineWith } from "./test-support/line-with.ts";

const RUN_SH = new URL("./lease-run.sh", import.meta.url).pathname;
/** The load per core under which a load run may be stood in for: the light load gate's. */
const { light, cores } = readLoadGate({});
const LIGHT_PER_CORE = light / cores;
const LEASE_SH = new URL("./lease.sh", import.meta.url).pathname;
const FRONT = new URL("./commands/cli.ts", import.meta.url).pathname;

const envFor = (root) => {
  const env = { ...process.env, RISA_LEASE_ROOT: join(root, "leases"), RISA_LEASE_POLL: "0.2" };
  for (const k of Object.keys(env))
    if (
      /^RISA_(CHECK_SLOTS|LEASES|LEASE_PRIORITY|LEASE_EXPECT|LEASE_RUN|FREE_CORES)$/.test(k) ||
      /_WAIT$/.test(k)
    )
      delete env[k];
  return env;
};
const checkLeases = (root) => {
  const d = join(root, "leases", "check");
  return existsSync(d) ? readdirSync(d).filter((n) => /^\d+$/.test(n)) : [];
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms`);
    await sleep(50);
  }
};

// Running and not a zombie: a killed worker may wait a moment for init to reap it.
const running = (pid) => {
  const stat = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  return stat !== "" && !stat.startsWith("Z");
};

const SLOW = { timeout: scaledWait(30_000) };

describe("risa lease run", SLOW, () => {
  it("runs the script under a check lease with the free cores, then releases it", () => {
    const root = testTempDir("lease-run-");
    const out = join(root, "seen");
    const script = `ls "$RISA_LEASE_ROOT/check" > "${out}"; echo "cores=$RISA_FREE_CORES" >> "${out}"; cat "$RISA_LEASE_ROOT"/check/*/name >> "${out}"; exit 7`;
    const r = runGroup(
      process.execPath,
      [FRONT, "lease", "run", "--expect", "90", "--label", "stress", "--", "bash", "-c", script],
      {
        env: envFor(root),
      },
    );
    expect(r.status).toBe(7);
    const seen = readFileSync(out, "utf8");
    expect(seen).toMatch(/^1$/m);
    expect(seen).toMatch(/^check=stress$/m);
    expect(seen).toMatch(/^expect=90$/m);
    const cores = Number(/^cores=(\d+)$/m.exec(seen)?.[1]);
    expect(cores).toBeGreaterThanOrEqual(1);
    expect(cores).toBeLessThanOrEqual(availableParallelism());
    expect(checkLeases(root)).toEqual([]);
  });

  it("gives a killed command's exit as its number, its lease let go", () => {
    const root = testTempDir("lease-run-");
    const r = runGroup("bash", [RUN_SH, "run", "--", "bash", "-c", "kill -KILL $$"], { env: envFor(root) });
    expect([r.status, checkLeases(root)]).toEqual([137, []]);
  });

  it("--in-group ends what its command left in a group of its own, by the signal it died on", () => {
    const root = testTempDir("lease-run-");
    const ours = join(root, "ours");
    const cmd = noted([
      "bash",
      "-c",
      `sleep 600 & echo $! > "${ours}"; (sleep 0.3; kill -QUIT $$) & exec sleep 60`,
    ]);
    const r = runGroup("bash", [RUN_SH, "run", "--in-group", "--", ...cmd], { env: envFor(root) });
    expect(r.signal).toBe("SIGQUIT");
    expect(running(Number(readFileSync(ours, "utf8")))).toBe(false);
    expect(checkLeases(root)).toEqual([]);
  });

  it("--in-group leaves its caller's other workers alone, one orphaned meanwhile too", () => {
    const root = testTempDir("lease-run-");
    const pids = join(root, "pids");
    // The command runs until the first worker's parent has gone, so that one is orphaned while it does.
    const at = (/** @type {string} */ f) => join(root, f);
    writeFileSync(
      at("cmd"),
      `touch "${at("on")}"; while kill -0 $(cat "${at("parent")}") 2>/dev/null; do sleep 0.05; done\n`,
    );
    const cmd = [RUN_SH, "run", "--in-group", "--", ...noted(["bash", at("cmd")])].map((w) => `'${w}'`);
    const orphans = `sleep 600 & echo $! >> "${pids}"; until [ -e "${at("on")}" ]; do sleep 0.05; done`;
    const script = `( ${orphans} ) & echo $! > "${at("parent")}"; sleep 601 & echo $! >> "${pids}"; bash ${cmd.join(" ")}; for p in $(cat "${pids}"); do kill "$p" && echo kept; done`;
    const r = runGroup("bash", ["-c", script], { env: envFor(root), encoding: "utf8" });
    expect(r.stdout, r.stderr).toBe("kept\nkept\n");
  });

  it("run directly, stops cleanly and releases its lease, with leases on and off", () => {
    const root = testTempDir("lease-run-direct-");
    for (const leases of ["off", "on"]) {
      const env = { ...envFor(root), ...(leases === "off" ? { RISA_LEASES: "off" } : {}) };
      const r = runGroup("bash", [RUN_SH, "run", "--", "true"], { env, encoding: "utf8" });
      expect(r.stderr).not.toContain("not found");
      expect(r.status).toBe(0);
      expect(checkLeases(root)).toEqual([]);
    }
  });

  it("starts its command only once the load is under the ceiling, its words kept off stdout; one borrowing a lease at once (RISA-6305)", async () => {
    const root = testTempDir("lease-run-load-");
    const load = join(root, "load");
    const ran = join(root, "ran");
    // Seconds that stand still: a wait inside one second is a wait all the same (RISA-6337).
    const bin = join(root, "bin");
    mkdirSync(bin);
    const now = Math.floor(Date.now() / 1000);
    writeFileSync(
      join(bin, "date"),
      `#!/bin/bash\n[[ "$*" == +%s ]] && echo ${now} || exec /bin/date "$@"\n`,
      { mode: 0o755 },
    );
    // By rename: the run polls it, and a write in place empties it first (RISA-6322).
    const loads = (text) => {
      writeFileSync(`${load}.new`, text);
      renameSync(`${load}.new`, load);
    };
    const env = {
      ...envFor(root),
      PATH: `${bin}:${process.env.PATH}`,
      RISA_LOAD_GATE: "",
      RISA_LOAD_FILE: load,
      RISA_LOAD_WAIT: "600",
      RISA_LOAD_POLL: "0.2",
    };
    loads("9000 8000 7000\n");
    const borrowed = runGroup("bash", [RUN_SH, "run", "--borrow", "--", "echo", "at once"], {
      env,
      encoding: "utf8",
    });
    expect(borrowed.stdout, borrowed.stderr).toBe("at once\n");
    const child = spawnGroup(
      "bash",
      [RUN_SH, "run", "--", "bash", "-c", `touch "${ran}"; echo ran $RISA_FREE_CORES`],
      {
        env,
        stdio: ["ignore", "pipe", "pipe"],
        limit: 90,
      },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const exit = new Promise((r) => child.once("close", r));
    await until(() => /\b8000\b/.test(err), 20_000);
    await sleep(600);
    expect(existsSync(ran)).toBe(false);
    // Its slot is taken meanwhile, so no other check starts on it.
    expect(checkLeases(root)).toHaveLength(1);
    loads("0.5 1 1\n");
    expect(await exit, err).toBe(0);
    // The free cores are those of the load it started at.
    expect(out).toBe(`ran ${Math.max(1, cores - 1)}\n`);
    expect(checkLeases(root)).toEqual([]);
  });

  it("kills the workers the script leaves behind when it ends", async () => {
    const root = testTempDir("lease-run-");
    const pidFile = join(root, "worker");
    const r = runGroup(
      "bash",
      [RUN_SH, "run", "--", "bash", "-c", `sleep 300 >/dev/null 2>&1 & echo $! > "${pidFile}"; exit 0`],
      {
        env: envFor(root),
      },
    );
    expect(r.status).toBe(0);
    const worker = Number(readFileSync(pidFile, "utf8"));
    await until(() => !alive(worker));
    expect(checkLeases(root)).toEqual([]);
  });

  it("kills the script's children, even one ignoring TERM, before it releases the lease when stopped", async () => {
    const root = testTempDir("lease-run-");
    const pidFile = join(root, "workers");
    const stubborn = `bash -c "trap '' TERM; sleep 300" & echo $! >> "${pidFile}"`;
    const script = `for i in 1 2; do sleep 300 & echo $! >> "${pidFile}"; done; ${stubborn}; wait`;
    const child = spawnGroup("bash", [RUN_SH, "run", "--", "bash", "-c", script], {
      env: { ...envFor(root), RISA_LEASE_KILL_WAIT: "1" },
      stdio: "ignore",
      limit: 60,
    });
    const exit = new Promise((r) => child.once("exit", (code, signal) => r(code ?? signal)));
    await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim().split("\n").length === 3);
    expect(checkLeases(root)).toHaveLength(1);
    const workers = readFileSync(pidFile, "utf8").trim().split("\n").map(Number);
    // What still ran when the lease was first seen gone.
    let atRelease;
    const watch = setInterval(() => {
      if (!atRelease && checkLeases(root).length === 0) atRelease = workers.filter(running);
    }, 20);
    child.kill("SIGTERM");
    try {
      expect(await exit).toBe(143);
    } finally {
      clearInterval(watch);
    }
    expect(atRelease ?? []).toEqual([]);
    expect(workers.filter(running)).toEqual([]);
    expect(checkLeases(root)).toEqual([]);
  });
});

// RISA-2611: two `lease run --expect 900` measures once held both check leases for half an hour.
describe("load runs and the shared check slots", SLOW, () => {
  // begin(root, name, slots, args, env) → a process that writes <name>.on once its lease is held
  // and ends when <name>.go exists or its root is gone; args: the lease command before the `--`.
  const begin = (root, name, slots, args, extra = {}) => {
    const at = join(root, name);
    const p = { err: "", on: () => existsSync(`${at}.on`), end: () => writeFileSync(`${at}.go`, "") };
    const script = `: > "${at}.on"; until [[ -e "${at}.go" || ! -d "${root}" ]]; do sleep 0.05; done`;
    const child = spawnGroup("bash", [...args, "--label", name, "--", "bash", "-c", script], {
      env: { ...envFor(root), RISA_CHECK_SLOTS: String(slots), RISA_MACHINE_CONFIG: "", ...extra },
      stdio: ["ignore", "ignore", "pipe"],
      limit: 60,
    });
    child.stderr.on("data", (d) => (p.err += d));
    p.exit = new Promise((r) => child.once("exit", (code, signal) => r(code ?? signal)));
    return p;
  };
  const load = (root, name, slots, extra) =>
    begin(root, name, slots, [RUN_SH, "run", "--expect", "900"], extra);
  const check = (root, name, slots, extra) => begin(root, name, slots, [LEASE_SH, "run", "check"], extra);
  const soon = (cond) => until(cond, scaledWait(10_000));

  it("leave one of two slots to a check queued after a waiting load run, which runs once the first ends", async () => {
    const root = testTempDir("lease-run-loads-");
    const one = load(root, "one", 2);
    await soon(one.on);
    const two = load(root, "two", 2);
    await soon(() => two.err.includes("this load run waits"));
    const slice = check(root, "slice", 2);
    await soon(slice.on);
    expect(two.on()).toBe(false);
    one.end();
    await soon(two.on); // the slice check still holds the other slot
    two.end();
    slice.end();
    expect(await Promise.all([one, two, slice].map((p) => p.exit))).toEqual([0, 0, 0]);
    expect(checkLeases(root)).toEqual([]);
  });

  it("take the only slot when one is configured", async () => {
    const root = testTempDir("lease-run-loads-");
    const one = load(root, "one", 1);
    await soon(one.on);
    one.end();
    expect(await one.exit).toBe(0);
  });

  // RISA-3923: one load run left every check the other slot, two of them waiting 14 minutes for it.
  describe("with the load over half the cores", () => {
    const CORES = 8;
    const at = (l) => ({ RISA_LEASE_CORES: String(CORES), RISA_LEASE_LOAD: `${l}.00`, RISA_LOAD_BUSY: "" });
    const LIGHT = at(LIGHT_PER_CORE * CORES - 1);
    const OVER = at(LIGHT_PER_CORE * CORES + 1);
    const STANDS_IN = /check slot 3, standing in\b/;
    const queued = (p) => soon(() => p.err.includes("Expected wait"));
    const endAll = async (...all) => {
      for (const p of all) p.end();
      expect(await Promise.all(all.map((p) => p.exit))).toEqual(all.map(() => 0));
    };

    it("one check stands in for the load run; a second check and a second load run wait", async () => {
      const root = testTempDir("lease-run-standin-");
      const one = load(root, "one", 2, LIGHT);
      await soon(one.on);
      const held = check(root, "held", 2, LIGHT);
      await soon(held.on);
      // Both look at the one stand-in at once: only one may take it.
      const racers = [check(root, "a", 2, LIGHT), check(root, "b", 2, LIGHT)];
      await soon(() => racers.some((p) => p.on()));
      const [first, second] = racers[0].on() ? racers : [...racers].reverse();
      expect(first.err).toMatch(STANDS_IN);
      await queued(second);
      const two = load(root, "two", 2, LIGHT);
      await queued(two);
      await sleep(600); // some polls
      expect([second.on(), two.on()]).toEqual([false, false]);
      first.end();
      await soon(second.on); // the stand-in goes to the next check, not to the load run
      expect(second.err).toMatch(STANDS_IN);
      expect(two.on()).toBe(false);
      await endAll(one, held, first, second, two);
      expect(checkLeases(root)).toEqual([]);
    });

    it("a check waits with no load run among the holders, or with the load over the light limit", async () => {
      const root = testTempDir("lease-run-standin-");
      const none = [check(root, "c1", 2, LIGHT), check(root, "c2", 2, LIGHT)];
      await soon(() => none.every((p) => p.on()));
      const third = check(root, "c3", 2, LIGHT);
      const busy = testTempDir("lease-run-standin-");
      const one = load(busy, "one", 2, OVER);
      await soon(one.on);
      const held = check(busy, "held", 2, OVER);
      await soon(held.on);
      const over = check(busy, "over", 2, OVER);
      await Promise.all([queued(third), queued(over)]);
      await sleep(600); // some polls
      expect([third.on(), over.on()]).toEqual([false, false]);
      await endAll(...none, third, one, held, over);
    });

    it("the wait estimate counts an open stand-in", async () => {
      const root = testTempDir("lease-run-standin-");
      const long = { ...LIGHT, RISA_LEASE_EXPECT: "600" };
      const one = load(root, "one", 2, long);
      await soon(one.on);
      const held = check(root, "held", 2, long);
      await soon(held.on);
      // Reads the load as over the limit, so it stays queued ahead of the next with the stand-in open.
      const ahead = check(root, "ahead", 2, { ...OVER, RISA_LEASE_EXPECT: "200" });
      await queued(ahead);
      const next = check(root, "next", 2, long);
      await queued(next);
      // The one ahead takes the open stand-in for its 200 s, slowed a little by the load; the holders have 600.
      expect(next.err).toMatch(/Expected wait: about 3m\d\ds/);
      await endAll(one, held, ahead, next);
    });
  });

  // RISA-3893: a load run killed while it claimed left .load-run, and the next one tried for it past its --wait.
  describe("with the mutex a killed load run left", () => {
    // left(ageSecs, pid) → a lease root whose .load-run is that old, recording pid if given.
    const left = (ageSecs, pid) => {
      const root = testTempDir("lease-run-left-");
      const mutex = join(root, "leases", "check", ".load-run");
      mkdirSync(mutex, { recursive: true });
      if (pid) writeFileSync(join(mutex, String(pid)), "");
      const at = Date.now() / 1000 - ageSecs;
      utimesSync(mutex, at, at);
      return root;
    };
    const run = (root, wait) =>
      runGroup("bash", [RUN_SH, "run", "--wait", String(wait), "--", "true"], {
        env: { ...envFor(root), RISA_CHECK_SLOTS: "2", RISA_MACHINE_CONFIG: "" },
        encoding: "utf8",
      });
    const inKind = (root, ...at) => {
      const d = join(root, "leases", "check", ...at);
      return existsSync(d) ? readdirSync(d) : [];
    };

    it("gives up at its own limit, leaving no mark, mutex or lease of its own", () => {
      const root = left(0);
      const r = run(root, 1);
      expect(r.status).toBe(75);
      expect(r.stderr).toEqual(lineWith(/^Gave up\b.*\block\b/));
      expect(inKind(root).filter((n) => n !== ".waiting")).toEqual([".load-run"]);
      expect(inKind(root, ".waiting")).toEqual([]);
      expect(inKind(root, ".load-run")).toEqual([]);
    });

    it("runs within its limit once the mutex is stale, and drops it", () => {
      const root = left(29);
      expect(run(root, 20).status).toBe(0);
      expect(inKind(root)).not.toContain(".load-run");
      expect(checkLeases(root)).toEqual([]);
    });

    it("takes over at once one whose recorded process is gone", () => {
      const gone = runGroup("bash", ["-c", "echo $$"], { encoding: "utf8" }).stdout.trim();
      const root = left(0, gone);
      expect(run(root, 15).status).toBe(0);
      expect(inKind(root)).not.toContain(".load-run");
    });
  });
});
