// The load gate: the pure decision (load-gate.ts), its CLI, and the scripts
// that wait on it or warn (commands/new.sh slice, pnpm prd start, pnpm prd status)
// against a throwaway repo with the stub stack hook and fake pnpm, lsof and nvm, and a stubbed
// load (a file the tests write), so the real machine's load never matters.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { copyLoopsFolders, loopsCopyFilter } from "../test-support/test-loops-files.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLAIM_MAX_MS,
  LOCK,
  MIN_WORKERS,
  SMALL_CHECK_SECS,
  TABLE_FILE,
  claimWorkers,
  estimateSeconds,
  loadGate,
  readLoadGate,
  sayGate,
  stateOf,
  workerBudget,
  workersInUse,
} from "./load-gate.ts";
import { parseLoad } from "../shared/load.ts";
import { countLiveSlices, readSlices } from "./slice-budget.ts";
import { TABLE_FILE as CI_TABLE_FILE } from "../../ci/test-times.mjs";
import { TEST_TIMES } from "../landing/codex-review.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { BASE, STEEP, scaledWait } from "../test-support/test-limits.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const LOOPS = new URL("..", import.meta.url).pathname;

describe("loadGate", () => {
  it("is busy above the threshold and not at it", () => {
    expect(loadGate({ load: 20.01, cores: 10 }).busy).toBe(true);
    expect(loadGate({ load: 20, cores: 10 }).busy).toBe(false);
    expect(loadGate({ load: 3, cores: 10 }).busy).toBe(false);
  });

  it("defaults to twice the core count", () => {
    expect(loadGate({ load: 1, cores: 10 })).toMatchObject({ threshold: 20, setting: false });
    expect(loadGate({ load: 1, cores: 4 }).threshold).toBe(8);
    expect(loadGate({ load: 9, cores: 4 }).busy).toBe(true);
    expect(loadGate({ load: 9, cores: 16 }).busy).toBe(false);
  });

  it("takes RISA_LOAD_BUSY over the default, and ignores one that isn't a positive number", () => {
    const env = { RISA_LOAD_BUSY: "30" };
    expect(loadGate({ load: 25, cores: 10, env })).toMatchObject({
      busy: false,
      threshold: 30,
      setting: true,
    });
    expect(loadGate({ load: 31, cores: 10, env }).busy).toBe(true);
    expect(loadGate({ load: 25, cores: 10, env: { RISA_LOAD_BUSY: "5.5" } }).threshold).toBe(5.5);
    for (const bad of ["lots", "0", "-3", ""])
      expect(loadGate({ load: 1, cores: 10, env: { RISA_LOAD_BUSY: bad } }).threshold).toBe(20);
  });

  it("is never busy with RISA_LOAD_GATE=off", () => {
    const g = loadGate({ load: 999, cores: 1, env: { RISA_LOAD_GATE: "off" } });
    expect(g).toMatchObject({ busy: false, off: true });
    expect(stateOf(g)).toBe("off");
  });

  it("isn't busy when the load can't be read", () => {
    for (const load of [null, Number.NaN, Number.POSITIVE_INFINITY]) {
      const g = loadGate({ load, cores: 1 });
      expect(g).toMatchObject({ busy: false, load: null });
      expect(stateOf(g)).toBe("unread");
    }
  });
});

describe("the light lane's threshold (RISA-3331)", () => {
  it("scales with the cores: a 10-core machine at 29.7 holds a quick check that a flat 30 let start", () => {
    const env = { RISA_LOAD_LANE: "light" };
    expect(loadGate({ load: 29.7, cores: 10, env })).toMatchObject({ busy: true, threshold: 20 });
    expect(loadGate({ load: 29.7, cores: 16, env })).toMatchObject({ busy: false, threshold: 32 });
    expect(loadGate({ load: 9, cores: 4, env })).toMatchObject({ busy: true, threshold: 8 });
  });
});

