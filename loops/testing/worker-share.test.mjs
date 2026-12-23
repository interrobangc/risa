// The test workers' share (./worker-share.ts): runs claiming at once keep within the machine's cores.
import { chmodSync, mkdirSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { CLAIM_MAX_MS, LOCK, MIN_WORKERS, claimWorkers, workerBudget, workersInUse } from "./worker-share.ts";

const HERE = import.meta.dirname;

// RISA-2837: five check leases each sized their Vitest pool alone (7 workers on 16 cores), so
// together they ran up to 35 workers and a load near 80; each run now takes its share.
describe("the stale tmp sweep (RISA-3043)", () => {
  it("names a stale tmp it can't remove with its code, is silent for a vanished one and still removes the rest", () => {
    const dir = join(tempDir("risa-workers-"), "workers");
    mkdirSync(dir);
    const old = new Date(Date.now() - 24 * 3600 * 1000);
    const stuck = join(dir, "11.tmp");
    mkdirSync(stuck);
    writeFileSync(join(stuck, "f"), "x");
    chmodSync(stuck, 0o500); // its file can't be unlinked (the code is the platform's)
    utimesSync(stuck, old, old);
    writeFileSync(join(dir, "12.tmp"), "{");
    utimesSync(join(dir, "12.tmp"), old, old);
    const errs = [];
    const spy = vi.spyOn(console, "error").mockImplementation((m) => void errs.push(String(m)));
    try {
      workersInUse(dir, { self: 1 });
    } finally {
      spy.mockRestore();
      chmodSync(stuck, 0o700);
    }
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/11\.tmp: [A-Z]+$/);
    expect(readdirSync(dir)).toEqual(["11.tmp"]);
  });
  it("is silent for a stale tmp that vanished under the sweep (a dangling link: its stat is ENOENT)", () => {
    const dir = join(tempDir("risa-workers-"), "workers");
    mkdirSync(dir);
    symlinkSync(join(dir, "nowhere"), join(dir, "13.tmp"));
    const errs = [];
    const spy = vi.spyOn(console, "error").mockImplementation((m) => void errs.push(String(m)));
    try {
      expect(workersInUse(dir, { self: 1 })).toBe(0);
    } finally {
      spy.mockRestore();
    }
    expect(errs).toEqual([]);
  });
});

