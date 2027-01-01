// The scripts that wait on the load gate or warn (./new.sh slice, pnpm prd start, pnpm prd
// status), on the slice budget and on the PRD cap,
// against a throwaway repo with the stub stack hook and fake pnpm, lsof and nvm, and a stubbed
// load (a file the tests write), so the real machine's load never matters.
import { execFileSync, spawn } from "node:child_process";
import { lineWith } from "../test-support/line-with.ts";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { copyLoopsFolders, loopsCopyFilter } from "../test-support/test-loops-files.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readSlices } from "../scheduling/slot-facts.ts";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { BASE, STEEP, scaledWait } from "../test-support/test-limits.mjs";

const LOOPS = new URL("..", import.meta.url).pathname;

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
const compileCache = useCompileCache();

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
  /** Leases of a case's own: a turn another case took would hold its start for up to half a minute. */
  const testLeases = (/** @type {string} */ name) => join(root, `leases-${name}`);
  const busy = () => setLoad("5 5 5\n");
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
    // half its time (RISA-4601): stubbed (a start that reaches it is build/slice-start.test.mjs's).
    // NO_PARTS stubs status's parts, for the cases that read only the line ls.sh prints itself.
    writeFileSync(
      join(bin, "node"),
      `#!/usr/bin/env bash
if [[ \${1:-} == */commands/slice-front.ts && \${2:-} == start ]]; then exit 0; fi
if [[ -n \${NO_PARTS:-} && \${1:-} == */status-extra.ts ]]; then exit 0; fi
exec '${process.execPath}' "$@"
`,
    );
    // No start reaches a launch; one that did would end here, whatever claude the machine has.
    writeFileSync(join(bin, "claude"), "#!/usr/bin/env bash\nexit 1\n");
    for (const f of ["pnpm", "lsof", "node", "claude"]) chmodSync(join(bin, f), 0o755);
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
    // Every module (scheduling/slice-budget.ts reads sessions, heartbeats and the machine config).
    for (const f of readdirSync(LOOPS).filter(loopsCopyFilter))
      copyFileSync(join(LOOPS, f), join(main, "loops", f));
    copyLoopsFolders(join(main, "loops"));
    // `risa start` reads the topic's row, by the backlog's own code.
    copyBacklog(main);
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
      expect(r.out).toMatch(/busy\b(?=.*load 5\b)(?=.*over 4\b)(?=.*up to 150s)(?=.*slice t-1\b)/);
      expect(r.out).toMatch(/dropped to 1\b(?=.*\b4\b)(?=.*after \d+s)(?=.*slice t-1\b)/);
      expect(existsSync(join(loops, "t-1"))).toBe(true);
    } finally {
      await s?.stop();
      quiet();
      fresh("t-1");
    }
  });

  // RISA-3314: a falling load opened one trend window after another, up to RISA_LOAD_WAIT.
  it("a slice start on a falling load goes ahead after one trend window", async () => {
    // Under the ceiling of a machine of one core too (RISA-6117).
    // Halfway to 4.5 at each step: the 1-minute load stays over the limit, 4, however slow the start (RISA-6168).
    let load = 5.9;
    const fall = () => {
      load = 4.5 + (load - 4.5) * 0.99;
      setLoad(`${load - 0.4} ${load} 9\n`);
    };
    fall();
    const falling = setInterval(fall, 100);
    try {
      const r = await run("commands/new.sh", ["slice", "t", "1"], {
        RISA_SLICE_LOAD_WAIT: "8",
        RISA_LOAD_WAIT: "8",
        RISA_LOAD_TREND: "1",
      });
      expect(r.status, r.out).toBe(0);
      expect(r.out).toEqual(lineWith(/\bwaiting\b.*\b1s\b/, /\bslice t-1\b/));
      expect(r.out).toMatch(/Gave up\b(?=.*after \d+s)(?=.*slice t-1 anyway)/);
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
      expect(r.out).toEqual(lineWith(/\bwaiting\b.*\b1s\b/, /\bslice t-1\b/));
      expect(r.out).toMatch(/Gave up\b(?=.*after \d+s)(?=.*still 5\b)(?=.*over 4\b)(?=.*slice t-1 anyway)/);
      expect(existsSync(join(loops, "t-1"))).toBe(true);
    } finally {
      quiet();
      fresh("t-1");
    }
  });

  // RISA-6117: nine slices of a wave started on a load that each only named, to 527 on 10 cores.
  it("a slice start over the load's ceiling waits by default, on a rising load too, and starts once it is down", async () => {
    setLoad("9000 8000 7000\n");
    let s;
    try {
      s = start("commands/new.sh", ["slice", "t", "1"], {
        RISA_SLICE_LOAD_WAIT: "",
        RISA_LOAD_TREND: "1",
        RISA_LEASE_ROOT: testLeases("down"),
      });
      await until(() => /waiting up to/.test(s.out()), "the busy line");
      setLoad("9900 8900 7000\n");
      await new Promise((r) => setTimeout(r, 1500));
      expect(s.out()).not.toMatch(/starting slice/);
      expect(existsSync(join(loops, "t-1"))).toBe(false);
      quiet();
      const r = await s.done;
      expect(r.status, r.out).toBe(0);
      expect(r.out).toMatch(/load 8000\b(?=.*up to 1800s)(?=.*slice t-1\b)/);
      expect(existsSync(join(loops, "t-1"))).toBe(true);
    } finally {
      await s?.stop();
      quiet();
      fresh("t-1");
    }
  });

  it("a slice start let go over the ceiling at its limit waits no second time, and is reported once", async () => {
    setLoad("9000 8000 7000\n");
    const told = join(root, "told");
    // The report's own module, in this copy: what it is asked to tell.
    writeFileSync(
      join(main, "loops/commands/report.ts"),
      `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(told)}, process.argv[2] + "\\n");\n`,
    );
    try {
      const r = await run("commands/new.sh", ["slice", "t", "1"], {
        RISA_SLICE_LOAD_WAIT: "60",
        RISA_SLICE_WAIT: "1",
        RISA_LEASE_ROOT: testLeases("limit"),
      });
      expect(r.status, r.out).toBe(0);
      expect(r.out.match(/waiting up to/g), r.out).toHaveLength(1);
      expect(readFileSync(told, "utf8").trim().split("\n")).toHaveLength(1);
      expect(existsSync(join(loops, "t-1"))).toBe(true);
    } finally {
      quiet();
      fresh("t-1");
    }
  });

  // The wait itself, as commands/new.sh calls it: whole starts proved only this line of load-gate.sh.
  it.each(["RISA_LOAD_GATE", "RISA_LEASES"])("a slice start's load wait is none with %s=off", (name) => {
    busy();
    const wait = (/** @type {NodeJS.ProcessEnv} */ extra) => {
      const r = runGroup(
        "bash",
        [
          "-c",
          'source "$1" && source "$2" && load_gate_wait "slice t-1" && echo "waited=$load_waited gated=$load_gated"',
          "wait",
          join(main, "loops/shared/lib.sh"),
          join(main, "loops/queueing/load-gate.sh"),
        ],
        { cwd: main, env: { ...env, RISA_LOAD_WAIT: "1", ...extra }, encoding: "utf8", limit: LIMIT },
      );
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      return `${r.stdout}${r.stderr}`;
    };
    expect(wait({ [name]: "off" }).trim()).toBe("waited=0 gated=");
    // The same load, neither off: it waits.
    expect(wait({})).toEqual(lineWith(/\bwaiting\b.*\b1s\b/, /\bslice t-1\b/));
  });

  it("is off in the tooling tests' shared env (vitest.config.ts), so their slice starts never poll", async () => {
    // What off means is the case above's.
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
      expect(readSlices([main]).live.sort()).toEqual([join(loops, "u-1"), join(loops, "u-2")]);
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

  // RISA-2380: the wait re-counts each poll, so a slice going idle on its final hand-off
  // frees its slot at the next poll, not at RISA_SLICE_WAIT.
  // RISA-2779: a --continue start of a slice holding no slot took no slot check, so a machine ran
  // past its budget. The start is one here: a new slice's own wait, and the lines naming who holds
  // the slots and who isn't counted, are build/slice-start.test.mjs's; a slot free at once, which
  // says nothing, is build/slot-wait.test.mjs's.
  it("a --continue slice start waits at a full budget, and goes ahead on the next poll once a live slice hands off and goes idle", async () => {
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
      s = start("commands/new.sh", ["slice", "t", "1", "--continue"], { RISA_MAX_SLICES: "1" });
      await until(() => /waiting up to 1800s\b.*\bslot\b.*slice t-1\b/.test(s.out()), "the budget line");
      expect(existsSync(join(loops, "t-1"))).toBe(false);
      beat(new Date().toISOString());
      const r = await s.done;
      expect(r.status, r.out).toBe(0);
      expect(r.out).toMatch(/slot came free\b.*\b0 of 1\b/);
      expect(r.out).not.toMatch(/Gave up/);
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

  it("pnpm prd start only warns", async () => {
    busy();
    try {
      const r = await run("commands/cli.ts", ["start", "w"], { RISA_LOAD_WAIT: "30" });
      expect(r.status, r.out).toBe(0);
      expect(r.out).toMatch(/^Warning\b(?=.*load 5\b)(?=.*over 4\b)(?=.*\bw anyway)/m);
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
        expect((await run("commands/ls.sh", [])).out).toMatch(
          /load gate: (?=.*load 5 over 4\b)(?=.*RISA_LOAD_BUSY)(?=.*BUSY\b)(?=.*600s)/,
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
      expect(fifth.out).toMatch(/\b4 PRD worktrees\b.*cap 4\b/);
    } finally {
      for (const n of names) fresh(n);
    }
  });

  it("RISA_MAX_PRDS overrides the default cap", async () => {
    git(main, "worktree", "add", "-q", "-b", "prd/m1", join(loops, "m1"), "dev");
    try {
      const low = await refusedStart("e", { RISA_MAX_PRDS: "1" });
      expect(low.status).toBe(1);
      expect(low.out).toMatch(/\b1 PRD worktrees\b.*cap 1\b/);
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
      expect(third.out).toMatch(/\b2 PRD worktrees\b(?=.*cap 2\b)(?=.*from pnpm prd dispatch --cap)/);
      writeFileSync(join(loops, ".prd-cap"), "junk\n");
      expect(cap({ RISA_MAX_PRDS: "5" })).toBe("2 5 RISA_MAX_PRDS");
    } finally {
      rmSync(join(loops, ".prd-cap"), { force: true });
      for (const n of ["k1", "k2"]) fresh(n);
    }
  });
});
