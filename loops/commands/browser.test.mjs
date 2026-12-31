// commands/browser.sh, the gate around a project's browser runner: its watchdog, caps,
// retry, trimmed output, lease and --changed, on the sample project (its browser
// hook, tools/browser-hook.sh, runs fake checks: Node scripts that print a
// runner's lines). Its leases and flakes log are moved into the temp dir, so these
// never take one of the machine's real browser leases. Each run is its own process
// group, and afterEach kills every group a test started, so a test that fails,
// throws or times out leaves nothing running; the fake checks also end themselves
// once this test process is gone (B-704). A project's own runner and checks have
// their own tests.
// Tests ./browser.sh
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { makeRepo, SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

// The repo's own copy (makeRepo's), so it reads the sample's config.
let BROWSER;

// Fake checks: they print what a runner would and never open a browser. `pid`
// files let a test see that a killed run's worker is gone. Each starts with GUARD
// (before any top-level await): it exits once FAKE_PARENT (this test process, unless a test names another) is
// gone, so an interrupted run (Ctrl-C, a killed Vitest worker) can't leave a
// fixture running for days, as B-704's silent one did.
const GUARD = [
  `const fakeParent = Number(process.env.FAKE_PARENT);`,
  `if (fakeParent) setInterval(() => { try { process.kill(fakeParent, 0); } catch { process.exit(1); } }, 250).unref();`,
].join("\n");
const SPECS = {
  specpass: [
    `import { rmSync } from "node:fs";`,
    `if (process.env.FAKE_REMOVE) rmSync(process.env.FAKE_REMOVE, { recursive: true });`,
    `const smoke = process.env.SMOKE === "1";`,
    `console.log("·  core › a step (1ms)");`,
    `console.log("PASS core (2ms)");`,
    `console.log(smoke ? "SKIP extra (smoke)" : "PASS extra (1ms)");`,
    `console.log(smoke ? "1/1 passed" : "2/2 passed");`,
  ].join("\n"),
  specfail: [
    `console.log("PASS fine (1ms)");`,
    `console.log("  - waiting for something with timeout 10000ms");`,
    `console.log("✗ broken › a soft step\\n  Error: soft");`,
    `console.log("FAIL broken\\n  Error: soft\\n  Error: the number");`,
    `console.log("warning: a soft one");`,
    `console.log("1/2 passed");`,
    `process.exitCode = 1;`,
  ].join("\n"),
  // One line per attempt in specbusy.pids: the worker's pid (the retry's is the second).
  specbusy: [
    `import { appendFileSync } from "node:fs";`,
    `appendFileSync(process.env.FAKE_STATE + "/specbusy.pids", process.pid + "\\n");`,
    `for (let i = 0; i < 300; i++) { console.log("tick " + i); await new Promise((r) => setTimeout(r, 200)); }`,
  ].join("\n"),
  specsilent: [
    `import { writeFileSync } from "node:fs";`,
    `writeFileSync(process.env.FAKE_STATE + "/specsilent.pid", String(process.pid));`,
    `await new Promise((r) => setTimeout(r, 80_000));`,
  ].join("\n"),
  specflaky: [
    `import { existsSync, writeFileSync } from "node:fs";`,
    `const f = process.env.FAKE_STATE + "/specflaky";`,
    `if (!existsSync(f)) { writeFileSync(f, "1"); console.log("FAIL flaky\\n  Error: browserType.launch: Timeout 180000ms exceeded.\\n0/1 passed"); process.exit(1); }`,
    `console.log("PASS flaky (1ms)\\n1/1 passed");`,
  ].join("\n"),
  // An assertion's own timeout, every time (RISA-1375): one line per attempt in specpoll.runs.
  specpoll: [
    `import { appendFileSync } from "node:fs";`,
    `appendFileSync(process.env.FAKE_STATE + "/specpoll.runs", "run\\n");`,
    `console.log("FAIL polls (timed out)\\n  Error: expect(received).toBe(expected)\\n  Timeout 15000ms exceeded while waiting on the predicate\\n  Error: locator.waitFor: Timeout 10000ms exceeded.\\n0/1 passed");`,
    `process.exitCode = 1;`,
  ].join("\n"),
  // Throws at module load, before any test (RISA-4442): one line per attempt in specimport.runs.
  specimport: [
    `import { appendFileSync } from "node:fs";`,
    `appendFileSync(process.env.FAKE_STATE + "/specimport.runs", "run\\n");`,
    `undefined.noindex();`,
  ].join("\n"),
  // A timing check (RISA-5521): one line per attempt in spectiming.runs; FAKE_LOAD, the load it leaves, fails it.
  spectiming: [
    `import { appendFileSync, writeFileSync } from "node:fs";`,
    `appendFileSync(process.env.FAKE_STATE + "/spectiming.runs", "run\\n");`,
    `const load = process.env.FAKE_LOAD;`,
    `if (load) writeFileSync(process.env.RISA_LOAD_FILE, load);`,
    `console.log(load ? "FAIL slow taps\\n0/1 passed" : "PASS taps (1ms)\\n1/1 passed");`,
    `process.exitCode = load ? 1 : 0;`,
  ].join("\n"),
  // Prints its last line and then never exits: commands/browser.sh stops it (never-exits yes).
  spechang: [`console.log("1/1 passed");`, `await new Promise((r) => setTimeout(r, 60_000));`].join("\n"),
  specslow: [
    `for (let i = 0; i < 240; i++) { console.log("tick " + i); await new Promise((r) => setTimeout(r, 250)); }`,
  ].join("\n"),
};

// check, cap, never-exits, e2e, timing. specbusy's cap counts Node's start as well as the
// check: at a load of 47 a start took over 4 s (B-446), so 15 leaves room for a
// loaded machine.
const MANIFEST = `# check cap never-exits e2e timing
specpass   30  no   yes
specfail   30  no   yes
specbusy   15  no   no
specsilent 90  no   no
specflaky  30  no   no
specpoll   30  no   no
specimport 30  no   no
spechang   30  yes  no
specslow   60  no   no
spectiming 30  no   no   yes
`;

// The sample's check-areas hook reads these (tools/check-areas.sh): first match wins.
const RULES = `db/*      @suite
web/a*    specflaky specpass
docs/*    -
gone/*    specgone
late/*    specpass
`;

let root, repo, env;

beforeAll(() => {
  root = realpathSync(tempDir("browser-test-"));
  repo = join(root, "repo");
  const files = {
    "tools/checks": MANIFEST,
    "tools/check-areas/rules": RULES,
    ".nvmrc": `${process.versions.node.split(".")[0]}\n`,
  };
  for (const [name, src] of Object.entries(SPECS))
    files[`tools/browser-checks/${name}.mjs`] = `${GUARD}\n${src}\n`;
  makeRepo(repo, { files });
  BROWSER = join(repo, "loops/commands/browser.sh");
  mkdirSync(join(root, "state"));
  // A check's state and wait (RISA-1710) are the outer check's, not these runs'.
  const { RISA_CONFIG: _, RISA_CHECK_STATE: _s, RISA_BROWSER_WAIT: _w, ...rest } = process.env;
  env = {
    ...rest,
    PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
    RISA_BROWSER_LEASES: join(root, "leases"),
    RISA_BROWSER_FLAKES: join(root, "flakes.log"),
    RISA_RUN_LOG: join(root, "run-log.jsonl"),
    // Generous, so a loaded machine's slow Node start isn't silence; the silent
    // check's test sets 2.
    RISA_BROWSER_SILENCE: "10",
    RISA_BROWSER_PAUSE: "0",
    RISA_BROWSER_BUSY: "100000",
    RISA_BROWSER_SUITE: "",
    RISA_BROWSER_SUITE_CAP: "",
    RISA_BROWSER_RETRY: "1",
    // A one-check run asks only its ceiling; off, so a suite's doesn't wait
    // on the real machine's load either (the busy-gate test sets it back).
    RISA_LOAD_GATE: "off",
    FAKE_STATE: join(root, "state"),
    FAKE_PARENT: String(process.pid),
  };
});

// The process groups this file's runs started (each run's bash leads its own).
const groups = new Set();
const groupAlive = (g) => {
  try {
    process.kill(-g, 0);
    return true;
  } catch {
    return false;
  }
};
const pidAlive = (p) => {
  try {
    process.kill(p, 0);
    return true;
  } catch {
    return false;
  }
};
const killGroups = () => {
  for (const g of groups) {
    try {
      process.kill(-g, "SIGKILL");
    } catch {
      // already gone
    }
  }
  groups.clear();
};
// A run killed outright (as the interrupt tests do) can't release its lease:
// drop the leases too, so the next test starts with none held.
afterEach(() => {
  killGroups();
  rmSync(env.RISA_BROWSER_LEASES, { recursive: true, force: true });
});
afterAll(() => {
  killGroups();
  rmSync(root, { recursive: true, force: true });
});

/** Waits for `ok()`, polling, for at most `ms`; returns its last answer. */
const until = async (ok, ms = 15_000) => {
  const end = Date.now() + scaledWait(ms);
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return ok();
};

// start ARGS → commands/browser.sh in its own process group; `done` resolves once it has
// exited and its output pipes have closed.
const start = (args, extra = {}) => {
  const child = spawn("bash", [BROWSER, ...args], {
    cwd: repo,
    env: { ...env, ...extra },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  groups.add(child.pid);
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
  const done = new Promise((resolve) =>
    child.once("close", (code, signal) => resolve({ stdout, stderr, status: code ?? signal })),
  );
  return { child, done };
};
const run = async (args, extra = {}) => {
  const started = Date.now();
  const { stdout, stderr, status } = await start(args, extra).done;
  return { out: `${stdout}${stderr}`, stdout, stderr, status, secs: (Date.now() - started) / 1000 };
};
const leasesLeft = () => {
  try {
    return readdirSync(env.RISA_BROWSER_LEASES).filter((n) => !n.startsWith("."));
  } catch {
    return [];
  }
};

// Each run starts Node a few times; under `pnpm check` that is slow.
const SLOW = { timeout: scaledWait(90_000) };

describe("a check's run", SLOW, () => {
  it("prints everything with --verbose, and releases its lease", async () => {
    const { out, status } = await run(["--verbose", "specpass"]);
    expect(status).toBe(0);
    expect(out).toMatch(/^PASS core /m);
    expect(out).toMatch(/Released browser lease/);
  });

  // The manifest's columns: the cap (2) is "kills a spec at its cap", e2e (4) is
  // "a suite"; never-exits (3) is this one.
  it("stops a never-exiting check after its last line, as the manifest says", async () => {
    // Read wrong, the spec would sit silent until a TIMEOUT.
    const { out, status } = await run(["--no-retry", "--verbose", "spechang"]);
    expect(status).toBe(0);
    expect(out).toMatch(/(?=.*stopped 2s\b)(?=.*spechang\.mjs)(?=.*1\/1 passed)/);
    expect(out).toMatch(/^■ spechang\.mjs: pass/m);
  });

  it("never lets --timeout cut a check below the manifest's cap in a suite (RISA-4951)", async () => {
    const { out } = await run(["--suite", "--no-retry", "--timeout", "1"], {
      RISA_BROWSER_SUITE: "specpass",
    });
    expect(out).toContain("suite cap 0m30s");
    expect(out).toMatch(/^■ specpass\.mjs: pass /m);
    expect(out).not.toContain("(--timeout)");
  });

  it("lets --timeout override the manifest's cap", async () => {
    const { out } = await run(["--no-retry", "--timeout", "1", "specbusy"]);
    expect(out).toMatch(/^TIMEOUT\b.*\b1s --timeout/m);
  });

  // RISA-4951: the retry ran out the caller's number a second time, the browser lease held.
  it("doesn't retry a check that ran out its --timeout", async () => {
    const { out, status } = await run(["--timeout", "1", "specbusy"]);
    expect(status, out).toBe(124);
    expect(out.match(/^TIMEOUT /gm), out).toHaveLength(1);
    expect(out).toMatch(/not retried\b.*--timeout/);
    expect(out).not.toMatch(/↻/);
  });

  it("releases its lease before it exits when it's TERMed mid-check", async () => {
    const { child, done } = start(["--no-retry", "specsilent"]);
    await until(() => leasesLeft().length > 0, 30_000);
    expect(leasesLeft()).toEqual(["1"]);
    child.kill("SIGTERM");
    expect((await done).status).toBe(143);
    expect(leasesLeft()).toEqual([]);
  });

  it("stops its check, worker and all, when it's TERMed while the check runs", async () => {
    const pidFile = join(env.FAKE_STATE, "specsilent.pid");
    rmSync(pidFile, { force: true });
    const { child, done } = start(["--no-retry", "specsilent"], { RISA_BROWSER_SILENCE: "60" });
    expect(await until(() => existsSync(pidFile), 60_000)).toBe(true);
    const worker = Number(readFileSync(pidFile, "utf8"));
    child.kill("SIGTERM");
    expect((await done).status).toBe(143);
    expect(await until(() => !pidAlive(worker))).toBe(true);
    // Nothing of the run is left in its group (the output filter included).
    expect(await until(() => !groupAlive(child.pid))).toBe(true);
  });
});

describe("a run that's interrupted or throws", SLOW, () => {
  // B-704: an interrupted run left the silent fixture's group (commands/browser.sh's
  // output filter and the check) alive for days, in a deleted temp repo.
  it("leaves no fixture behind when the test process that started it is killed", async () => {
    const pidFile = join(env.FAKE_STATE, "specsilent.pid");
    rmSync(pidFile, { force: true });
    // A stand-in for an interrupted Vitest worker: it starts the run (in its own
    // group, as this file does) and is then killed outright, with no cleanup.
    const wrapper = spawn(
      process.execPath,
      [
        "-e",
        `const { spawn } = require("node:child_process");
         const c = spawn("bash", process.argv.slice(1), { detached: true, stdio: ["ignore", "pipe", "pipe"],
           env: { ...process.env, FAKE_PARENT: String(process.pid) } });
         c.stdout.resume(); c.stderr.resume();
         console.log(c.pid);
         setInterval(() => {}, 1000);`,
        BROWSER,
        "--no-retry",
        "specsilent",
      ],
      // Silence and cap far off: only the fixture's own parent check can end it in time.
      { cwd: repo, env: { ...env, RISA_BROWSER_SILENCE: "600" }, stdio: ["ignore", "pipe", "inherit"] },
    );
    const group = Number(await new Promise((r) => wrapper.stdout.once("data", (d) => r(String(d).trim()))));
    groups.add(group);
    expect(await until(() => existsSync(pidFile), 60_000)).toBe(true);
    const worker = Number(readFileSync(pidFile, "utf8"));
    wrapper.kill("SIGKILL");
    expect(await until(() => !pidAlive(worker))).toBe(true);
    expect(await until(() => !groupAlive(group), 30_000)).toBe(true);
  });

  it("leaves no fixture's group alive when a test throws mid-run (afterEach kills it)", async () => {
    const pidFile = join(env.FAKE_STATE, "specsilent.pid");
    rmSync(pidFile, { force: true });
    let group = 0;
    const midRun = async () => {
      group = start(["--no-retry", "specsilent"], { RISA_BROWSER_SILENCE: "600" }).child.pid;
      await until(() => existsSync(pidFile), 60_000);
      throw new Error("mid-run");
    };
    await expect(midRun()).rejects.toThrow("mid-run");
    const worker = Number(readFileSync(pidFile, "utf8"));
    // Nothing stopped it: the run is still going when the test fails.
    expect(groupAlive(group) && pidAlive(worker)).toBe(true);
    killGroups(); // what afterEach does after every test
    expect(await until(() => !pidAlive(worker))).toBe(true);
    expect(await until(() => !groupAlive(group))).toBe(true);
  });
});

describe("one spec", SLOW, () => {
  // The lines that matter, not a count (B-573: a third line under load, never
  // captured; not the load gate's, which a one-spec run never reaches). The
  // output is in each message, so a failure says what any stray line was.
  const cleanSpec = (out, status) => {
    expect(status, out).toBe(0);
    const lines = out.trim().split("\n");
    expect(lines[0], out).toMatch(/^▶ specpass\.mjs .* cap 30s/);
    expect(
      lines.filter((l) => l.startsWith("■ ")),
      out,
    ).toEqual([expect.stringMatching(/^■ specpass\.mjs: pass \(exit 0\)/)]);
    // Trimmed: none of the log's own lines (verbose's PASS, steps, tally).
    expect(out, out).not.toMatch(/^(PASS|SKIP|·|Running \d|\d+\/\d+ passed)/m);
    expect(
      lines.filter((l) => l.startsWith("▶ ")),
      out,
    ).toHaveLength(1);
  };

  it("passes a clean check through the hook, printing only its ▶ and ■ lines", async () => {
    const { out, status } = await run(["specpass"]);
    cleanSpec(out, status);
    expect(leasesLeft()).toEqual([]);
  });

  it("prints the same for a clean spec with the load gate busy (one spec never waits on it)", async () => {
    const loadFile = join(root, "busy-load");
    // Under the ceiling on any machine: over it the wait is another (RISA-6305).
    writeFileSync(loadFile, "3 3 3\n");
    const busy = {
      RISA_LOAD_GATE: "",
      RISA_LOAD_FILE: loadFile,
      RISA_LOAD_BUSY: "1",
      RISA_LOAD_WAIT: "1",
      RISA_LOAD_POLL: "1",
    };
    const one = await run(["specpass"], busy);
    cleanSpec(one.out, one.status);
    expect(one.out).not.toMatch(/\bbusy\b|\bload\b.*(dropped|Gave up)|Gave up.*\bload\b/);
    // The gate is busy: a suite (which does wait on it) says so.
    const suite = await run(["--suite"], { ...busy, RISA_BROWSER_SUITE: "specpass" });
    expect(suite.out).toMatch(/\bbusy\b(?=.*\bload 3\b)(?=.*over 1\b)/);
    expect(suite.out).toMatch(/^Gave up\b(?=.*\bload\b)(?=.*\b\d+s\b)/m);
  });

  it.each([
    ["suite", ["--suite"]],
    ["named check", ["specpass"]],
  ])(
    "starts no %s while the load is over the ceiling, whatever the ordinary limit (RISA-6305)",
    async (_, args) => {
      const loadFile = join(root, "ceiling-load");
      writeFileSync(loadFile, "9000 8000 7000\n");
      const r = start(args, {
        RISA_BROWSER_SUITE: "specpass",
        RISA_LOAD_GATE: "",
        RISA_LOAD_FILE: loadFile,
        RISA_LOAD_BUSY: "10000",
        RISA_LOAD_WAIT: "600",
        RISA_LOAD_POLL: "0.2",
        RISA_LEASE_ROOT: join(root, "ceiling-leases"),
      });
      let out = "";
      r.child.stdout.on("data", (d) => (out += d));
      expect(await until(() => /\bload 8000\b.*\bwaiting\b/.test(out), 60_000), out).toBe(true);
      await new Promise((res) => setTimeout(res, 1000));
      expect(out).not.toMatch(/^▶ specpass\b/m);
      writeFileSync(loadFile, "1 1 1\n");
      const { stdout, status } = await r.done;
      expect(status, stdout).toBe(0);
      expect(stdout).toMatch(/^▶ specpass\b/m);
    },
  );

  it("logs a PASS line per test and step, and the tally", async () => {
    const { out } = await run(["--verbose", "specpass"]);
    expect(out).toMatch(/^· {2}core › a step \(/m);
    expect(out).toMatch(/^PASS core \(/m);
    expect(out).toMatch(/^PASS extra \(/m);
    expect(out).toMatch(/^2\/2 passed$/m);
  });

  it("shows FAIL lines with their errors, and doesn't retry a plain failure (a call log's timeout isn't contention)", async () => {
    const { out, status } = await run(["specfail"]);
    expect(status).toBe(1);
    expect(out).toMatch(/^✗ broken › a soft step\n {2}Error: soft/m);
    expect(out).toMatch(/^FAIL broken\n {2}Error: soft[\s\S]* {2}Error: the number/m);
    expect(out).toMatch(/^warning: a soft one$/m);
    expect(out).not.toMatch(/PASS fine/);
    expect(out).toMatch(/not retried\b.*contention/);
    expect(out).toMatch(/^■ specfail\.mjs: FAIL \(exit 1\)/m);
  });

  it("runs only @smoke tests in smoke mode, and says which it skipped", async () => {
    const { out, status } = await run(["--smoke", "--verbose", "specpass"]);
    expect(status).toBe(0);
    expect(out).toMatch(/· smoke$/m);
    expect(out).toMatch(/^PASS core /m);
    expect(out).toMatch(/^SKIP extra \(smoke\)$/m);
    expect(out).toMatch(/^1\/1 passed$/m);
  });

  // The cap counts Node's start (see MANIFEST), so this runs
  // with each Node process held 2.5 s at start, which alone is past the old 4 s
  // cap; the waits that follow are on events (a worker's pid gone), not a sleep.
  it("kills a spec at its cap, worker and all, and retries it once", { timeout: 150_000 }, async () => {
    const pids = join(env.FAKE_STATE, "specbusy.pids");
    rmSync(pids, { force: true });
    const slow = join(root, "slow-start.mjs");
    writeFileSync(slow, "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500);\n");
    const { out, status } = await run(["specbusy"], {
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import ${slow}`.trim(),
      RISA_BROWSER_SILENCE: "60",
    });
    expect(status, out).toBe(124);
    expect(out.match(/^TIMEOUT\b.*\b15s\b.*$/gm), out).toHaveLength(2);
    expect(out).toMatch(/^↻ retrying specbusy\.mjs once/m);
    expect(out).not.toMatch(/tick/);
    // Both attempts reached the spec (the second line is the retry's), and both workers are gone.
    const workers = readFileSync(pids, "utf8").trim().split("\n").map(Number);
    expect(workers, out).toHaveLength(2);
    for (const w of workers) expect(await until(() => !pidAlive(w)), `worker ${w}`).toBe(true);
    expect(leasesLeft()).toEqual([]);
  });

  it("kills a silent spec at the silence limit", async () => {
    const { out, status, secs } = await run(["--no-retry", "specsilent"], { RISA_BROWSER_SILENCE: "5" });
    expect(status).toBe(124);
    expect(out).toMatch(/^TIMEOUT\b(?=.*silent)(?=.*\b5s\b)/m);
    expect(secs).toBeLessThan(40);
  });

  it("runs a spec failing on an expect.poll timeout at a load under the limit once", async () => {
    const runs = join(env.FAKE_STATE, "specpoll.runs");
    rmSync(runs, { force: true });
    const { out, status } = await run(["specpoll"]);
    expect(status).toBe(1);
    expect(readFileSync(runs, "utf8")).toBe("run\n");
    expect(out).toMatch(/not retried\b(?=.*contention)(?=.*\bload \d+→\d+)(?=.*under 100000\b)/);
    expect(out).not.toMatch(/↻/);
  });

  it("retries a launch timeout once, saying why, and records its pass on the retry as FLAKY", async () => {
    const { out, status } = await run(["specflaky"]);
    expect(status).toBe(0);
    expect(out).toMatch(/^FAIL flaky\n {2}Error: browserType\.launch: Timeout 180000ms exceeded/m);
    expect(out.match(/^↻ .*$/gm)).toEqual([
      expect.stringMatching(/^↻ (?=.*specflaky\.mjs)(?=.*Timeout 180000ms)/),
    ]);
    expect(out).toMatch(/^■ specflaky\.mjs: FLAKY/m);
    expect(readFileSync(env.RISA_BROWSER_FLAKES, "utf8")).toMatch(/\tspecflaky\.mjs\t/);
  });
});

// A busy load (RISA_LOAD_FILE over RISA_BROWSER_BUSY) is a sign of contention, so
// any failure under it would retry after the load wait (RISA-4442).
describe("a failure under a busy load", SLOW, () => {
  let loadFile;
  const busyLoad = () => {
    loadFile = join(root, "retry-load");
    writeFileSync(loadFile, "99 99 99\n");
    return { RISA_LOAD_FILE: loadFile, RISA_BROWSER_BUSY: "50", RISA_BROWSER_LOAD_POLL: "1" };
  };

  it("fails a spec that throws at import once, with no load wait and no retry", async () => {
    const runs = join(env.FAKE_STATE, "specimport.runs");
    rmSync(runs, { force: true });
    const { out, status } = await run(["specimport"], busyLoad());
    expect(status, out).toBe(1);
    expect(readFileSync(runs, "utf8"), out).toBe("run\n");
    expect(out).toMatch(/not retried\b.*TypeError/);
    expect(out).not.toMatch(/Waiting|↻/);
  });

  it("retries a timed-out spec once the load drops", async () => {
    const extra = busyLoad();
    const r = start(["specbusy"], { ...extra, RISA_BROWSER_SILENCE: "60" });
    let out = "";
    r.child.stdout.on("data", (d) => (out += d));
    expect(await until(() => /^Waiting\b.*\bload\b/m.test(out), 60_000), out).toBe(true);
    // Still waiting while the load stays up: no retry yet.
    await new Promise((res) => setTimeout(res, 2000));
    expect(out).not.toMatch(/↻/);
    writeFileSync(loadFile, "1 1 1\n");
    const { stdout, status } = await r.done;
    expect(status, stdout).toBe(124);
    expect(stdout).toMatch(/^↻ (?=.*specbusy\.mjs)(?=.*load 99→99)(?=.*over 50\b)/m);
    expect(stdout.match(/^TIMEOUT\b.*\b15s\b.*$/gm), stdout).toHaveLength(2);
  });
});

// Its lease is a quiet run's: it holds the others off and waits for the load (RISA-5521).
describe("a timing check", SLOW, () => {
  let loadFile, runs;
  const at = (load, extra = {}) => {
    loadFile = join(root, "timing-load");
    writeFileSync(loadFile, `${load} ${load} ${load}\n`);
    runs = join(env.FAKE_STATE, "spectiming.runs");
    rmSync(runs, { force: true });
    return {
      RISA_LOAD_GATE: "",
      // The lease reads the load from a file of its own name.
      RISA_LOAD_FILE: loadFile,
      RISA_LEASE_LOAD_FILE: loadFile,
      RISA_LEASE_POLL: "1",
      RISA_LOAD_WAIT: "0",
      RISA_BROWSER_TIMING_LOAD: "10",
      RISA_BROWSER_LOAD_POLL: "1",
      ...extra,
    };
  };
  const attempts = () => (existsSync(runs) ? readFileSync(runs, "utf8").trim().split("\n").length : 0);

  it("isn't run on a machine that stays busy, and says so", async () => {
    const { out, status } = await run(["spectiming"], at(99, { RISA_LEASE_QUIET_MAX: "1" }));
    expect(status, out).toBe(75);
    expect(out).toMatch(/^■ spectiming\.mjs: NOT-RUN\b(?=.*load.* 99\b)(?=.*over 10\b)/m);
    expect(attempts()).toBe(0);
    expect(leasesLeft()).toEqual([]);
  });

  it("runs at a load of the machine's cores at most, as queueing counts them", async () => {
    const few = { RISA_BROWSER_TIMING_LOAD: "", RISA_LEASE_CORES: "4", RISA_LEASE_QUIET_MAX: "1" };
    const { out, status } = await run(["spectiming"], at(4.5, few));
    expect(status, out).toBe(75);
    expect(attempts()).toBe(0);
    const { out: ran, status: passed } = await run(["spectiming"], at(4, few));
    expect(passed, ran).toBe(0);
    expect(attempts()).toBe(1);
  });

  it("waits for the load to fall, then runs", async () => {
    const extra = at(99, { RISA_LEASE_QUIET_MAX: "600" });
    const r = start(["spectiming"], extra);
    let out = "";
    for (const s of [r.child.stdout, r.child.stderr]) s.on("data", (d) => (out += d));
    expect(await until(() => /\bwaiting\b.*1-minute load/.test(out), 60_000), out).toBe(true);
    expect(attempts()).toBe(0);
    writeFileSync(loadFile, "1 1 1\n");
    const { stdout, status } = await r.done;
    expect(status, stdout).toBe(0);
    expect(stdout).toMatch(/^■ spectiming\.mjs: pass/m);
    expect(attempts()).toBe(1);
  });

  it("isn't retried, whatever sign of contention its failure shows", async () => {
    const { out, status } = await run(
      ["spectiming"],
      at(1, { FAKE_LOAD: "99 99 99\n", RISA_BROWSER_BUSY: "50" }),
    );
    expect(status, out).toBe(1);
    expect(attempts()).toBe(1);
  });

  it.each([
    ["named", ["specpass", "spectiming"]],
    ["in a suite", ["--suite"]],
  ])("fails the run when its wait breaks, after another check's pass: %s", async (_how, args) => {
    const [tmp, log, table] = ["going-tmp", "broken-wait.jsonl", "broken-wait.tsv"].map((f) => join(root, f));
    mkdirSync(tmp);
    rmSync(log, { force: true });
    // The first check takes the folder a take's answer needs.
    const extra = at(1, { TMPDIR: tmp, FAKE_REMOVE: tmp, RISA_RUN_LOG: log });
    const suite = { RISA_BROWSER_SUITE: "specpass spectiming", RISA_BROWSER_RESULTS: table };
    const { out, status } = await run(args, { ...extra, ...suite });
    expect(status, out).toBe(1);
    const results = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(results.map((r) => [r.check, r.result])).toEqual([
      ["specpass", "pass"],
      ["spectiming", "fail"],
    ]);
    if (args[0] === "--suite")
      expect(readFileSync(table, "utf8")).toBe("specpass\tpass\t0\nspectiming\tFAIL\t0\n");
    expect(attempts()).toBe(0);
    expect(leasesLeft()).toEqual([]);
  });

  it("is a suite's row of its own, the checks beside it run as ever", async () => {
    const results = join(root, "timing-results.tsv");
    const { out, status } = await run(
      ["--suite"],
      at(99, {
        RISA_LEASE_QUIET_MAX: "1",
        RISA_BROWSER_SUITE: "specpass spectiming specpass",
        RISA_BROWSER_RESULTS: results,
      }),
    );
    expect(status, out).toBe(1);
    expect(readFileSync(results, "utf8")).toBe(
      "specpass\tpass\t0\nspectiming\tNOT-RUN\t0\nspecpass\tpass\t0\n",
    );
    expect(attempts()).toBe(0);
    expect(leasesLeft()).toEqual([]);
  });
});

describe("a suite", SLOW, () => {
  it("appends each check's result for CI's browser job", async () => {
    const results = join(root, "results.tsv");
    await run(["--suite", "--no-retry"], { RISA_BROWSER_RESULTS: results });
    expect(readFileSync(results, "utf8")).toBe("specpass\tpass\t0\nspecfail\tFAIL\t0\n");
  });

  it("runs the manifest's e2e checks in order, then a table", async () => {
    const { out, status } = await run(["--suite"]);
    expect(status).toBe(1);
    expect(out).toMatch(/(?=.*\b2 checks)(?=.*cap 1m00s)(?=.*specpass specfail)/);
    expect(out).toMatch(/^specpass\.mjs +pass /m);
    expect(out).toMatch(/^specfail\.mjs +FAIL /m);
    expect(out).toMatch(/1\/2 passed/);
  });

  it("stops at the suite cap and lists the rest as not run", async () => {
    const { out, status } = await run(["--suite"], {
      RISA_BROWSER_SUITE: "specpass specslow specpass",
      RISA_BROWSER_SUITE_CAP: "15",
    });
    expect(status).toBe(1);
    expect(out).toMatch(/^TIMEOUT\b.* ([1-9]|1[0-5])s suite cap/m);
    expect(out).toMatch(/not retried\b.*suite cap/);
    expect(out).toMatch(/^specslow\.mjs +TIMEOUT /m);
    expect(out).toMatch(/^specpass\.mjs +NOT-RUN /m);
    expect(out).toMatch(/(?=.*1\/3 passed)(?=.*\b1 not run)(?=.*cap 0m15s)/);
    expect(leasesLeft()).toEqual([]);
  });
});

// --changed --list through the sample's check-areas hook (tools/check-areas.sh and
// RULES): what the gate makes of its answers.
describe("--changed", SLOW, () => {
  const list = async (files) => {
    for (const f of files) {
      mkdirSync(dirname(join(repo, f)), { recursive: true });
      writeFileSync(join(repo, f), "changed\n");
    }
    try {
      return await run(["--changed", "--base", "HEAD", "--list"]);
    } finally {
      for (const f of files) rmSync(join(repo, f.split("/")[0]), { recursive: true, force: true });
    }
  };

  it("lists each file's checks and the checks needed, in the manifest's order", async () => {
    const { out, status } = await list(["web/a.ts", "docs/x.md"]);
    expect(status, out).toBe(0);
    expect(out).toMatch(/^Changed since HEAD\b.*\b2 file/m);
    // The commit it compared with, worked out from the base.
    const base = String(
      runGroup("git", ["-C", repo, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).stdout,
    ).trim();
    expect(base).toMatch(/^[0-9a-f]{4,}$/);
    expect(out.split("\n").find((l) => l.startsWith("Changed since"))).toContain(base);
    expect(out).toMatch(/^ {2}web\/a\.ts +specflaky specpass$/m);
    expect(out).toMatch(/^ {2}docs\/x\.md +-$/m);
    expect(out).toMatch(/^Checks needed: specpass specflaky$/m);
    expect(leasesLeft()).toEqual([]);
  });

  it("adds the lean set for @suite, warns about an unmapped file with the hook's default, and skips a check the tree hasn't", async () => {
    const { out, status } = await list(["db/0099.sql", "other/x.txt", "gone/a.txt"]);
    expect(status, out).toBe(0);
    expect(out).toMatch(/lean set/);
    expect(out).toMatch(/(?=.*tools\/check-areas\/)(?=.*other\/x\.txt)/);
    expect(out).toMatch(/running specpass\b/);
    expect(out).toMatch(/skipping specgone\b/);
    expect(out).toMatch(/^Checks needed: specpass specfail$/m);
  });

  // RISA-6072: a pin bump of two files had the whole lean set run.
  it("needs nothing for a move of the Risa pin alone, and the file's rule once a package moves with it", async () => {
    const manifest = (risa, other) =>
      `${JSON.stringify({ name: "sample", devDependencies: { risa, other } })}\n`;
    const lock = (risa) =>
      `importers:\n  .:\n    devDependencies:\n      other:\n        version: 1.0.0\n      risa:\n        version: ${risa}\n`;
    const git = (...args) => String(runGroup("git", ["-C", repo, ...args], { encoding: "utf8" }).stdout);
    const write = (risa, other) => {
      writeFileSync(join(repo, "package.json"), manifest(risa, other));
      writeFileSync(join(repo, "pnpm-lock.yaml"), lock(risa));
    };
    const config = join(repo, "risa.json");
    const pinned = (risaVersion) =>
      writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), risaVersion }));
    const rules = join(repo, "tools/check-areas/rules");
    const was = git("rev-parse", "HEAD").trim();
    const listed = () => run(["--changed", "--base", "HEAD", "--list"]);
    try {
      writeFileSync(rules, `package.json @suite\npnpm-lock.yaml @suite\n${RULES}`);
      write("v0.1.0", "1.0.0");
      pinned("0.1.0");
      git("add", "-A");
      git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "pins");
      write("v0.2.0", "1.0.0");
      const pin = await listed();
      expect(pin.status, pin.out).toBe(0);
      expect(pin.out).toMatch(/^ {2}package\.json +- \(the Risa pin alone\)$/m);
      expect(pin.out).toMatch(/^ {2}pnpm-lock\.yaml +- \(the Risa pin alone\)$/m);
      expect(pin.out).toMatch(/No browser checks needed for these changes\./);
      // The project's config beside it keeps its rule, its pin moved too.
      writeFileSync(rules, `risa.json @suite\npackage.json @suite\npnpm-lock.yaml @suite\n${RULES}`);
      pinned("0.2.0");
      const beside = await listed();
      expect(beside.out).toMatch(/^ {2}risa\.json +@suite$/m);
      expect(beside.out).toMatch(/^ {2}package\.json +- \(the Risa pin alone\)$/m);
      pinned("0.1.0");
      write("v0.2.0", "2.0.0");
      const more = await listed();
      expect(more.out).toMatch(/^ {2}package\.json +@suite$/m);
      expect(more.out).toMatch(/^Checks needed: specpass specfail$/m);
    } finally {
      git("reset", "-q", "--hard", was);
    }
  });

  it("needs nothing when no file needs a check", async () => {
    const { out, status } = await list(["docs/y.md"]);
    expect(status, out).toBe(0);
    expect(out).toMatch(/No browser checks\b/);
  });
});

describe("the hook's run", SLOW, () => {
  it("gets the check's name and the extra args after --", async () => {
    const log = join(root, "hook.log");
    const { status } = await run(["specpass", "a.mjs"], { SAMPLE_BROWSER_LOG: log });
    expect(status).toBe(0);
    expect(readFileSync(log, "utf8")).toBe("run specpass a.mjs\n");
  });

  // RISA-1366: `browser roundtrip first-sync` ran only roundtrip and passed.
  it("runs each check the manifest names, in turn, each with its own ■ line", async () => {
    const log = join(root, "hook-two.log");
    const { out, status } = await run(["specpass", "spechang", "a.mjs"], { SAMPLE_BROWSER_LOG: log });
    expect(status, out).toBe(0);
    expect(out.split("\n").filter((l) => l.startsWith("■ "))).toEqual([
      expect.stringMatching(/^■ specpass\.mjs: pass/),
      expect.stringMatching(/^■ spechang\.mjs: pass/),
    ]);
    // A word that names no check still reaches each check.
    expect(readFileSync(log, "utf8")).toBe("run specpass a.mjs\nrun spechang a.mjs\n");
    expect(leasesLeft()).toEqual([]);
  });

  it("fails the call when the second check fails", async () => {
    const { out, status } = await run(["--no-retry", "specpass", "specfail"]);
    expect(status, out).not.toBe(0);
    expect(out).toMatch(/^■ specpass\.mjs: pass/m);
    expect(out).toMatch(/^■ specfail\.mjs: FAIL/m);
  });

  it("names the checks it has when asked for one it hasn't", async () => {
    const { out, status } = await run(["nosuch"]);
    expect(status).not.toBe(0);
    expect(out).toMatch(/(?=.*\bnosuch\b)(?=.*\bspec)/);
  });
});

// RISA-1335: the gate's own options stand anywhere, so the handbook's order
// (`browser <check> --dev`) works; only what follows a `--` is the runner's.
describe("the gate's options after the check", SLOW, () => {
  // A .loops worktree with a stack (the sample stub's .sample-stack), so --dev
  // picks the server: the stub logs each serve call.
  let wt, devEnv, calls;
  beforeAll(() => {
    wt = join(repo, ".loops", "dev-1");
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "slice/dev/1", wt]);
    writeFileSync(
      join(wt, ".sample-stack"),
      "slot=1\nproject=sample-loop1\nweb_port=5991\nurl=http://localhost:5991\n",
    );
    // In the repo (ignored, under .loops), since the stub finds the worktrees from its config's folder.
    const cfgDir = join(repo, ".loops", "dev-config");
    mkdirSync(cfgDir);
    const config = stubHookConfig(cfgDir, { base: SAMPLE_CONFIG });
    calls = join(root, "dev-calls.log");
    devEnv = { RISA_CONFIG: config, SAMPLE_STACK_STATE: join(root, "dev-stack"), SAMPLE_STACK_LOG: calls };
  });
  const runIn = async (args, extra) => {
    const child = spawn("bash", [BROWSER, ...args], {
      cwd: wt,
      env: { ...env, ...devEnv, ...extra },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    groups.add(child.pid);
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (out += d));
    const status = await new Promise((resolve) =>
      child.once("close", (code, signal) => resolve(code ?? signal)),
    );
    return { out, status };
  };

  for (const args of [
    ["specpass", "--dev"],
    ["--dev", "specpass"],
  ]) {
    it(`runs \`${args.join(" ")}\` against the dev server, no --dev reaching the runner`, async () => {
      const log = join(root, `dev-hook-${args[0]}.log`);
      rmSync(calls, { force: true });
      const { out, status } = await runIn(args, { SAMPLE_BROWSER_LOG: log });
      expect(status, out).toBe(0);
      expect(out).toMatch(/■ specpass\.mjs: pass/);
      expect(readFileSync(calls, "utf8")).toMatch(/^serve dev-1 --dev$/m);
      expect(readFileSync(calls, "utf8")).not.toMatch(/--built/);
      expect(readFileSync(log, "utf8")).toBe("run specpass\n");
    });
  }

  it("passes everything after -- to the runner untouched", async () => {
    const log = join(root, "dev-hook-dashdash.log");
    const { out, status } = await run(["specpass", "--", "--dev", "x"], { SAMPLE_BROWSER_LOG: log });
    expect(status, out).toBe(0);
    expect(readFileSync(log, "utf8")).toBe("run specpass --dev x\n");
  });

  it("reads its other options after the check too", async () => {
    const log = join(root, "dev-hook-opts.log");
    const { out, status } = await run(["specpass", "--smoke", "--no-retry", "--timeout", "20", "a.mjs"], {
      SAMPLE_BROWSER_LOG: log,
    });
    expect(status, out).toBe(0);
    expect(out).toMatch(/cap 20s/);
    expect(readFileSync(log, "utf8")).toBe("run specpass a.mjs\n");
  });
});

describe("the run log", SLOW, () => {
  it("records a pass, a flaky pass and a failure, each with its result", async () => {
    const log = join(root, "results-run-log.jsonl");
    const state = join(root, "results-state");
    mkdirSync(state);
    const extra = { RISA_RUN_LOG: log, FAKE_STATE: state };
    expect((await run(["specpass"], extra)).status).toBe(0);
    expect((await run(["specflaky"], extra)).status).toBe(0);
    expect((await run(["--no-retry", "specfail"], extra)).status).not.toBe(0);
    const events = readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(events.map((e) => [e.kind, e.check, e.result, e.retried])).toEqual([
      ["browser", "specpass", "pass", false],
      ["browser", "specflaky", "flaky", true],
      ["browser", "specfail", "fail", false],
    ]);
    for (const e of events) {
      expect(e.mode).toBe("one");
      expect(e.seconds).toBeGreaterThanOrEqual(0);
    }
  });
});

// RISA-2000: a run's start (the server, the --changed diff, the load gate) took no
// lease, so `lease wait browser` begun then found no run and printed an older result.
describe("a run not yet holding its lease", SLOW, () => {
  const unleased = () => {
    const d = join(env.RISA_BROWSER_LEASES, ".unleased");
    return existsSync(d) ? readdirSync(d).filter((p) => existsSync(join(d, p, "name"))) : [];
  };
  const event = (worktree, check, result) =>
    JSON.stringify({ time: "2026-11-28T10:00:00Z", kind: "browser", check, result, worktree }) + "\n";
  // waitFor(worktree, extra) → `lease.sh wait browser` on the repo's copy, its output and exit.
  const waitFor = (worktree, extra) => {
    const child = spawnGroup(
      "bash",
      [join(repo, "loops/lease.sh"), "wait", "browser", "--worktree", worktree, "--timeout", "60"],
      { cwd: repo, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] },
    );
    const w = { child, out: "" };
    child.stdout.setEncoding("utf8").on("data", (d) => (w.out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (w.out += d));
    w.exit = new Promise((r) => child.once("close", (code, signal) => r(code ?? signal)));
    return w;
  };

  it("is waited for from its start, and the wait prints its result, not an older one", async () => {
    const load = join(root, "late-load");
    writeFileSync(load, "99 99 99\n");
    const extra = {
      RISA_RUN_LOG: join(root, "late-run-log.jsonl"),
      RISA_LOAD_GATE: "",
      RISA_LOAD_FILE: load,
      RISA_LOAD_BUSY: "1",
      RISA_LOAD_WAIT: "60",
      RISA_LOAD_POLL: "1",
    };
    mkdirSync(join(repo, "late"), { recursive: true });
    writeFileSync(join(repo, "late/x.ts"), "changed\n");
    // An older run's result, recorded before this one starts (the sample's checkout is main).
    writeFileSync(extra.RISA_RUN_LOG, event("main", "old", "fail"));
    try {
      const r = start(["--changed", "--base", "HEAD"], extra);
      // Held at the load gate, before its take: its record is there, its lease isn't.
      expect(await until(() => unleased().length === 1, 30_000)).toBe(true);
      expect(leasesLeft()).toEqual([]);
      const name = readFileSync(join(env.RISA_BROWSER_LEASES, ".unleased", unleased()[0], "name"), "utf8");
      const wt = /^worktree=(.*)$/m.exec(name)[1];
      expect(wt).toBe("main");
      const w = waitFor(wt, extra);
      expect(await until(() => w.out.includes(`for ${wt}'s browser:`))).toBe(true);
      await new Promise((res) => setTimeout(res, 1500));
      expect(w.child.exitCode).toBeNull();
      writeFileSync(load, "0 0 0\n");
      const { status } = await r.done;
      expect(status).toBe(0);
      expect(await w.exit, w.out).toBe(0);
      expect(w.out).toContain("  specpass: pass\n");
      expect(w.out).not.toContain('"check":"old"');
      expect(unleased()).toEqual([]);
    } finally {
      rmSync(join(repo, "late"), { recursive: true, force: true });
    }
  });

  it("records a result when it needs no checks, so a wait begun at its start reads one", async () => {
    // The check-areas hook waits for a go-file, holding the run past its mark.
    const go = join(root, "none-go");
    const cfgDir = join(repo, ".loops", "none-config");
    mkdirSync(cfgDir, { recursive: true });
    const cfg = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    cfg.hooks.checkAreas = `while [ ! -f '${go}' ] && [ -d '${root}' ]; do sleep 0.05; done; bash tools/check-areas.sh`;
    const config = join(cfgDir, basename(SAMPLE_CONFIG));
    writeFileSync(config, `${JSON.stringify(cfg, null, 2)}\n`);
    const extra = { RISA_CONFIG: config, RISA_RUN_LOG: join(root, "none-run-log.jsonl") };
    writeFileSync(extra.RISA_RUN_LOG, event("main", "old", "fail"));
    mkdirSync(join(repo, "docs"), { recursive: true });
    writeFileSync(join(repo, "docs/z.md"), "changed\n");
    try {
      const r = start(["--changed", "--base", "HEAD"], extra);
      expect(await until(() => unleased().length === 1, 30_000)).toBe(true);
      const w = waitFor("main", extra);
      expect(await until(() => w.out.includes("for main's browser:"))).toBe(true);
      writeFileSync(go, "");
      const { status, stdout } = await r.done;
      expect(status, stdout).toBe(0);
      expect(stdout).toMatch(/No browser checks\b/);
      expect(await w.exit, w.out).toBe(0);
      expect(w.out).toContain("  (none): none\n");
      expect(w.out).not.toContain('"check":"old"');
    } finally {
      rmSync(join(repo, "docs"), { recursive: true, force: true });
      rmSync(cfgDir, { recursive: true, force: true });
    }
  });

  it("leaves no lease when it's TERMed mid-take, its start's record still there", async () => {
    const marker = join(root, "mid-take");
    const { child, done } = start(["specpass"], { RISA_LEASE_TEST_PAUSE: marker });
    expect(await until(() => existsSync(marker), 30_000)).toBe(true);
    expect(unleased()).toHaveLength(1);
    child.kill("SIGTERM");
    expect((await done).status).toBe(143);
    expect(leasesLeft()).toEqual([]);
    expect(unleased()).toEqual([]);
  });

  it("leaves no record when it dies before its take, so a wait gives the last result at once", async () => {
    const extra = { RISA_RUN_LOG: join(root, "dead-run-log.jsonl") };
    writeFileSync(extra.RISA_RUN_LOG, event("main", "old", "pass"));
    const { status, out } = await run(["--changed", "--base", "no-such-ref"], extra);
    expect(status, out).not.toBe(0);
    expect(out).toMatch(/\bno-such-ref\b/);
    expect(unleased()).toEqual([]);
    const w = waitFor("main", extra);
    expect(await w.exit, w.out).toBe(0);
    expect(w.out).toMatch(/\bmain\b.*\bno browser lease/);
    expect(w.out).toContain("  old: pass\n");
  });
});

// RISA-1710: a full check gave up after 20 minutes waiting for a browser lease
// that a test-budget check held for 24; inside a check the take waits an hour.
describe("a take while every browser lease is held", SLOW, () => {
  // Both leases held by a live holder (a sleep this test started).
  const holdBoth = () => {
    const sleeper = spawnGroup("sleep", ["120"], { stdio: "ignore" });
    groups.add(sleeper.pid);
    for (const n of [1, 2]) {
      mkdirSync(join(env.RISA_BROWSER_LEASES, String(n)), { recursive: true });
      writeFileSync(
        join(env.RISA_BROWSER_LEASES, String(n), "name"),
        `kind=browser\nworktree=holder-${n}\ncheck=specpass\npid=${sleeper.pid}\n`,
      );
    }
  };
  // extra → { r, out() }: a one-check run started with extra env, its output so far.
  const begin = (extra) => {
    const r = spawnGroup("bash", [BROWSER, "specpass"], {
      cwd: repo,
      env: { ...env, RISA_BROWSER_POLL: "0.5", ...extra },
      stdio: ["ignore", "pipe", "pipe"],
    });
    groups.add(r.pid);
    let out = "";
    r.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    r.stderr.setEncoding("utf8").on("data", (d) => (out += d));
    const done = new Promise((res) => r.once("close", (code, signal) => res(code ?? signal)));
    return { done, out: () => out, pid: r.pid };
  };
  const limitOf = async (extra) => {
    holdBoth();
    const r = begin(extra);
    expect(await until(() => /waiting \(up to /.test(r.out()), 30_000)).toBe(true);
    return r
      .out()
      .match(/waiting \(up to (\d+)m(\d+)s\)/)
      .slice(1);
  };

  it("waits an hour inside a check, 20 minutes outside one", async () => {
    const state = join(root, "check-state");
    mkdirSync(state, { recursive: true });
    expect(await limitOf({ RISA_CHECK_STATE: state })).toEqual(["60", "00"]);
    killGroups();
    expect(await limitOf({})).toEqual(["20", "00"]);
  });

  it("fails, and isn't refused, when its take breaks", async () => {
    holdBoth();
    const r = begin({});
    expect(await until(() => /waiting \(up to /.test(r.out()), 30_000)).toBe(true);
    const under = runGroup("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8" }).stdout.split(
      "\n",
    );
    const take = under.find(
      (l) => l.trim().split(/\s+/)[1] === String(r.pid) && l.includes("queueing/lease.ts"),
    );
    process.kill(Number(take?.trim().split(/\s+/)[0]), "SIGKILL");
    expect(await r.done).toBe(1);
  });

  it.each([
    ["inside a check", true],
    ["outside one", false],
  ])("gives up after an explicit RISA_BROWSER_WAIT %s, naming the holders", async (_, inCheck) => {
    holdBoth();
    const state = join(root, "check-state");
    mkdirSync(state, { recursive: true });
    const r = begin({ RISA_BROWSER_WAIT: "5", ...(inCheck ? { RISA_CHECK_STATE: state } : {}) });
    expect(await r.done).toBe(75);
    expect(r.out()).toMatch(/^Gave up\b(?=.*\b0m0[5-9]s\b)(?=.*browser lease)/m);
    expect(r.out()).toMatch(/holder-1/);
    expect(r.out()).toMatch(/holder-2/);
  });
});