describe("a small check (RISA-2714)", () => {
  const env = { RISA_LOAD_LANE: "light" };
  it("over the threshold, a check estimated under the bound passes at once; a large one waits", () => {
    expect(loadGate({ load: 41.2, cores: 10, env, estimate: 3.5 })).toMatchObject({
      busy: false,
      small: true,
    });
    expect(loadGate({ load: 41.2, cores: 10, env, estimate: 60 }).busy).toBe(false);
    expect(loadGate({ load: 41.2, cores: 10, env, estimate: 61 }).busy).toBe(true);
    expect(loadGate({ load: 41.2, cores: 10, env, estimate: null }).busy).toBe(true);
    expect(
      loadGate({ load: 41.2, cores: 10, env: { ...env, RISA_LOAD_SMALL_SECS: "100" }, estimate: 61 }).busy,
    ).toBe(false);
  });
  it("estimates from the table, and a file it lacks gives none", () => {
    const table = { "a.test.mjs": 2, "b.test.mjs": 10.5 };
    expect(estimateSeconds(["a.test.mjs", "./b.test.mjs"], table)).toBe(12.5);
    expect(estimateSeconds(["a.test.mjs", "new.test.mjs"], table)).toBeNull();
    expect(estimateSeconds(["a.test.mjs"], undefined)).toBeNull();
  });
  it("an empty list is unknown, never small: the check still runs eslint and the type check (RISA-2762)", () => {
    expect(estimateSeconds([], { "a.test.mjs": 2 })).toBeNull();
    expect(loadGate({ load: 41.2, cores: 10, env, estimate: estimateSeconds([], {}) })).toMatchObject({
      busy: true,
      small: false,
      estimate: null,
    });
  });
  it("with no table estimate, a check expected under the short lease's bound is small; a table's wins (RISA-3322)", () => {
    const gate = (expected, estimate = null) =>
      loadGate({
        load: 41.2,
        cores: 10,
        env: { ...env, RISA_LOAD_CHECK_EXPECT: expected, RISA_LOAD_CHECK_SHORT: "180" },
        estimate,
      });
    expect(gate("70")).toMatchObject({ busy: false, small: true });
    expect(gate("600")).toMatchObject({ busy: true, small: false });
    expect(gate("70", SMALL_CHECK_SECS + 1)).toMatchObject({ busy: true, small: false });
    // No bound from lease.sh: no pass on the expected time alone.
    expect(loadGate({ load: 41.2, cores: 10, env: { ...env, RISA_LOAD_CHECK_EXPECT: "70" } })).toMatchObject({
      busy: true,
    });
  });
  it("names the checkout's real table, the one ci/test-times.mjs and landing/codex-review.ts read (RISA-2781)", () => {
    expect(existsSync(join(HERE, "../..", TABLE_FILE))).toBe(true);
    expect([CI_TABLE_FILE, TEST_TIMES]).toEqual([TABLE_FILE, TABLE_FILE]);
  });
});

describe("parseLoad", () => {
  it("takes the 5-minute field, or a lone number", () => {
    expect(parseLoad("1.5 2.5 3.5\n")).toBe(2.5);
    expect(parseLoad("{ 1.5 2.5 3.5 }")).toBe(2.5);
    expect(parseLoad("0.52, 0.58, 0.59")).toBe(0.58);
    expect(parseLoad("7")).toBe(7);
  });
  it("reads nothing from junk", () => {
    for (const t of ["", "  \n", "high", "1 two 3", "-1 -1 -1"]) expect(parseLoad(t)).toBeNull();
  });
});

