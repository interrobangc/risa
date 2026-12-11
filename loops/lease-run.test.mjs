// lease-run.sh (`risa lease run`): a load script under a check lease, with the free
// cores exported and its workers killed with it (RISA-1485). A throwaway lease root.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { alive, runGroup, spawnGroup, testTempDir } from "./test-support/test-temp.mjs";

const RUN_SH = new URL("./lease-run.sh", import.meta.url).pathname;
const FRONT = new URL("./commands/cli.ts", import.meta.url).pathname;

const envFor = (root) => {
  const env = { ...process.env, RISA_LEASE_ROOT: join(root, "leases"), RISA_LEASE_POLL: "0.2" };
  for (const k of Object.keys(env))
    if (/^RISA_(CHECK_SLOTS|LEASES|LEASE_PRIORITY|LEASE_EXPECT|FREE_CORES)$/.test(k) || /_WAIT$/.test(k))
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

const SLOW = { timeout: 30_000 };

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

  // RISA-2254: lease.sh sources only lib.sh's top, so the stop's pid_tree must sit there too.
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
