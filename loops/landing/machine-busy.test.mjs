// machineBusy (loops/landing/machine-busy.ts): a live check lease or a running landing, which holds
// `risa install`'s relink. The lease holders and the process list are injected but where a case says so.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGroup, runShort, testTempDir } from "../test-support/test-temp.mjs";
import { checkLease } from "./check-lease-fixture.ts";
import { isLandCommand, machineBusy, pgrepFullLineFlags } from "./machine-busy.ts";

describe("machineBusy", () => {
  const idleHolders = () => [];

  it("names a live check lease holder", () => {
    const holders = () => [checkLease({ started: Math.floor(Date.now() / 1000) - 10 })];
    expect(machineBusy({ env: {}, holders, procs: () => [] })).toMatch(
      /^a check runs: fixture-3: pnpm check \(pid 4242, 0m1\ds\)$/,
    );
  });

  it("leaves a stale lease out", () => {
    const holders = () => [checkLease({ alive: false })];
    expect(machineBusy({ env: {}, holders, procs: () => [] })).toBeNull();
  });

  it("names a running landing", () => {
    expect(machineBusy({ env: {}, holders: idleHolders, procs: () => ["4243 bash loops/land.sh 7"] })).toBe(
      "a landing runs: 4243 bash loops/land.sh 7",
    );
  });

  // RISA-1983: pgrep -f matched the whole command line, so a format check naming
  // loops/land.sh read as a landing and held the relink.
  it("counts a line only when land.sh is its script", () => {
    for (const l of [
      "4243 bash loops/land.sh 7",
      "4243 /bin/bash /x/loops/land.sh slice/a/1",
      "4243 sh -e loops/land.sh 7",
      "4243 loops/land.sh 7",
    ])
      expect(isLandCommand(l), l).toBe(true);
    for (const l of [
      "4244 node prettier.cjs --check loops/land.sh",
      "4244 grep -n foo loops/land.sh",
      "4244 vim loops/land.sh",
      "4244 bash loops/other.sh loops/land.sh",
    ])
      expect(isLandCommand(l), l).toBe(false);
  });

  // A landing's script path may hold a space; pgrep's line can't tell it from a
  // program naming a path, so a spaced path counts only when it exists.
  it("counts a land.sh script whose path holds a space", () => {
    const script = join(realpathSync(testTempDir("install-busy-")), "My Projects", "loops", "land.sh");
    mkdirSync(join(script, ".."), { recursive: true });
    writeFileSync(script, "");
    expect(isLandCommand(`4243 ${script} 7`)).toBe(true);
    expect(isLandCommand(`4243 /bin/bash -e ${script} slice/a/1`)).toBe(true);
    expect(isLandCommand(`4244 /usr/bin/vim ${script}`)).toBe(false);
    expect(isLandCommand(`4244 bash /x/other.sh ${script}`)).toBe(false);
  });

  // procps pgrep -l prints only the name, so isLandCommand dropped a real landing.
  it("asks pgrep for full command lines on Linux and macOS", () => {
    expect(pgrepFullLineFlags("linux")).toBe("-fa");
    expect(pgrepFullLineFlags("darwin")).toBe("-fl");
  });

  it("reads no landing from a live process that only names land.sh", () => {
    const r = runGroup(
      "bash",
      [
        "-c",
        'node -e "setTimeout(()=>{},5000)" loops/land.sh </dev/null >/dev/null 2>&1 & echo $!; sleep 0.5',
      ],
      { hold: true, encoding: "utf8", limit: 30 },
    );
    try {
      const pid = String(r.stdout).trim();
      const listed = runShort("pgrep", [pgrepFullLineFlags(process.platform), "(^|/)land\\.sh( |$)"], {
        encoding: "utf8",
      }).stdout;
      expect(listed.split("\n").some((l) => l.trim().split(/\s+/)[0] === pid)).toBe(true);
      // A real landing elsewhere on this machine may still read busy; the child never does.
      const busy = machineBusy({ env: {}, holders: idleHolders });
      expect(busy === null || !busy.startsWith(`a landing runs: ${pid} `), String(busy)).toBe(true);
    } finally {
      r.stopGroup();
    }
  });

  it("is null with neither", () => {
    expect(machineBusy({ env: {}, holders: idleHolders, procs: () => [] })).toBeNull();
  });

  // RISA-1873: a check in slot 4 or 5 went unlisted and the machine read idle.
  it("reads every check slot of the machine's leases", () => {
    const root = realpathSync(testTempDir("install-busy-"));
    const repo = join(root, "fixture");
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: repo }] }));
    const hold = (/** @type {number} */ n, /** @type {number} */ pid) => {
      const d = join(root, "leases", "check", String(n));
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "name"), `worktree=fixture-${n}\ncheck=pnpm check\npid=${pid}\nstarted=1\n`);
    };
    const dead = /** @type {number} */ (runGroup("true", [], { limit: 30 }).pid);
    const env = { ...process.env, RISA_MACHINE_CONFIG: machine, RISA_LEASE_ROOT: "", RISA_CHECK_SLOTS: "" };
    hold(5, dead);
    expect(machineBusy({ env, procs: () => [] })).toBeNull();
    hold(5, process.pid);
    expect(machineBusy({ env, procs: () => [] })).toMatch(/^a check runs: fixture-5: /);
    hold(1, dead);
    expect(machineBusy({ env, procs: () => [] })).toMatch(/^a check runs: fixture-5: /);
  });

  it("reads a check of a repo pinned to a release that keeps its leases in its own checkout (RISA-5771)", () => {
    const root = realpathSync(testTempDir("install-busy-"));
    const repo = join(root, "fixture");
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: repo }] }));
    const d = join(repo, ".loops", ".lease", "check", "1");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "name"), `worktree=older\ncheck=pnpm check\npid=${process.pid}\nstarted=1\n`);
    const env = { ...process.env, RISA_MACHINE_CONFIG: machine, RISA_LEASE_ROOT: "", RISA_CHECK_SLOTS: "" };
    expect(machineBusy({ env, procs: () => [] })).toMatch(/^a check runs: older: /);
  });
});