describe("readLoadGate and the words", () => {
  let dir;
  beforeAll(() => (dir = realpathSync(tempDir("load-gate-"))));
  afterAll(() => removeTemp(dir));

  it("reads RISA_LOAD_FILE, and a missing file is unread", () => {
    writeFileSync(join(dir, "load"), "1 9 1\n");
    const env = { RISA_LOAD_FILE: join(dir, "load"), RISA_LOAD_BUSY: "4" };
    expect(readLoadGate(env)).toMatchObject({ busy: true, load: 9, threshold: 4 });
    expect(readLoadGate({ ...env, RISA_LOAD_FILE: join(dir, "none") })).toMatchObject({
      busy: false,
      load: null,
    });
  });

  it("reads RISA_LOAD_CHECK_LIST against the checkout's ci/test-times.json", () => {
    const repo = join(dir, "repo");
    mkdirSync(join(repo, "ci"), { recursive: true });
    writeFileSync(join(repo, TABLE_FILE), JSON.stringify({ files: { "s.test.mjs": 4, "l.test.mjs": 400 } }));
    writeFileSync(join(dir, "load"), "40 41.2 40\n");
    writeFileSync(join(dir, "small"), "s.test.mjs\n");
    writeFileSync(join(dir, "large"), "s.test.mjs\nl.test.mjs\n");
    writeFileSync(join(dir, "empty"), "\n");
    const env = { RISA_LOAD_FILE: join(dir, "load"), RISA_LOAD_LANE: "light" };
    expect(readLoadGate({ ...env, RISA_LOAD_CHECK_LIST: join(dir, "small") }, repo)).toMatchObject({
      busy: false,
      estimate: 4,
    });
    expect(readLoadGate({ ...env, RISA_LOAD_CHECK_LIST: join(dir, "large") }, repo).busy).toBe(true);
    // No test files (eslint and the type check alone) is no estimate: it waits (RISA-2762).
    expect(readLoadGate({ ...env, RISA_LOAD_CHECK_LIST: join(dir, "empty") }, repo)).toMatchObject({
      busy: true,
      estimate: null,
    });
    expect(readLoadGate({ ...env, RISA_LOAD_CHECK_LIST: join(dir, "small") }, dir).busy).toBe(true);
    expect(sayGate(readLoadGate({ ...env, RISA_LOAD_CHECK_LIST: join(dir, "small") }, repo))).toMatch(
      /no wait/,
    );
  });

  it("says the load against the threshold", () => {
    expect(sayGate(loadGate({ load: 3.25, cores: 10 }))).toBe(
      "load gate: 5-minute load 3.25 against 20 (twice 10 cores): not busy",
    );
    expect(sayGate(loadGate({ load: 31, cores: 10, env: { RISA_LOAD_BUSY: "30" } }), {})).toBe(
      "load gate: 5-minute load 31 over 30 (RISA_LOAD_BUSY): BUSY, checks wait up to 600s, slice starts don't wait",
    );
    expect(
      sayGate(loadGate({ load: 31, cores: 10, env: { RISA_LOAD_BUSY: "30" } }), {
        RISA_SLICE_LOAD_WAIT: "60",
      }),
    ).toMatch(/slice starts up to 60s$/);
    expect(sayGate(loadGate({ load: 1, cores: 2, env: { RISA_LOAD_GATE: "off" } }))).toMatch(/off/);
    expect(sayGate(loadGate({ load: null, cores: 2 }))).toMatch(/can't read the load; not busy/);
  });

  it("the CLI prints one line for scripts, and --json", () => {
    writeFileSync(join(dir, "load"), "1 9 1\n");
    const env = {
      ...process.env,
      RISA_LOAD_FILE: join(dir, "load"),
      RISA_LOAD_BUSY: "4",
      RISA_LOAD_GATE: "",
    };
    const cli = (...a) => spawnSync("node", [join(HERE, "load-gate.ts"), ...a], { env, encoding: "utf8" });
    expect(cli().stdout).toMatch(/^busy 9 4 \d+\n$/);
    expect(JSON.parse(cli("--json").stdout)).toMatchObject({ state: "busy", load: 9, threshold: 4 });
    expect(cli("--say").stdout).toMatch(/BUSY/);
    expect(cli("--nope").status).toBe(2);
  });
});

// The scripts, in a throwaway repo.
const PLAN = `# Plan: T

## Slice 1: Stackless

Stack: no · Reads: none · Tests: unit
`;

// A spawned script's backstop, in seconds: the longest limit a case can have, so the case's own
// limit always ends it first, by name (the group is stopped as the case ends).
const LIMIT = (BASE.testTimeout * STEEP.max) / 1000;

// A start is a dozen node starts, most of each one's time spent compiling (RISA-4601): the file
// shares one compile cache, warmed in beforeAll, unless the run gave every test one (CI's).
const compileCache = process.env.NODE_COMPILE_CACHE ? () => ({}) : useCompileCache();

describe("the scripts that wait or warn", () => {
  let root, main, loops, loadFile, env;
  const git = (cwd, ...a) =>
    execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  // start: the script running in a group of its own, its output so far (out()), its end
  // (done) and stop(), which ends it and waits for that. A case's finally stops its start
  // before it removes the slice: a start left running past a failed assertion made t-1
  // after the cleanup, and the next case's start failed on it (RISA-2471, RISA-2472).
  // The case's starts and waits still going, and whether the case is over: the afterEach below
  // ends what a case stopped by its own limit left running.
  const starts = new Set();
  const waits = new Set();
  let over = false;
  const start = (script, args, extra = {}) => {
    if (over) throw new Error(`the case is over: not starting ${script}`);
    const child = spawnGroup(
      script.endsWith(".sh") ? "bash" : process.execPath,
      [join(main, "loops", script), ...args],
      { cwd: main, env: { ...env, ...extra }, limit: LIMIT },
    );
    let out = "";
    child.stdout?.on("data", (d) => (out += d));
    child.stderr?.on("data", (d) => (out += d));
    const done = new Promise((resolve) => child.on("close", (status) => resolve({ status, out })));
    const stop = async () => {
      child.stopGroup();
      await done;
    };
    const s = { out: () => out, done, stop };
    starts.add(s);
    return s;
  };
  const run = (script, args, extra = {}) => start(script, args, extra).done;
  // Wait on a state, never a fixed sleep (a loaded runner can take seconds to
  // get a script as far as its first load read).
  const until = (ok, what, ms = scaledWait(15_000)) => {
    const wait = (async () => {
      for (const t0 = Date.now(); !ok(); await new Promise((r) => setTimeout(r, 50)))
        if (over || Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    })();
    waits.add(wait);
    return wait;
  };
  // The fake load is replaced whole (write aside, then rename): a plain
  // writeFileSync truncates first, and a script reading in that moment saw an
  // empty file, read it as "can't read the load" (never busy) and went ahead
  // ("load dropped to -"): B-744.
  const setLoad = (text) => {
    writeFileSync(`${loadFile}.tmp`, text);
    renameSync(`${loadFile}.tmp`, loadFile);
  };
  const busy = () => setLoad("9 9 9\n");
  const quiet = () => setLoad("1 1 1\n");
  // A slice removed, and the slot claims its starts held on until it was live (RISA-2913).
  const fresh = (name) => {
    rmSync(join(loops, name), { recursive: true, force: true });
    rmSync(join(loops, ".slice-queue", ".claims"), { recursive: true, force: true });
    git(main, "worktree", "prune");
  };

  beforeAll(async () => {
    root = realpathSync(tempDir("load-gate-sh-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    loadFile = join(root, "load");
    quiet();
    const bin = join(root, "bin");
    const nvm = join(root, "nvm");
    mkdirSync(bin);
    mkdirSync(nvm);
    writeFileSync(join(bin, "pnpm"), "#!/usr/bin/env bash\nexit 0\n");
    writeFileSync(join(bin, "lsof"), "#!/usr/bin/env bash\nexit 1\n");
    // The headless launch comes last in a start, after the waits these cases are about, and took
    // half its time (RISA-4601): stubbed, but with REAL_LAUNCH, which one case sets. NO_PARTS stubs
    // status's parts, for the cases that read only the line ls.sh prints itself.
    writeFileSync(
      join(bin, "node"),
      `#!/usr/bin/env bash
if [[ -z \${REAL_LAUNCH:-} && \${1:-} == */sessions/slice-session.ts && \${2:-} == start ]]; then exit 0; fi
if [[ -n \${NO_PARTS:-} && \${1:-} == */status-extra.ts ]]; then exit 0; fi
exec '${process.execPath}' "$@"
`,
    );
    for (const f of ["pnpm", "lsof", "node"]) chmodSync(join(bin, f), 0o755);
    writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
    env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      SAMPLE_STACK_STATE: join(root, "stack-state"),
      NVM_DIR: nvm,
      TRUNK: "dev",
      RISA_FREE_GB: "100",
      RISA_MIN_FREE_GB: "",
      RISA_MAX_PRDS: "",
      RISA_LOAD_FILE: loadFile,
      RISA_LOAD_BUSY: "4",
      RISA_LOAD_POLL: "0.2",
      RISA_LOAD_WAIT: "",
      RISA_LOAD_TREND: "",
      RISA_LOAD_GATE: "",
      RISA_LEASES: "",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_MAX_SLICES: "",
      RISA_CHECK_SLOTS: "",
      RISA_SLICE_WAIT: "",
      ...compileCache(root),
    };
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    mkdirSync(join(main, "loops"), { recursive: true });
    // Every module (dispatch/slice-budget.ts reads sessions, heartbeats and the machine config).
    for (const f of readdirSync(LOOPS).filter(loopsCopyFilter))
      copyFileSync(join(LOOPS, f), join(main, "loops", f));
    copyLoopsFolders(join(main, "loops"));
    // The stack and test DB hooks: the sample project's stub.
    env.RISA_CONFIG = stubHookConfig(main);
    // The scripts run from main's loops/, so it isn't committed: each worktree would check it out.
    writeFileSync(join(main, ".gitignore"), "loops/\n.loops/\n.env\n.env.*\n.postgres/\n");
    mkdirSync(join(main, "plans"));
    writeFileSync(join(main, "plans/t-plan.md"), PLAN);
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    git(main, "branch", "prd/t");
    mkdirSync(join(main, "db"), { recursive: true });
    mkdirSync(join(main, "web"), { recursive: true });
    writeFileSync(join(main, "db/.env"), 'DATABASE_URL="x"\nSEED_USER_PASSWORD="pw-fictional"\n');
    writeFileSync(join(main, "web/.env"), 'BETTER_AUTH_URL="x"\nCRON_SECRET="s"\n');
    const warm = await run("commands/new.sh", ["slice", "t", "1"]);
    expect(warm.status, warm.out).toBe(0);
    fresh("t-1");
    git(main, "branch", "-D", "slice/t/1");
  });
  afterAll(() => removeTemp(root));

  // A case ended by its limit leaves its body waiting, so its finally ran during the next case, or
  // after it: the next start failed on the slice left there (RISA-4613). Its starts and waits are
  // ended here, its finally gets its turn, then whatever is left goes. git's worktree records go
  // by hand: prune keeps the locked one of a `git worktree add` killed part-way.
  beforeEach(() => {
    over = false;
  });
  afterEach(async () => {
    over = true;
    await Promise.all([...starts].map((s) => s.stop()));
    await Promise.allSettled(waits);
    await new Promise((r) => setImmediate(r));
    starts.clear();
    waits.clear();
    quiet();
    removeTemp(loops);
    removeTemp(join(main, ".git", "worktrees"));
  });

  // Each slice start cleans up in a finally: a leftover t-1 would fail every
  // later start ("already exists"), so one failure took the whole block down.
  // RISA-4052: a slice start waits for the load only with RISA_SLICE_LOAD_WAIT set.
  it("a slice start with RISA_SLICE_LOAD_WAIT waits while busy and starts when the load drops", async () => {
    busy();
    let s;
    try {
      s = start("commands/new.sh", ["slice", "t", "1"], { RISA_SLICE_LOAD_WAIT: "600" });
      await until(() => /waiting up to/.test(s.out()), "the busy line");
      expect(existsSync(join(loops, "t-1"))).toBe(false);
      quiet();
      const r = await s.done;
      expect(r.status, r.out).toBe(0);
      expect(r.out).toMatch(
        /machine is busy \(5-minute load 9, over 4\): waiting up to 150s before slice t-1/,
      );
      expect(r.out).toMatch(/load dropped to 1 \(threshold 4\) after \d+s: starting slice t-1/);
      expect(existsSync(join(loops, "t-1"))).toBe(true);
    } finally {
      await s?.stop();
      quiet();
      fresh("t-1");
    }
  });

  // RISA-3314: a falling load opened one trend window after another, up to RISA_LOAD_WAIT.
  it("a slice start on a falling load goes ahead after one trend window", async () => {
    let load = 90;
    const fall = () => setLoad(`${load - 5} ${(load -= 0.1)} 9\n`);
    fall();
    const falling = setInterval(fall, 100);
    try {
      const r = await run("commands/new.sh", ["slice", "t", "1"], {
        RISA_SLICE_LOAD_WAIT: "8",
        RISA_LOAD_WAIT: "8",
        RISA_LOAD_TREND: "2",
      });
      expect(r.status, r.out).toBe(0);
      expect(r.out).toMatch(/waiting up to 2s before slice t-1/);
      expect(r.out).toMatch(/Gave up waiting for the load after \d+s .*: starting slice t-1 anyway/);
      expect(existsSync(join(loops, "t-1"))).toBe(true);
    } finally {
      clearInterval(falling);
      quiet();
      fresh("t-1");
    }
  });

  it("a slice start waits at most RISA_LOAD_WAIT when it is under RISA_SLICE_LOAD_WAIT", async () => {
    busy();
    try {
      const r = await run("commands/new.sh", ["slice", "t", "1"], {
        RISA_SLICE_LOAD_WAIT: "30",
        RISA_LOAD_WAIT: "1",
      });
      expect(r.status, r.out).toBe(0);
      expect(r.out).toMatch(/waiting up to 1s before slice t-1/);
      expect(r.out).toMatch(
        /Gave up waiting for the load after \d+s \(still 9, over 4\): starting slice t-1 anyway/,
      );
      expect(existsSync(join(loops, "t-1"))).toBe(true);
    } finally {
      quiet();
      fresh("t-1");
    }
  });

  it.each(["RISA_LOAD_GATE", "RISA_LEASES"])("a slice start waits for nothing with %s=off", async (name) => {
    busy();
    try {
      const r = await run("commands/new.sh", ["slice", "t", "1"], {
        [name]: "off",
        RISA_SLICE_LOAD_WAIT: "30",
      });
      expect(r.status, r.out).toBe(0);
      expect(r.out).not.toMatch(/busy|Gave up waiting/);
    } finally {
      quiet();
      fresh("t-1");
    }
  });

  it("is off in the tooling tests' shared env (vitest.config.ts), so their slice starts never poll", async () => {
    // The start itself with RISA_LOAD_GATE=off is a case above's.
    expect(process.env.RISA_LOAD_GATE).toBe("off");
  });

  // A live slice elsewhere on the machine: a worktree on its slice branch and a
  // live headless session record (a real process, started now).
  const liveSlice = (name, topic, n, sleeper) => {
    git(main, "worktree", "add", "-q", "-B", `slice/${topic}/${n}`, join(loops, name), "dev");
    mkdirSync(join(loops, ".sessions"), { recursive: true });
    writeFileSync(
      join(loops, ".sessions", `slice-${name}.json`),
      JSON.stringify({ pid: sleeper.pid, started: new Date().toISOString(), headless: "true" }),
    );
  };
  const dropSlice = (name) => {
    rmSync(join(loops, ".sessions", `slice-${name}.json`), { force: true });
    fresh(name);
  };

  it("counts the live slices of a repo: a headless session's and a working subagent's", () => {
    const sleeper = spawn("sleep", ["300"]);
    const orchestrator = spawn("sleep", ["300"]);
    try {
      liveSlice("u-1", "u", 1, sleeper);
      git(main, "worktree", "add", "-q", "-B", "slice/u/2", join(loops, "u-2"), "dev");
      git(main, "worktree", "add", "-q", "-B", "slice/u/3", join(loops, "u-3"), "dev");
      writeFileSync(
        join(loops, ".sessions", "prd-u.json"),
        JSON.stringify({ pid: orchestrator.pid, started: new Date().toISOString() }),
      );
      mkdirSync(join(loops, ".heartbeat", "prd-u"), { recursive: true });
      const beat = (agent, worktree, stoppedAt) =>
        writeFileSync(
          join(loops, ".heartbeat", "prd-u", `${agent}.json`),
          JSON.stringify({ pid: orchestrator.pid, agent, worktree, stoppedAt, running: {} }),
        );
      beat("a2", "u-2", null);
      beat("a3", "u-3", "2026-11-30T00:00:00Z");
      expect(countLiveSlices([main]).sort()).toEqual([join(loops, "u-1"), join(loops, "u-2")]);
      // A record whose session is gone: named stale, never counted.
      writeFileSync(
        join(loops, ".sessions", "slice-u-3.json"),
        JSON.stringify({ pid: 999999, started: new Date().toISOString(), headless: "true" }),
      );
      const read = readSlices([main]);
      expect(read.live.sort()).toEqual([join(loops, "u-1"), join(loops, "u-2")]);
      expect(read.stale).toEqual([join(loops, "u-3")]);
    } finally {
      sleeper.kill();
      orchestrator.kill();
      rmSync(join(loops, ".sessions", "prd-u.json"), { force: true });
      rmSync(join(loops, ".heartbeat"), { recursive: true, force: true });
      for (const n of ["u-1", "u-2", "u-3"]) dropSlice(n);
    }
  });

  it("a slice start waits while the live slices reach the budget, naming count and budget", async () => {
    const sleeper = spawn("sleep", ["300"]);
    let s;
    try {
      liveSlice("v-1", "v", 1, sleeper);
      // v-2's record outlived its session: not counted, named.
      git(main, "worktree", "add", "-q", "-B", "slice/v/2", join(loops, "v-2"), "dev");
      writeFileSync(
        join(loops, ".sessions", "slice-v-2.json"),
        JSON.stringify({ pid: 999999, started: new Date().toISOString(), headless: "true" }),
      );
      s = start("commands/new.sh", ["slice", "t", "1"], { RISA_MAX_SLICES: "1" });
      // The stale line is its own echo after the budget line: wait for both, not the first alone.
      await until(() => /waiting up to[^]*\(stale;/.test(s.out()), "the budget and stale lines");
      expect(s.out()).toMatch(
        /The machine runs 1 live slices, held by v-1\(\d+s\) \(budget 1; RISA_MAX_SLICES\): waiting up to 1800s for a slot before slice t-1/,
      );
      expect(s.out()).toContain(`(stale; risa rm removes them): ${join(loops, "v-2")}`);
      expect(existsSync(join(loops, "t-1"))).toBe(false);
      rmSync(join(loops, ".sessions", "slice-v-1.json"));
      const r = await s.done;
      expect(r.status, r.out).toBe(0);
      expect(r.out).toMatch(/A slice slot came free \(0 of 1\) after \d+s: starting slice t-1/);
      expect(existsSync(join(loops, "t-1"))).toBe(true);
    } finally {
      await s?.stop();
      sleeper.kill();
      dropSlice("v-1");
      dropSlice("v-2");
      fresh("t-1");
    }
  });

  // RISA-2380: the wait re-counts each poll, so a slice going idle on its final hand-off
  // frees its slot at the next poll, not at RISA_SLICE_WAIT.
  it("a slice start goes ahead on the next poll once a live slice hands off and goes idle", async () => {
    const sleeper = spawn("sleep", ["300"]);
    const beatDir = join(loops, ".heartbeat", "slice-w-1");
    let s;
    try {
      liveSlice("w-1", "w", 1, sleeper);
      mkdirSync(beatDir, { recursive: true });
      const beat = (stoppedAt) =>
        writeFileSync(
          join(beatDir, "session.json"),
          JSON.stringify({ pid: sleeper.pid, agent: null, worktree: "w-1", stoppedAt, running: {} }),
        );
      beat(null);
      const handoff = join(loops, ".handoffs", "w", "1.json");
      mkdirSync(dirname(handoff), { recursive: true });
      writeFileSync(
        handoff,
        JSON.stringify({ at: new Date().toISOString(), final: true, text: "Hand-off: slice 1" }),
      );
      s = start("commands/new.sh", ["slice", "t", "1"], { RISA_MAX_SLICES: "1" });
      await until(() => /waiting up to 1800s/.test(s.out()), "the budget line");
      expect(existsSync(join(loops, "t-1"))).toBe(false);
      beat(new Date().toISOString());
      const r = await s.done;
      expect(r.status, r.out).toBe(0);
      expect(r.out).toMatch(/A slice slot came free \(0 of 1\)/);
      expect(r.out).not.toMatch(/Gave up waiting/);
      expect(existsSync(join(loops, "t-1"))).toBe(true);
    } finally {
      await s?.stop();
      sleeper.kill();
      rmSync(join(loops, ".heartbeat"), { recursive: true, force: true });
      rmSync(join(loops, ".handoffs"), { recursive: true, force: true });
      dropSlice("w-1");
      fresh("t-1");
    }
  });

  // RISA-2779: a --continue start took no slot check, so a machine ran past its budget.
  // Two cases, one new.sh run each: one case running both took 10 s beside a second copy and
  // timed out at 20 s in a slice check, its time spread over new.sh's ~15 node starts (RISA-4054).
  // The default budget (6) is slice-budget.test.mjs's; the script reads it from slice-budget.ts.
  it.each([
    ["a --continue start of a slice holding no slot waits at a full budget", ["--continue"], "1", "0"],
    ["below a full budget a slice starts as now", [], "2", "30"],
  ])("%s", async (_, more, max, wait) => {
    const sleeper = spawn("sleep", ["300"]);
    try {
      liveSlice("v-1", "v", 1, sleeper);
      // The start below the budget is the whole one, its headless launch reached and not stubbed.
      const launch = more.length ? "" : "1";
      const extra = { RISA_MAX_SLICES: max, RISA_SLICE_WAIT: wait, REAL_LAUNCH: launch };
      const r = await run("commands/new.sh", ["slice", "t", "1", ...more], extra);
      expect(r.status, r.out).toBe(0);
      if (more.length) expect(r.out).toMatch(/waiting up to 0s for a slot before slice t-1/);
      else expect(r.out).not.toMatch(/live slices|slice slot/);
      if (!more.length) {
        expect(existsSync(join(loops, "t-1"))).toBe(true);
        // The fixture has no prompt texts, so the launch ends there, never at a real session.
        expect(r.out).toMatch(/^headless launch failed: prompt\.sh slice t 1 exited/m);
      }
    } finally {
      sleeper.kill();
      dropSlice("v-1");
      fresh("t-1");
    }
  });

  it("pnpm prd start only warns", async () => {
    busy();
    try {
      const r = await run("commands/cli.ts", ["start", "w"], { RISA_LOAD_WAIT: "30" });
      expect(r.status, r.out).toBe(0);
      expect(r.out).toMatch(/Warning: the machine is busy \(5-minute load 9, over 4\); starting w anyway/);
      expect(r.out).not.toMatch(/waiting up to/);
      expect(existsSync(join(loops, "w"))).toBe(true);
    } finally {
      quiet();
      fresh("w");
    }
  });

  describe("pnpm prd status", () => {
    // commands/status-extra.ts, which prints the line (RISA-4483), reaches the backlog's and CI's modules.
    let added = [];
    beforeAll(() => {
      added = ["backlog", "ci"].map((dir) => join(main, dir)).filter((dir) => !existsSync(dir));
      for (const dir of added)
        cpSync(join(LOOPS, "..", basename(dir)), dir, {
          recursive: true,
          filter: (src) => !src.endsWith(".test.mjs"),
        });
    });
    afterAll(() => added.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

    // The script itself: the front door's run is the stored cap's case below. A quiet load's line is
    // sayGate's, above.
    it("prints a busy load against the threshold", async () => {
      busy();
      try {
        expect((await run("commands/ls.sh", [])).out).toContain(
          "load gate: 5-minute load 9 over 4 (RISA_LOAD_BUSY): BUSY, checks wait up to 600s, slice starts don't wait",
        );
      } finally {
        quiet();
      }
    });
  });

  // The cap is lib.sh's (max_prds, prd_count): read by sourcing it, one bash and no node, and a
  // refused start is new.sh's own refusal; one status run each shows the line it prints. Seven
  // front-door runs (node, the design gate's child, then the script) timed this case out at 20 s
  // under load (RISA-2508, RISA-2665).
  const cap = (extra = {}) => {
    const r = runGroup(
      "bash",
      [
        "-c",
        'source "$1" && echo "$(prd_count) $max_prds $max_prds_from"',
        "cap",
        join(main, "loops/shared/lib.sh"),
      ],
      { cwd: main, env: { ...env, ...extra }, encoding: "utf8", limit: LIMIT },
    );
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
    return String(r.stdout).trim();
  };
  const refusedStart = (name, extra = {}) => run("commands/new.sh", ["prd", name], extra);

  it("pnpm prd start and status default to a cap of four", async () => {
    const names = ["c1", "c2", "c3", "c4"];
    for (const n of names) git(main, "worktree", "add", "-q", "-b", `prd/${n}`, join(loops, n), "dev");
    try {
      expect(cap()).toBe("4 4 default");
      expect((await run("commands/ls.sh", [], { NO_PARTS: "1" })).out).toContain("PRD worktrees: 4 of 4");
      const fifth = await refusedStart("e");
      expect(fifth.status).toBe(1);
      expect(fifth.out).toContain("already 4 PRD worktrees (cap 4;");
    } finally {
      for (const n of names) fresh(n);
    }
  });

  it("RISA_MAX_PRDS overrides the default cap", async () => {
    git(main, "worktree", "add", "-q", "-b", "prd/m1", join(loops, "m1"), "dev");
    try {
      const low = await refusedStart("e", { RISA_MAX_PRDS: "1" });
      expect(low.status).toBe(1);
      expect(low.out).toContain("already 1 PRD worktrees (cap 1;");
      expect(cap({ RISA_MAX_PRDS: "5" })).toBe("1 5 RISA_MAX_PRDS");
    } finally {
      fresh("m1");
    }
  });

  it("a stored --cap (.loops/.prd-cap) wins over RISA_MAX_PRDS for start and status", async () => {
    for (const n of ["k1", "k2"]) git(main, "worktree", "add", "-q", "-b", `prd/${n}`, join(loops, n), "dev");
    writeFileSync(join(loops, ".prd-cap"), "2\n");
    try {
      expect((await run("commands/cli.ts", ["status"], { RISA_MAX_PRDS: "5", NO_PARTS: "1" })).out).toContain(
        "PRD worktrees: 2 of 2 (pnpm prd dispatch --cap)",
      );
      const third = await refusedStart("e", { RISA_MAX_PRDS: "5" });
      expect(third.status).toBe(1);
      expect(third.out).toContain("already 2 PRD worktrees (cap 2; from pnpm prd dispatch --cap:");
      writeFileSync(join(loops, ".prd-cap"), "junk\n");
      expect(cap({ RISA_MAX_PRDS: "5" })).toBe("2 5 RISA_MAX_PRDS");
    } finally {
      rmSync(join(loops, ".prd-cap"), { force: true });
      for (const n of ["k1", "k2"]) fresh(n);
    }
  });
});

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
      `import { claimWorkers } from ${JSON.stringify(join(HERE, "load-gate.ts"))};` +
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
