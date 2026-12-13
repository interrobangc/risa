// `risa install`'s machine steps (loops/install.mjs, RISA-1672, RISA-1489): the busy
// check right before the relink, the autostart job's reinstall after it, and
// machineBusy (loops/machine-busy.mjs). The busy reason, the job reader and its runner
// are injected, so no lease, process list, launchd or systemd is read. The release
// source is a temp repo tagged v9.9.9 (fictional) with no peers, a passing
// loops/machine.mjs and a stub loops/autostart.mjs; HOME and the link are temp, the
// machine config none. autostartScript's lookup runs on throwaway release folders.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { autostartScript, BUSY_EXIT, install, reinstallAutostart } from "./install.mjs";
import { isLandCommand, machineBusy, pgrepFullLineFlags } from "./machine-busy.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, runShort, testTempDir } from "../test-support/test-temp.mjs";

/** A source repo tagged v9.9.9 with a passing machine check, and a temp HOME beside it. */
const fixture = () => {
  const root = realpathSync(testTempDir("install-steps-"));
  const src = join(root, "src");
  mkdirSync(join(src, "loops"), { recursive: true });
  writeFileSync(join(src, "package.json"), JSON.stringify({ name: "fixture", version: "9.9.9" }));
  writeFileSync(join(src, "loops", "machine.mjs"), "process.exit(0);\n");
  writeFileSync(join(src, "loops", "autostart.mjs"), "process.exit(0);\n");
  const g = (/** @type {string[]} */ ...a) => execFileSync("git", ["-C", src, ...a], { stdio: "pipe" });
  execFileSync("git", ["init", "-q", "-b", "main", src]);
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "T");
  g("config", "core.hooksPath", "/dev/null");
  g("add", "-A");
  g("commit", "-qm", "chore: a release");
  g("tag", "v9.9.9");
  const home = join(root, "home");
  const link = join(home, ".local", "bin", "risa");
  const env = childEnv({
    HOME: home,
    PATH: process.env.PATH,
    RISA_BIN_LINK: link,
    RISA_MACHINE_CONFIG: "",
  });
  return { root, src, home, link, env, folder: join(home, ".risa", "releases", "v9.9.9") };
};

/** install() with its stdout lines captured. @param {string[]} argv @param {any} opts */
const run = async (argv, opts) => {
  /** @type {string[]} */
  const out = [];
  const log = vi.spyOn(console, "log").mockImplementation((l) => void out.push(String(l)));
  try {
    const code = await install(argv, opts.root, opts);
    return { code, out };
  } finally {
    log.mockRestore();
  }
};

/** A runner that records each call and passes. */
const recorder = () => {
  /** @type {{ cmd: string, args: string[], cwd?: string }[]} */
  const calls = [];
  /** @type {import("./install.mjs").StepRunner} */
  const step = (cmd, args, { cwd }) => {
    calls.push({ cmd, args, cwd });
    return { status: 0 };
  };
  return { calls, step };
};

afterEach(() => vi.restoreAllMocks());

describe("install's busy check (RISA-1489)", () => {
  it("busy, leaves the link and the folder and exits 75; run again idle, it links", async () => {
    const f = fixture();
    const argv = ["9.9.9", "--from", `file://${f.src}`];
    const job = vi.fn(() => null);
    const busy = await run(argv, { ...f, busy: () => "a check runs: fixture-2: pnpm check", job });
    expect(busy.code).toBe(BUSY_EXIT);
    expect(busy.out).toContain("link=waits: a check runs: fixture-2: pnpm check");
    expect(existsSync(f.link)).toBe(false);
    expect(existsSync(join(f.folder, "package.json"))).toBe(true);
    expect(job).not.toHaveBeenCalled();

    const idle = await run(argv, { ...f, busy: () => null, job });
    expect(idle.code).toBe(0);
    expect(idle.out).toContain(`reused=${f.folder}`);
    expect(readlinkSync(f.link)).toBe(join(f.folder, "bin", "risa"));
  });
});