describe("claimWorkers", () => {
  const sleeper = () => spawnGroup("sleep", ["60"], { stdio: "ignore", limit: 60 });

  it("keeps the workers of N live runs within the cores less one, each at least 2; a lone run as before", () => {
    const dir = join(tempDir("risa-workers-"), "workers");
    const now = Date.now();
    expect(claimWorkers({ own: 7, cores: 16, dir, pid: sleeper().pid, now }).workers).toBe(7);
    expect(
      claimWorkers({ own: null, cores: 16, dir: join(dir, "x"), pid: sleeper().pid, now }).workers,
    ).toBeNull();
    let total = 7;
    for (let n = 2; n <= 5; n++) {
      const { workers, others } = claimWorkers({ own: 7, cores: 16, dir, pid: sleeper().pid, now });
      expect(others).toBe(total);
      expect(workers).toBeGreaterThanOrEqual(2);
      total += /** @type {number} */ (workers);
      expect(total).toBeLessThanOrEqual(Math.max(15, others + 2));
    }
    expect(total).toBeLessThan(5 * 7);
  });

  it("drops a dead run's workers from the share", async () => {
    const dir = join(tempDir("risa-workers-"), "workers");
    const gone = sleeper();
    claimWorkers({ own: 7, cores: 16, dir, pid: /** @type {number} */ (gone.pid) });
    // Its exit event comes once it is reaped (a blocking wait here would leave it a zombie, alive to kill -0).
    const reaped = new Promise((resolve) => gone.once("exit", resolve));
    gone.stopGroup();
    await reaped;
    expect(claimWorkers({ own: 7, cores: 16, dir, pid: sleeper().pid }).workers).toBe(7);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it("raises a registry it can't read, skips a claim being written and removes an unreadable one", () => {
    const root = tempDir("risa-workers-");
    const file = join(root, "not-a-dir");
    writeFileSync(file, "");
    expect(() => workersInUse(file)).toThrow(/ENOTDIR/);
    expect(workersInUse(join(root, "missing"))).toBe(0);
    const dir = join(root, "workers");
    mkdirSync(dir);
    writeFileSync(join(dir, `${process.ppid}.tmp`), "{");
    writeFileSync(join(dir, String(process.ppid)), "{");
    expect(workersInUse(dir)).toBe(0);
    expect(readdirSync(dir)).toEqual([`${process.ppid}.tmp`]);
  });

  // RISA-2986: runs starting together each read the registry before either wrote, so each saw
  // no others and took the whole share; the lock makes the second read the first's claim.
  it("claims started together see each other: one takes the budget, the rest the floor", () => {
    const root = tempDir("risa-workers-");
    const bound = scaledWait(15_000);
    // Events, not a clock (RISA-4648): each child marks itself ready once its import is done, all
    // claim once the fourth has, and each lives on until all four have claimed. An empty marker
    // file's name is the whole mark, so a poll never reads half of one. Once all are up they meet
    // again without a nap: let go a nap apart, they seldom race, and a lost lock passes.
    const child =
      `import { mkdirSync, readdirSync, writeFileSync } from "node:fs";` +
      `import { claimWorkers } from ${JSON.stringify(join(HERE, "worker-share.ts"))};` +
      `const root = ${JSON.stringify(root)}, until = Date.now() + ${bound};` +
      `const all = (step, nap) => {` +
      `  const marks = root + "/" + step;` +
      `  mkdirSync(marks, { recursive: true });` +
      `  writeFileSync(marks + "/" + process.pid, "");` +
      `  while (readdirSync(marks).length < 4) {` +
      `    if (Date.now() > until) throw new Error("not all four " + step);` +
      `    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, nap);` +
      `  }` +
      `};` +
      `all("ready", 1);` +
      `all("set", 0);` +
      `const r = claimWorkers({ own: null, cores: 16, dir: root + "/workers" });` +
      `all("claimed", 1);` +
      `console.log(JSON.stringify(r));`;
    const one = `node --input-type=module -e '${child}'`;
    const r = runGroup("bash", ["-c", `${one} & ${one} & ${one} & ${one} & wait`], {
      encoding: "utf8",
      limit: bound / 1000 + 3,
    });
    const shares = String(r.stdout)
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l).workers ?? workerBudget(16))
      .sort((a, b) => a - b);
    const fair = [MIN_WORKERS, MIN_WORKERS, MIN_WORKERS, workerBudget(16)];
    expect(shares, String(r.stderr)).toEqual(fair);
  });

  it("breaks a dead holder's lock and sweeps a stale claim temp file, keeping a fresh one", async () => {
    const dir = join(tempDir("risa-workers-"), "workers");
    const gone = sleeper();
    const reaped = new Promise((resolve) => gone.once("exit", resolve));
    gone.stopGroup();
    await reaped;
    mkdirSync(join(dir, LOCK), { recursive: true });
    writeFileSync(join(dir, LOCK, "owner"), JSON.stringify({ pid: gone.pid, at: Date.now() }));
    const old = new Date(Date.now() - CLAIM_MAX_MS - 60_000);
    writeFileSync(join(dir, "11.tmp"), "{");
    utimesSync(join(dir, "11.tmp"), old, old);
    writeFileSync(join(dir, "12.tmp"), "{");
    const own = sleeper().pid;
    expect(claimWorkers({ own: 7, cores: 16, dir, pid: own }).workers).toBe(7);
    // Both sides sorted: a pid sorts either side of "12.tmp" (RISA-3114).
    expect(readdirSync(dir).sort()).toEqual(["12.tmp", String(own)].sort());
  });
});