describe("install's autostart reinstall (RISA-1672)", () => {
  it("after a relink, reinstalls an installed job from the new release with --main its project dir, run there", async () => {
    const f = fixture();
    const project = join(f.root, "project");
    mkdirSync(project);
    const { calls, step } = recorder();
    const r = await run(["9.9.9", "--from", `file://${f.src}`], {
      ...f,
      busy: () => null,
      job: () => ({ main: project, was: "/old/release/loops/prd.sh" }),
      step,
    });
    expect(r.code).toBe(0);
    expect(calls).toEqual([
      {
        cmd: process.execPath,
        args: [autostartScript(join(f.folder, "loops")), "install", "--main", project],
        cwd: project,
      },
    ]);
    expect(r.out).toContain(`autostart=reinstalled ${project}`);
  });

  it("with no job installed, says autostart=none and runs nothing", async () => {
    const f = fixture();
    const { calls, step } = recorder();
    const r = await run(["9.9.9", "--from", `file://${f.src}`], {
      ...f,
      busy: () => null,
      job: () => null,
      step,
    });
    expect(r.out).toContain("autostart=none");
    expect(calls).toEqual([]);
  });

  it("--no-link runs neither the busy check nor the reinstall", async () => {
    const f = fixture();
    const { calls, step } = recorder();
    const busy = vi.fn(() => "a landing runs: 1 land.sh");
    const job = vi.fn(() => ({ main: f.root }));
    const r = await run(["9.9.9", "--from", `file://${f.src}`, "--no-link"], { ...f, busy, job, step });
    expect(r.code).toBe(0);
    expect(busy).not.toHaveBeenCalled();
    expect(job).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(r.out.some((l) => l.startsWith("autostart="))).toBe(false);
    expect(existsSync(f.link)).toBe(false);
  });
});

describe("the autostart installer lookup", () => {
  /** A throwaway release folder with the installers FILES names under loops/. @param {string[]} files */
  const release = (files) => {
    const folder = realpathSync(testTempDir("install-lookup-"));
    for (const f of files) {
      mkdirSync(join(folder, "loops", f, ".."), { recursive: true });
      writeFileSync(join(folder, "loops", f), "process.exit(0);\n");
    }
    return folder;
  };
  const reinstall = async (/** @type {string} */ folder) => {
    const { calls, step } = recorder();
    const line = await reinstallAutostart(folder, {
      env: {},
      job: () => ({ main: folder, was: "/old/release/loops/prd.sh" }),
      run: step,
    });
    return { line, calls };
  };

  it.each([
    ["only the new path", ["dispatch/autostart.ts"], "dispatch/autostart.ts"],
    ["only the old path", ["autostart.mjs"], "autostart.mjs"],
    ["both, the new one", ["dispatch/autostart.ts", "autostart.mjs"], "dispatch/autostart.ts"],
  ])("finds %s and reinstalls from it", async (_, files, found) => {
    const folder = release(files);
    expect(autostartScript(join(folder, "loops"))).toBe(join(folder, "loops", found));
    const { line, calls } = await reinstall(folder);
    expect(line).toBe(`autostart=reinstalled ${folder}`);
    expect(calls.map((c) => c.args[0])).toEqual([join(folder, "loops", found)]);
  });

  it("with neither, says autostart=none and runs nothing, even with a job injected", async () => {
    const folder = release([]);
    expect(autostartScript(join(folder, "loops"))).toBeNull();
    const { line, calls } = await reinstall(folder);
    expect(line).toBe("autostart=none");
    expect(calls).toEqual([]);
  });
});

describe("machineBusy", () => {
  const idleHolders = () => "check leases: 0 of 2 held\n";

  it("names a live check lease holder", () => {
    const holders = () => "check leases: 1 of 2 held\n  lease 1: fixture-3: pnpm check (pid 4242, 0m10s)\n";
    expect(machineBusy({ env: {}, holders, procs: () => [] })).toBe(
      "a check runs: fixture-3: pnpm check (pid 4242, 0m10s)",
    );
  });

  it("leaves a stale lease out", () => {
    const holders = () =>
      "check leases: 1 of 2 held\n  lease 1: stale, fixture-3: pnpm check (pid 4242, 9m0s) isn't running (the next taker takes it over)\n";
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

  // RISA-1873: under each repo's lease root lease.sh counts no load-free slots, so a
  // check in slot 4 or 5 went unlisted and the machine read idle.
  it("reads every check slot under a machine repo's lease root", () => {
    const root = realpathSync(testTempDir("install-busy-"));
    const repo = join(root, "fixture");
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: repo }] }));
    const hold = (/** @type {number} */ n, /** @type {number} */ pid) => {
      const d = join(repo, ".loops", ".lease", "check", String(n));
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "name"), `worktree=fixture-${n}\ncheck=pnpm check\npid=${pid}\nstarted=1\n`);
    };
    const dead = /** @type {number} */ (spawnSync("true").pid);
    const env = { ...process.env, RISA_MACHINE_CONFIG: machine, RISA_LEASE_ROOT: "", RISA_CHECK_SLOTS: "" };
    hold(5, dead);
    expect(machineBusy({ env, procs: () => [] })).toBeNull();
    hold(5, process.pid);
    expect(machineBusy({ env, procs: () => [] })).toMatch(/^a check runs: fixture-5: /);
    hold(1, dead);
    expect(machineBusy({ env, procs: () => [] })).toMatch(/^a check runs: fixture-5: /);
  });
});
