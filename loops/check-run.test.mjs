// check-run.sh (what risa check runs inside the lease): one log line per run,
// pass or fail, with a stub command; the load gate's wait before it (a stubbed
// load: a file the tests write); the budget and the silence limit, and a
// machine sleep (a fake clock) that counts against neither; the time gate on a
// finished quick or slice check (a fake clock and load, a fixture config with
// the local measure armed). The slice's own check (check-hook.sh, RISA-1005): on
// a slice branch of a sample repo whose plan names a slice's Check file, with no
// testFile in the config, the hook. risa check --quick on a failing typecheck
// (RISA-1601): its code, and no passing line or record. And the lease's default of
// two check slots. The quiet slice check: a failed slice check prints its digest
// and keeps its output in .loops/.check-last.log; a quick one prints its output.
// The checks run in a throwaway repo on a named branch, never this checkout, whose
// branch is empty on a detached one (a GitHub pull_request run, RISA-1085).
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { toolingStep } from "./check-tooling.ts";
import { parseLog } from "./testing/check-times.ts";
import { useCompileCache } from "./test-support/compile-cache.ts";
import { fixtureTierData } from "./test-support/config-fixture.mjs";
import { makeRepo } from "./sample-project/repo.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "./test-support/test-temp.mjs";
import { lineWith } from "./test-support/line-with.ts";

const HERE = new URL(".", import.meta.url).pathname;
const compileCache = useCompileCache();
let root, logFile, loadFile, repo;
const BRANCH = "slice/t/7";
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });

beforeAll(() => {
  root = realpathSync(tempDir("check-run-"));
  logFile = join(root, "log");
  // Never the real machine's load: a quiet one unless a test says otherwise.
  loadFile = join(root, "load");
  writeFileSync(loadFile, "1 1 1\n");
  repo = join(root, "repo");
  mkdirSync(repo);
  git("init", "-q", "-b", BRANCH);
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "start",
  );
});
afterAll(() => removeTemp(root));

// A path in the check's state directory, for a stub command to write to.
const inState = (name) => `"$RISA_CHECK_STATE/${name}"`;
// A fake clock's file, at a fixed epoch second; tick: shell that sets it;
// ticking: shell that moves it on a second every 0.05 s, for good (the stub's own
// time passing, never the real clock's).
const fakeClock = (name) => {
  const clock = join(root, name);
  writeFileSync(clock, "2000000000\n");
  return clock;
};
const tick = (clock, t) => `echo ${t} > "${clock}.new"; mv "${clock}.new" "${clock}"`;
const ticking = (clock) => `while :; do t=$(cat "${clock}"); ${tick(clock, "$((t + 1))")}; sleep 0.05; done`;

// clock: the fake clock's file (none: the real clock). Each run is a process group of
// its own, killed when it returns (hold: once the test calls r.stopGroup()), so a hung
// check never outlives the test (RISA-1274). The load gate stays off (the Vitest
// config's default for spawned scripts; its own tests below set it back): it waits on
// nothing here, and each reading of it costs a node start. RISA_CHECK_POLL: the
// check's readings 0.02 s apart, not 0.2.
const run = (mode, why, cmd, { clock = "", hold = false, cwd = repo, ...extra } = {}) =>
  runGroup("bash", [join(HERE, "check-run.sh"), mode, why, "--", "sh", "-c", cmd], {
    hold,
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      RISA_CHECK_LOG: logFile,
      RISA_LOAD_FILE: loadFile,
      RISA_LOAD_BUSY: "4",
      RISA_LOAD_POLL: "0.2",
      RISA_LOAD_GATE: "off",
      RISA_LEASES: "",
      RISA_CHECK_POLL: "0.02",
      RISA_CHECK_LIMIT: "",
      RISA_CHECK_SILENCE: "",
      RISA_CHECK_BUDGET_LOAD: "1",
      RISA_CHECK_BUDGET_FLOOR: "",
      RISA_CHECK_STEPS: "",
      RISA_CHECK_FILES: "",
      RISA_CHECK_FILES_LIST: "",
      RISA_CHECK_FILES_SHOWN: "",
      RISA_CLOCK_FILE: clock,
      ...extra,
    },
  });
/** The last check's whole output, as the repo keeps it. */
const lastLog = () => join(repo, ".loops/.check-last.log");
const lines = () => readFileSync(logFile, "utf8").trimEnd().split("\n");

describe("check-run.sh", () => {
  it("logs a passing full check on a detached checkout, its branch empty (RISA-1085) and its output kept in .check-last.log, and a failing quick one, one line each, and keeps the exit code, the failed step and files", () => {
    git("checkout", "-q", "--detach");
    try {
      expect(run("full", "", `echo "full run of fictional-orchard"`).status).toBe(0);
    } finally {
      git("checkout", "-q", BRANCH);
    }
    expect(readFileSync(lastLog(), "utf8")).toBe("full run of fictional-orchard\n");
    const failing = `echo integration > ${inState("step")}; printf "b.int.test.ts\\na.int.test.ts\\n" > ${inState("failed")}; exit 3`;
    expect(
      run("quick", "tweaked a doc\tand more", failing, {
        RISA_CHECK_FILES_RUN: "4",
        RISA_CHECK_FILES_ALL: "90",
      }).status,
    ).toBe(3);
    expect(lines()).toHaveLength(2);
    const { runs, skipped } = parseLog(readFileSync(logFile, "utf8"));
    expect(skipped).toBe(0);
    expect(runs[0]).toMatchObject({ mode: "full", exit: 0, filesRun: null, branch: "" });
    expect(runs[1]).toMatchObject({
      mode: "quick",
      reason: "tweaked a doc and more",
      exit: 3,
      filesRun: 4,
      filesAll: 90,
      failedStep: "integration",
      failedFiles: ["a.int.test.ts", "b.int.test.ts"],
      flakyFiles: [],
    });
    expect(runs[1].seconds).toBeGreaterThanOrEqual(0);
    expect(runs[1].branch).toBe(BRANCH);
  });
});

// The failed step and files: the case above. The counts and the flakes: the quiet slice check's cases below.
describe("check-run.sh failure fields", () => {
  it("logs the files Vitest names and those that only timed out, for the affected-tests command's text (RISA-3217), and in a full check's two Vitest runs, with the load at start and end (RISA-2173)", () => {
    const printed = join(root, "vitest-out");
    writeFileSync(
      printed,
      " FAIL  |unit| a.test.ts > waits\nError: Test timed out in 20000ms.\n\n" +
        " FAIL  |unit| b.test.ts > adds\nAssertionError: expected 1 to be 2\n\n Test Files  2 failed | 3 passed (5)\n",
    );
    const failing = `echo unit > ${inState("step")}; echo "vitest related --run" > ${inState("failed")}; cat "${printed}"; exit 1`;
    expect(run("slice", "timed out", failing).status).toBe(1);
    expect(parseLog(readFileSync(logFile, "utf8")).runs.at(-1)).toMatchObject({
      failedFiles: ["a.test.ts", "b.test.ts"],
      timedOutFiles: ["a.test.ts"],
    });
    // No one summary adds up, and no step named a file: what a full check of two tiers prints.
    writeFileSync(
      printed,
      " FAIL  |unit| loops/a.test.mjs > waits\nError: Test timed out in 5000ms.\n\n Test Files  1 failed | 9 passed (10)\n" +
        " FAIL  |tooling| loops/b.test.mjs > adds\nAssertionError: expected 1 to be 2\n\n Test Files  1 failed | 4 passed (5)\n",
    );
    expect(run("full", "wave", `cat "${printed}"; exit 1`).status).toBe(1);
    expect(parseLog(readFileSync(logFile, "utf8")).runs.at(-1)).toMatchObject({
      ...{ mode: "full", exit: 1, failedFiles: ["loops/a.test.mjs", "loops/b.test.mjs"] },
      ...{ loadStart: expect.any(Number), loadEnd: expect.any(Number) },
    });
  });

  it("says the machine's browser timers are slow when a test timed out, before a slice check's digest (RISA-6296)", () => {
    const at = join(repo, "node_modules/playwright");
    mkdirSync(at, { recursive: true });
    onTestFinished(() => rmSync(join(repo, "node_modules"), { recursive: true, force: true }));
    const page = "{ evaluate: async () => ({ frames: 3894, timeouts: 3493 }) }";
    writeFileSync(
      join(at, "index.js"),
      `exports.chromium = { launch: async () => ({ newPage: async () => (${page}), close: async () => {} }) };`,
    );
    const r = run("slice", "slow timers", `echo "Error: Test timed out in 15000ms."; exit 1`);
    expect(r.status).toBe(1);
    const said = r.stdout.trimEnd().split("\n");
    expect(said).toEqual(lineWith("3894 ms", "3493 ms"));
    expect(said.at(-1)).toContain(lastLog());
  });

  it("still parses a line from before the fields", () => {
    const old = ["2026-11-21T12:00:00Z", "wt", "prd/x", "full", "why", "60", "1", "1", "1", "", "", "0"];
    const { runs, skipped } = parseLog(old.join("\t"));
    expect(skipped).toBe(0);
    expect(runs[0]).toMatchObject({ exit: 1, failedStep: "", failedFiles: [], flakyFiles: [] });
  });
});

describe("check-run.sh budget and silence limit", () => {
  const alive = (pid) => spawnSync("kill", ["-0", pid]).status === 0;
  // A step, a line of output, then a grandchild that ignores TERM and hangs,
  // quietly, while the fake clock goes on (its pid written first).
  const hang = (pidFile, clock) =>
    `echo unit > ${inState("step")}; echo "last words"; sh -c 'trap "" TERM; echo $$ > "${pidFile}"; ${ticking(clock)}' & wait`;
  const lastRun = (log = logFile) => parseLog(readFileSync(log, "utf8")).runs.at(-1);
  // A log of its own, with no passing runs, for a test that reads its silence limit
  // back: the shared log's runs carry the real machine's load (load5 reads the OS,
  // not RISA_LOAD_FILE), and against their median below the pinned load of 1 the
  // limit scales up: 1 s printed as 2 s, 2 s as 4 s, on a quiet CI runner (RISA-1264,
  // RISA-1265). With no samples the reference load is 15, so the limit is
  // RISA_CHECK_SILENCE's, unscaled.
  const ownLog = (name) => join(root, `${name}-log`);

  it("hands the budget the steps it will run, RISA_CHECK_STEPS (RISA-1073), and no file count that isn't one", () => {
    const log = join(root, "steps-log");
    // The samples are on the throwaway repo's branch (check-run.sh reads it from its cwd).
    const line = (secs, steps) =>
      ["2026-11-01T10:00:00Z", "wt", BRANCH, "quick", "", secs, "1", "1", "0"]
        .concat(Array(8).fill(""), steps)
        .join("\t");
    writeFileSync(log, [5, 6, 7, 8, 9].map((s) => line(s, "check:5")).join("\n") + "\n");
    // No sample ran both: which samples count is check-budget.test.mjs's.
    const r = run("quick", "steps", "exit 0", {
      RISA_CHECK_LOG: log,
      RISA_CHECK_STEPS: "check,tooling",
      RISA_CHECK_FILES: "many",
    });
    expect(r.stdout).toEqual(lineWith("20m00s", "hard limit", /\b0\b/, "quick"));
    expect(r.stdout).not.toMatch(/files to run/);
  });

  it("hands the budget the count of test files it will run, RISA_CHECK_FILES, and logs it (RISA-1462); prints those files after it, capped, on a pass (RISA-2688)", () => {
    const log = join(root, "files-log");
    // Ten-file runs at a second a file, on the throwaway repo's branch.
    const line = (secs) =>
      ["2026-11-01T10:00:00Z", "wt", BRANCH, "quick", "", secs, "1", "1", "0", "10", "300"].join("\t");
    writeFileSync(log, [9, 10, 10, 11, 12].map(line).join("\n") + "\n");
    const list = join(root, "files-list");
    const many = Array.from({ length: 310 }, (_, i) => `loops/t${i}.test.mjs`);
    writeFileSync(list, many.map((p) => `${p}\n`).join(""));
    const counted = run("quick", "files", "exit 0", {
      RISA_CHECK_LOG: log,
      RISA_CHECK_FILES: "310",
      RISA_CHECK_FILES_LIST: list,
    });
    expect(counted.status).toBe(0);
    expect(counted.stdout).toEqual(lineWith("10m20s", /\b5\b/, "quick", /\b310\b/));
    // the command reported no count: the log's files run take the counted one, and its
    // first budget stands, never raised (RISA-3671)
    expect(counted.stdout).not.toMatch(/raised/);
    expect(parseLog(readFileSync(log, "utf8")).runs.at(-1)).toMatchObject({ reason: "files", filesRun: 310 });
    // A slice check's list, under the cap: the quiet slice check's passing case.
    const shown = counted.stdout.split("\n").filter((l) => l.startsWith("  "));
    expect(shown).toHaveLength(41);
    expect(shown.slice(0, 40)).toEqual(many.slice(0, 40).map((p) => `  ${p}`));
    expect(shown[40]).toMatch(/\b270 more\b/);
  });

  // A clock whose readings a command can wait for, however slow the machine (RISA-4587): the
  // `cat` the check reads it with leaves a file named for each value read. tickSeen: moves it
  // and waits for the check's reading. settled: two such, so a whole look of the check's, which
  // reads the clock first, has come and gone since what was written before it.
  const seenClock = (name) => {
    const clock = fakeClock(name);
    const bin = join(root, `${name}-bin`);
    mkdirSync(bin);
    const cat = `#!/bin/sh\n[ "$1" = "${clock}" ] || exec /bin/cat "$@"\nt=$(/bin/cat "$1"); echo "$t"; : > "$1.read-$t"\n`;
    writeFileSync(join(bin, "cat"), cat, { mode: 0o755 });
    return { clock, PATH: `${bin}:${process.env.PATH}` };
  };
  const tickSeen = (clock, t) => `${tick(clock, t)}; until [ -f "${clock}.read-${t}" ]; do sleep 0.02; done`;
  const settled = (clock, t) => `${tickSeen(clock, t)}; ${tickSeen(clock, t + 1)}`;

  it("raises the budget to the count of files the hook reports, never lowering it, and names it at a breach (RISA-3671)", () => {
    const log = join(root, "raised-log");
    // Ten-file runs at ten seconds a file: 3 files keep the 10-minute floor, 40 take 800 s.
    const line = (secs) =>
      ["2026-11-01T10:00:00Z", "wt", BRANCH, "quick", "", secs, "1", "1", "0", "10", "300"].join("\t");
    writeFileSync(log, [95, 100, 100, 105, 110].map(line).join("\n") + "\n");
    const seen = seenClock("clock-raised");
    const { clock } = seen;
    const report = (n, t) => `echo "${n} 100" > "$RISA_CHECK_COUNTS"; ${settled(clock, t)}`;
    // 40 files, then a smaller count, then 700 s pass (past the first budget, inside the
    // raised one) and then 200 more, nothing printed for longer than the silence limit by then:
    // the raised budget stops it.
    const cmd = `${report(40, 2000000001)}; ${report(20, 2000000003)}; ${settled(clock, 2000000700)}; ${tick(clock, 2000000900)}; sleep 300`;
    const r = run("quick", "raised", cmd, {
      ...seen,
      hold: true,
      RISA_CHECK_LOG: log,
      RISA_CHECK_FILES: "3",
      RISA_CHECK_SLEEP_GAP: "100000",
      RISA_CHECK_SILENCE: "750",
      RISA_CHECK_KILL_GRACE: "0",
    });
    onTestFinished(r.stopGroup);
    expect(r.stdout).toMatch(/^Check budget 10m00s /m);
    expect(r.stdout.split("\n").filter((l) => /\bbudget\b.*\braised\b/i.test(l))).toEqual([lineWith("800s")]);
    expect(r.stdout).toMatch(/hook reports 40 test files/);
    expect(r.status).toBe(124);
    expect(r.stderr).toEqual(lineWith("800s", /\b40\b/));
    // a command reporting no count keeps its first budget: the RISA_CHECK_FILES case above
  });

  // Five passing runs of 100 s give a budget of 200 s. The command prints, and 150 s pass; again,
  // and again, so it is never quiet for its silence limit of 180 s.
  const printing = (name, limit, end) => {
    const log = ownLog(name);
    const line = ["2026-11-01T10:00:00Z", "wt", BRANCH, "quick", "", 100, "1", "1", "0", "10", "300"];
    writeFileSync(log, `${line.join("\t")}\n`.repeat(5));
    const seen = seenClock(`clock-${name}`);
    const at = (n) => `echo "file ${n} done"; ${settled(seen.clock, 2000000000 + 150 * n)}`;
    const r = run("quick", name, `${at(1)}; ${at(2)}; ${end(seen.clock)}`, {
      ...seen,
      hold: true,
      RISA_CHECK_LOG: log,
      RISA_CHECK_LIMIT: limit,
      RISA_CHECK_BUDGET_FLOOR: "10",
      RISA_CHECK_SLEEP_GAP: "100000",
      RISA_CHECK_SILENCE: "180",
      RISA_CHECK_KILL_GRACE: "0",
    });
    onTestFinished(r.stopGroup);
    expect(r.stdout).toMatch(/^Check budget 3m20s /m);
    return { r, last: lastRun(log) };
  };

  it("lets a check that still prints run past its budget to its end, and says so once (RISA-6307)", () => {
    const { r, last } = printing("past-budget", "1000", () => "exit 0");
    expect(r.status).toBe(0);
    expect(r.stdout.split("\n").filter((l) => /\b200s\b/.test(l))).toEqual([lineWith("1000s")]);
    expect(last).toMatchObject({ reason: "past-budget", exit: 0, breach: "" });
    expect(last.seconds).toBeGreaterThanOrEqual(300);
  });

  it("stops one that still prints at the hard limit, and doesn't call it a hang (RISA-6307)", () => {
    const { r, last } = printing(
      "past-hard",
      "400",
      (clock) => `echo "file 3 done"; ${tick(clock, 2000000450)}; sleep 300`,
    );
    expect(r.status).toBe(124);
    expect(r.stderr).toEqual(lineWith("400s", "hard limit"));
    expect(r.stderr).not.toMatch(/\bis a hang\b/);
    expect(last).toMatchObject({ reason: "past-hard", exit: 124, breach: "budget" });
  });

  it("says the hook picks its own tests in the list's place, and logs no estimate as run (RISA-2799)", () => {
    const list = join(root, "files-list-hook");
    const log = join(root, "hook-picks.log");
    writeFileSync(list, "loops/a.test.mjs\nloops/b.test.mjs\n");
    writeFileSync(`${list}.hook`, "");
    try {
      const r = run("slice", "hook", "exit 0", {
        RISA_CHECK_LOG: log,
        RISA_CHECK_FILES: "2",
        RISA_CHECK_FILES_LIST: list,
      });
      expect(r.status).toBe(0);
      expect(r.stdout.split("\n").filter((l) => l.startsWith("  "))).toEqual([lineWith("hook")]);
      expect(parseLog(readFileSync(log, "utf8")).runs.at(-1)).toMatchObject({
        reason: "hook",
        filesRun: null,
      });
    } finally {
      rmSync(`${list}.hook`, { force: true });
    }
  });

  it("stops past its budget, exits non-zero, leaves no child, prints the last lines, the files done and the budget's basis, and logs why (RISA-1462)", () => {
    const pidFile = join(root, "grandchild");
    const clock = fakeClock("clock-hangs");
    const log = ownLog("hangs");
    const cmd = `echo "Vitest: 206 of 310 test files done after 9m40s."; ${hang(pidFile, clock)}`;
    const r = run("quick", "hangs", cmd, {
      clock,
      hold: true,
      RISA_CHECK_LOG: log,
      RISA_CHECK_LIMIT: "1",
      RISA_CHECK_FILES: "310",
      RISA_CHECK_KILL_GRACE: "0",
    });
    onTestFinished(r.stopGroup);
    expect(r.status).toBe(124);
    expect(r.stdout).toEqual(lineWith("0m01s", "hard limit"));
    expect(r.stderr).toEqual(lineWith(/\b1s\b/, "unit", "hard limit", /\b310\b/));
    expect(r.stderr).toContain("206 of 310");
    expect(r.stderr).toContain("  | last words");
    expect(alive(readFileSync(pidFile, "utf8").trim())).toBe(false);
    expect(lastRun(log)).toMatchObject({
      reason: "hangs",
      exit: 124,
      failedStep: "unit",
      failedFiles: [],
      breach: "budget",
    });
  });

  it("keeps a stopped check's whole output in .check-last.log and names only its own step's files done (RISA-2396)", () => {
    const pidFile = join(root, "grandchild-kept");
    const clock = fakeClock("clock-kept");
    const kept = join(repo, ".loops/.check-last.log");
    rmSync(kept, { force: true });
    const cmd =
      `echo unit > ${inState("step")}; echo "Vitest: 2 of 2 test files done after 2m00s."; sleep 0.3; ` +
      `echo tooling > ${inState("step")}; echo "tooling's own line"; ` +
      `sh -c 'trap "" TERM; echo $$ > "${pidFile}"; ${ticking(clock)}' & wait`;
    const r = run("slice", "stopped, kept", cmd, {
      clock,
      hold: true,
      RISA_CHECK_LOG: ownLog("kept"),
      RISA_CHECK_LIMIT: "1",
      RISA_CHECK_KILL_GRACE: "0",
    });
    onTestFinished(r.stopGroup);
    expect(r.status).toBe(124);
    expect(r.stderr).toEqual(lineWith(/\b1s\b/, "tooling"));
    expect(r.stderr).not.toEqual(lineWith("2 of 2", "stopped"));
    expect(r.stderr).toContain(kept);
    const log = readFileSync(kept, "utf8");
    expect(log).toEqual(lineWith(/\b2 of 2\b/));
    expect(log).toContain("tooling's own line");
  });

  it("ends a tooling step whose files are done but whose Vitest stays alive, with the files' result, failing an unhandled error (RISA-2396)", async () => {
    // A Vitest that writes its report, says every file is done, then hangs quietly
    // with a child holding its output.
    const stub = join(root, "vitest-done-hangs");
    writeFileSync(
      stub,
      [
        "#!/bin/sh",
        "for a; do case $a in --outputFile.json=*) out=${a#--outputFile.json=};; esac; done",
        `echo "{\\"success\\":$STUB_SUCCESS,\\"testResults\\":[]}" > "$out"`,
        'if [ -n "$STUB_ERROR" ]; then echo "Vitest caught 1 unhandled error during the test run."; fi',
        'echo "Vitest: 2 of 2 test files done after 0m01s."',
        "sleep 300 &",
        "exec sleep 300",
      ].join("\n") + "\n",
      { mode: 0o755 },
    );
    const step =
      `node --input-type=module -e 'const { toolingStep } = await import("${join(HERE, "check-tooling.ts")}"); ` +
      `process.exitCode = await toolingStep({ root: process.cwd(), projects: ["p"], vitest: "${stub}", ` +
      `state: process.env.RISA_CHECK_STATE, load: () => null })'`;
    // The whole check once, on a pass; the step's own answer for the other results.
    const log = ownLog("done-hangs");
    const r = run("quick", "done, hangs", step, {
      hold: true,
      RISA_CHECK_LOG: log,
      RISA_CHECK_LIMIT: "30",
      RISA_CHECK_KILL_GRACE: "0",
      RISA_TOOLING_DONE_GRACE: "0.2",
      STUB_SUCCESS: "true",
      STUB_ERROR: "",
    });
    onTestFinished(r.stopGroup);
    expect(r.status).toBe(0);
    expect(lastRun(log)).toMatchObject({ exit: 0, breach: "" });
    // Unprinted: a check running this file reads such lines in its output as its own Vitest's.
    const quiet = [process.stdout, process.stderr].map((to) =>
      vi.spyOn(to, "write").mockImplementation(() => true),
    );
    const say = vi.spyOn(console, "log").mockImplementation(() => {});
    onTestFinished(() => {
      vi.unstubAllEnvs();
      for (const spy of [...quiet, say]) spy.mockRestore();
    });
    vi.stubEnv("RISA_TOOLING_DONE_GRACE", "0.2");
    for (const [success, error] of [
      ["false", ""],
      ["true", "1"],
    ]) {
      vi.stubEnv("STUB_SUCCESS", success);
      vi.stubEnv("STUB_ERROR", error);
      const state = join(root, `done-hangs-${success}`);
      mkdirSync(state);
      expect(await toolingStep({ root: repo, projects: ["p"], vitest: stub, state, load: () => null })).toBe(
        1,
      );
    }
  });

  it("stops at its silence limit well inside its budget, printing a quiet slice check's last 30 lines and no digest", () => {
    const pidFile = join(root, "grandchild-quiet");
    const log = ownLog("quiet");
    // Another holds the browser lease, which this step doesn't wait for: still quiet (RISA-1209).
    const env = leaseEnv("leases-none");
    const held = heldBy(join(root, "leases-none"), "sleep 30");
    const r = run(
      "slice",
      "goes quiet",
      `seq 1 40 | sed 's/^/tail line /'; ${held}; ${hang(pidFile, env.clock)}`,
      {
        ...env,
        hold: true,
        RISA_CHECK_LOG: log,
      },
    );
    onTestFinished(r.stopGroup);
    expect(r.status).toBe(124);
    expect(r.stderr).toEqual(lineWith("nothing", /\b1s\b/, "unit"));
    expect(r.stderr).toContain("  | last words");
    expect(alive(readFileSync(pidFile, "utf8").trim())).toBe(false);
    expect(lastRun(log)).toMatchObject({
      reason: "goes quiet",
      exit: 124,
      failedStep: "unit",
      breach: "silence",
    });
    expect(lastRun(log).seconds).toBeLessThan(10);
    expect(r.stderr).toContain("  | tail line 40\n");
    expect(r.stderr).toContain("  | tail line 12\n");
    expect(r.stderr).not.toContain("  | tail line 11\n");
    expect(r.stdout).not.toContain("tail line");
    expect(r.stdout + r.stderr).not.toMatch(/full log:/);
  });

  it("passes a slow check that keeps printing inside its budget", () => {
    // Ten fake seconds, a line each: well past the silence limit in all, never
    // quiet for longer than it.
    const clock = fakeClock("clock-talking");
    // A quick check: a slice check's output goes to its file only.
    const r = run(
      "quick",
      "slow but talking",
      `for i in 1 2 3 4 5 6 7 8 9 10; do echo tick $i; ${tick(clock, "$((2000000000 + i))")}; sleep 0.05; done`,
      {
        clock,
        RISA_CHECK_LIMIT: "20",
        RISA_CHECK_SILENCE: "3",
      },
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("tick 10");
    expect(r.stderr).not.toMatch(/stopped/);
    expect(lastRun()).toMatchObject({ reason: "slow but talking", exit: 0, breach: "" });
  });

  it("doesn't count a machine sleep against either limit", () => {
    // The jump is a sleep only to a check that reads the clock before its command ends.
    // The fake clock jumps an hour while the command is quiet: a sleep. Then it
    // stays quiet a moment (many polls), and passes.
    const seen = seenClock("clock");
    const cmd = `${tickSeen(seen.clock, 2000003600)}; sleep 0.2; echo awake`;
    const r = run("slice", "slept", cmd, {
      ...seen,
      RISA_CHECK_LIMIT: "5",
      RISA_CHECK_SILENCE: "3",
    });
    expect(r.status).toBe(0);
    expect(r.stderr).not.toMatch(/stopped/);
    expect(lastRun()).toMatchObject({ reason: "slept", exit: 0, breach: "" });
    expect(lastRun().seconds).toBeLessThan(5);
  });

  it("still stops past its budget after a sleep, counting only the time awake", () => {
    const seen = seenClock("clock-2");
    // An hour's sleep, then 3 s awake against a 2 s budget, and quiet till it's
    // stopped, the clock still: a slow stop adds no seconds.
    const at = (t) => tickSeen(seen.clock, t);
    const cmd = `echo working; ${at(2000003600)}; ${at(2000003601)}; ${tick(seen.clock, 2000003603)}; sleep 300`;
    const r = run("slice", "slept then hung", cmd, {
      ...seen,
      RISA_CHECK_LIMIT: "2",
      RISA_CHECK_SILENCE: "100",
      RISA_CHECK_KILL_GRACE: "0",
    });
    expect(r.status).toBe(124);
    expect(lastRun()).toMatchObject({ reason: "slept then hung", breach: "budget" });
    expect(lastRun().seconds).toBe(3);
  });

  // Time queued for a browser lease isn't silence (RISA-1209): one slot, held by
  // a background sleep; the take waits quietly until the holder is gone, takes
  // the lease over and runs its command. The fake clock moves a second at each
  // new beat of the take's wait (one a second), and the holder goes at the second:
  // a queue past the silence limit.
  const leaseEnv = (name) => ({
    clock: fakeClock(`clock-${name}`),
    RISA_BROWSER_LEASES: join(root, name),
    RISA_BROWSER_SLOTS: "1",
    RISA_BROWSER_POLL: "0.5",
    RISA_CHECK_LIMIT: "30",
    RISA_CHECK_SILENCE: "1",
    RISA_CHECK_KILL_GRACE: "0",
  });
  const heldBy = (dir, holder) =>
    `${holder} >/dev/null 2>&1 & mkdir -p "${dir}/1"; printf 'pid=%s\\n' $! > "${dir}/1/name"`;
  const onBeats = (clock) =>
    `holder=$!; (n=0 last=""; while [ $n -lt 2 ]; do b=$(cat ${inState("lease-wait")} 2>/dev/null); ` +
    `if [ -n "$b" ] && [ "$b" != "$last" ]; then last=$b n=$((n + 1)); ${tick(clock, "$((2000000000 + n))")}; fi; ` +
    `sleep 0.05; done; kill $holder) &`;

  it("doesn't count time queued for a held browser lease as silence", () => {
    const dir = join(root, "leases-wait");
    const env = leaseEnv("leases-wait");
    const cmd = `${heldBy(dir, "sleep 30")}; ${onBeats(env.clock)} bash "${join(HERE, "lease.sh")}" run browser --wait 30 -- echo got the lease`;
    const r = run("quick", "queued for a lease", cmd, env);
    expect(r.stderr).not.toMatch(/stopped/);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("got the lease");
    expect(lastRun()).toMatchObject({ reason: "queued for a lease", exit: 0, breach: "" });
  });

  // Nor is it budget (RISA-3066): a stubbed take beats its seconds waited while the fake clock
  // runs past the budget, then a short step passes; a step that itself runs past it is still stopped.
  // Two takes queued at once beat in turns: each counts once (RISA-3122). The clock moves by
  // each beat's wait and a second more, each beat read before the next: 48 s waited in all
  // against a 30 s budget, and 6 s used.
  it("leaves time queued for a lease out of the budget, and says so, each of two takes beating in turns counted once", () => {
    const seen = seenClock("clock-lease-budget");
    const beats = [
      ["1 check 15", 15],
      ["2 browser 9", 25],
      ["1 check 30", 41],
      ["2 browser 18", 51],
    ].map(
      ([beat, at]) => `echo "${beat}" > ${inState("lease-wait")}; ${settled(seen.clock, 2000000000 + at)}`,
    );
    const r = run("slice", "waited for a lease", [...beats, tickSeen(seen.clock, 2000000054)].join("; "), {
      ...seen,
      RISA_CHECK_LIMIT: "30",
      RISA_CHECK_SILENCE: "100",
    });
    expect(r.stderr).not.toMatch(/stopped/);
    expect(r.status).toBe(0);
    expect(r.stdout).toEqual(lineWith("0m48s", "check, browser"));
    expect(lastRun()).toMatchObject({ reason: "waited for a lease", exit: 0, breach: "", seconds: 6 });
  });

  it("still stops a step past its budget after a lease wait", () => {
    const seen = seenClock("clock-lease-hung");
    const waited = [0, 3, 6, 9].map(
      (n) => `echo "$$ browser ${n}" > ${inState("lease-wait")}; ${tickSeen(seen.clock, 2000000000 + n)}`,
    );
    const r = run("slice", "waited then hung", [...waited, ticking(seen.clock)].join("; "), {
      ...seen,
      RISA_CHECK_LIMIT: "5",
      RISA_CHECK_SILENCE: "100",
      RISA_CHECK_KILL_GRACE: "0",
    });
    expect(r.status).toBe(124);
    expect(r.stdout).toMatch(/Waited 0m09s for a browser lease/);
    expect(lastRun()).toMatchObject({ reason: "waited then hung", breach: "budget" });
  });
});

describe("check-run.sh load reading", () => {
  it("logs one numeric load when sysctl fails and uptime prints a Linux line", () => {
    const bin = join(root, "stubs");
    mkdirSync(bin, { recursive: true });
    const stub = (name, body) => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    stub("sysctl", "exit 1");
    stub("uptime", 'echo " 10:00:00 up 3 days,  2:11,  1 user,  load average: 0.52, 0.58, 0.59"');
    const before = readFileSync(logFile, "utf8").split("\n").length - 1;
    expect(run("quick", "linux", "exit 0", { PATH: `${bin}:${process.env.PATH}` }).status).toBe(0);
    // Not lines(): its trimEnd would eat the empty trailing fields.
    const added = readFileSync(logFile, "utf8").split("\n").slice(before, -1);
    expect(added).toHaveLength(1);
    const fields = added[0].split("\t");
    expect(fields).toHaveLength(24);
    expect(fields[11]).toBe("0");
    expect(fields[6]).toBe("0.58");
    expect(fields[7]).toBe("0.58");
    const { runs, skipped } = parseLog(readFileSync(logFile, "utf8"));
    expect(skipped).toBe(0);
    expect(runs.at(-1)).toMatchObject({ reason: "linux", exit: 0 });
  });
});

// A command meeting the load gate as check-hook.sh does after its static step (check-gate.sh's
// check_gate, the lane check-run.sh hands it), then running CMD.
const gated = (cmd) =>
  `source "${join(HERE, "shared/lib.sh")}"; source "${join(HERE, "testing/check-gate.sh")}"; check_gate; ${cmd}`;

describe("check-run.sh and the load gate", () => {
  // The same run, in the background, so a test can change the load meanwhile:
  // done, its end; said(re), once its output matches re (at the latest, its end).
  const start = (why, extra = {}) => {
    const child = spawnGroup(
      "bash",
      [join(HERE, "check-run.sh"), "quick", why, "--", "bash", "-c", gated("echo ran")],
      {
        cwd: HERE,
        env: {
          ...process.env,
          RISA_CHECK_LOG: logFile,
          RISA_LOAD_FILE: loadFile,
          RISA_LOAD_BUSY: "4",
          RISA_LOAD_POLL: "0.05",
          RISA_LOAD_GATE: "",
          RISA_LEASES: "",
          RISA_CHECK_POLL: "0.02",
          ...extra,
        },
      },
    );
    let out = "";
    const waiting = new Set();
    const heard = (d) => {
      out += d;
      for (const w of waiting) if (w.re.test(out)) (waiting.delete(w), w.resolve());
    };
    child.stdout.on("data", heard);
    child.stderr.on("data", heard);
    const done = new Promise((resolve) =>
      child.on("close", (status) => {
        for (const w of waiting) w.resolve();
        resolve({ status, out });
      }),
    );
    const said = (re) => new Promise((resolve) => (re.test(out) ? resolve() : waiting.add({ re, resolve })));
    return { done, said };
  };
  const runAsync = (why, extra = {}) => start(why, extra).done;
  const last = () => parseLog(readFileSync(logFile, "utf8")).runs.at(-1);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // The gate counts whole seconds from a reading before its busy line: once the
  // clock's second has turned after that line, its wait is at least 1 s.
  const nextSecond = () => sleep(1000 - (Date.now() % 1000) + 20);
  const BUSY = /machine is busy/;
  // Replace the load file by rename, never truncate it in place: the gate
  // polls it, and a half-written (empty) file reads as no load (RISA-1018).
  const setLoad = (text) => {
    writeFileSync(`${loadFile}.tmp`, text);
    renameSync(`${loadFile}.tmp`, loadFile);
  };
  const busy = () => setLoad("9 9 9\n");
  const quiet = () => setLoad("1 1 1\n");

  // One wait: busy, then unread for several of the gate's polls (0.05 s and a load read
  // each), then quiet (RISA-1022).
  it("waits while busy, through an unread load, starts when the load drops, and logs the wait", async () => {
    busy();
    const { done, said } = start("waits");
    await said(BUSY);
    setLoad("not a load\n");
    await sleep(500);
    await nextSecond();
    quiet();
    const r = await done;
    expect(r.status).toBe(0);
    expect(r.out).toEqual(lineWith("load 9", "over 4", "600s"));
    expect(r.out).not.toMatch(/load dropped to -/);
    expect(r.out).toEqual(lineWith("load dropped to 1", "threshold 4"));
    expect(r.out.indexOf("load dropped")).toBeLessThan(r.out.indexOf("\nran\n"));
    expect(last()).toMatchObject({ reason: "waits", exit: 0 });
    expect(last().loadWaited).toBeGreaterThanOrEqual(1);
  });

  it("stops waiting once a trend window shows the load isn't falling (RISA-3314)", async () => {
    busy();
    const r = await runAsync("steady load", { RISA_LOAD_WAIT: "30", RISA_LOAD_TREND: "1" });
    quiet();
    expect(r.status).toBe(0);
    expect(r.out).toEqual(lineWith("load 9", "1-minute 9", "over 4"));
    expect(r.out).not.toMatch(/Gave up waiting/);
    expect(r.out.indexOf("isn't falling")).toBeLessThan(r.out.indexOf("\nran\n"));
    expect(last()).toMatchObject({ reason: "steady load", exit: 0 });
    expect(last().loadWaited).toBeLessThan(30);
    expect(last().loadGate).toBe("trend");
    // The loads at the wait's end and its rising polls, from check_gate's state (RISA-3935).
    expect(last().waitEnd).toEqual({ load5: 9, load1: 9, risingPolls: 0 });
  });

  // The bounded wait's end is the slice's own check's case below; a falling load's and the other
  // ends are load-gate-trend.test.mjs's; RISA_LOAD_GATE=off is load-gate.test.mjs's.
  it("waits for nothing with RISA_LEASES=off", async () => {
    busy();
    const r = await runAsync("no wait", { RISA_LEASES: "off", RISA_LOAD_WAIT: "30" });
    quiet();
    expect(r.status).toBe(0);
    expect(r.out).not.toMatch(/busy/);
    expect(last()).toMatchObject({ reason: "no wait", loadWaited: 0 });
  });

  it("isn't busy when the load can't be read", async () => {
    const r = await runAsync("unread", {
      RISA_LOAD_FILE: join(root, "no-such-file"),
      RISA_LOAD_WAIT: "30",
    });
    expect(r.status).toBe(0);
    expect(r.out).not.toMatch(/busy/);
    expect(last()).toMatchObject({ reason: "unread", loadWaited: 0 });
  });
});

describe("check-run.sh and the time gate", () => {
  let armedConfig, stubs, sysload;
  beforeAll(() => {
    // The load the check logs and the gate judges: a stub sysctl reads it from a
    // file (1, quiet on any machine; a test makes it busy).
    stubs = join(root, "gate-stubs");
    sysload = join(root, "sysload");
    mkdirSync(stubs, { recursive: true });
    writeFileSync(sysload, "1 1 1\n");
    writeFileSync(join(stubs, "sysctl"), `#!/bin/sh\necho "{ $(cat "${sysload}") }"\n`);
    chmodSync(join(stubs, "sysctl"), 0o755);
    // The config in RISA_CONFIG and its tier data, with the local measure armed.
    const dir = join(root, "armed");
    mkdirSync(dir, { recursive: true });
    const config = JSON.parse(readFileSync(/** @type {string} */ (process.env.RISA_CONFIG), "utf8"));
    const tiers = JSON.parse(fixtureTierData().text);
    tiers.gates.measures.quick.armed = true;
    config.paths.tierData = "tiers.json";
    writeFileSync(join(dir, "tiers.json"), JSON.stringify(tiers));
    armedConfig = join(dir, "risa.json");
    writeFileSync(armedConfig, JSON.stringify(config));
  });

  // A check that reports its step times and slowest files, then takes 400 s on
  // the fake clock (one jump, under the sleep gap); `end` runs last (a load change).
  const timed = (mode, { end = "", extra = {} } = {}) => {
    const clock = fakeClock(`clock-gate-${mode}`);
    const cmd = [
      `printf "5 typegen\\n80 static\\n150 unit\\n165 tooling\\n" > ${inState("times")}`,
      `printf "120 scripts/loops/fictional-slow.test.mjs\\n9 lib/fictional.test.ts\\n" > ${inState("slowest")}`,
      tick(clock, 2000000400),
      end,
    ]
      .filter(Boolean)
      .join("; ");
    return run(mode, `gate ${mode}`, cmd, {
      clock,
      RISA_CHECK_SLEEP_GAP: "1000",
      PATH: `${stubs}:${process.env.PATH}`,
      ...extra,
    });
  };
  const lastRun = () => parseLog(readFileSync(logFile, "utf8")).runs.at(-1);
  const STEPS = [
    { step: "typegen", seconds: 5 },
    { step: "static", seconds: 80 },
    { step: "unit", seconds: 150 },
    { step: "tooling", seconds: 165 },
  ];

  // RISA-2910: a time breach warns and never fails a check whose steps passed. The armed
  // quick check ends on a busy machine and is judged on its quiet start, naming both loads.
  it("passes a quiet 400 s check past its cutoff, armed or not, logging a warning and its measure, judged on its quiet start", () => {
    for (const [mode, extra, end] of [
      ["quick", { RISA_CONFIG: armedConfig }, `echo "99999 99999 99999" > "${sysload}"`],
      ["slice", {}, ""],
    ]) {
      let r;
      try {
        r = timed(mode, { extra, end });
      } finally {
        writeFileSync(sysload, "1 1 1\n");
      }
      expect(r.status).toBe(0);
      if (mode === "quick") expect(r.stdout).toEqual(lineWith("load 1 at the start", "99999 at the end"));
      // a slice check prints its budget and gate lines, and no digest
      if (mode === "slice") {
        expect(r.stderr).toBe("");
        const said = r.stdout.trimEnd().split("\n");
        expect(said[0]).toMatch(/^Check budget /);
        expect(said[1]).toMatch(/^Time gate quick: 6m40s \(400 s\)/);
        expect(r.stdout).not.toMatch(/full log:|failed \(exit/);
      }
      expect(lastRun()).toMatchObject({
        reason: `gate ${mode}`,
        seconds: 400,
        exit: 0,
        failedStep: "",
        breach: "",
        verdict: "warn",
        stepTimes: STEPS,
      });
    }
  });

  // Nor a failed one: the failed quick check's case below.
  it("doesn't judge a full check", () => {
    const full = timed("full", { extra: { RISA_CONFIG: armedConfig } });
    expect(full.status).toBe(0);
    expect(full.stdout + full.stderr).not.toMatch(/Time gate/);
    expect(lastRun()).toMatchObject({ mode: "full", exit: 0, verdict: "", stepTimes: STEPS });
  });
});

describe("the quiet slice check", () => {
  const lastRun = () => parseLog(readFileSync(logFile, "utf8")).runs.at(-1);
  // 196 lines of fictional noise across both streams (every seventh on stderr), then
  // a Vitest failure of four lines: 200 lines, none of the noise in the digest. Each stream has a tee of its own, so
  // the failure waits until the noise is kept: a late stderr line would land inside it, and be its error's (RISA-6121).
  const NOISY =
    `i=1; while [ $i -le 196 ]; do if [ $((i % 7)) -eq 0 ]; then echo "noise line $i" >&2; else echo "noise line $i"; fi; i=$((i + 1)); done; ` +
    `n=0; while [ "$(wc -l < ${inState("out")})" -lt 196 ] && [ $n -lt 600 ]; do sleep 0.05; n=$((n + 1)); done; ` +
    `[ $n -lt 600 ] || { echo "the noise was never kept"; exit 9; }; ` +
    `echo unit > ${inState("step")}; printf "src/fictional.test.ts\\n" > ${inState("failed")}; ` +
    `echo " FAIL  src/fictional.test.ts > orchard > picks a pear"; ` +
    `echo "AssertionError: expected 'plum' to be 'pear'"; ` +
    `echo " ❯ src/fictional.test.ts:12:5"; ` +
    `echo " Test Files  1 failed (1)"; exit 2`;
  // One failure, then a pass over it: the failure's digest and kept log, then the pass's
  // log in its place (RISA-3176, RISA-3236).
  it("prints a failed slice check's digest, not its output, and keeps the output in .check-last.log; a passing one after keeps its own and names it, prints the test files it will run (RISA-2688) and logs its flakes", () => {
    // The usual poll: 25 looks at 0.02 s gave a starved tee half a second before it was killed, its last lines lost (RISA-4875).
    const r = run("slice", "noisy failure", NOISY, { RISA_CHECK_POLL: "0.2" });
    expect(r.status, r.stdout).toBe(2);
    expect(r.stdout + r.stderr).not.toMatch(/noise line/);
    expect(r.stderr).toBe("");
    const said = r.stdout.trimEnd().split("\n");
    expect(said[0]).toMatch(/^Check budget /);
    const digest = said.slice(1);
    expect(digest.length).toBeLessThanOrEqual(30);
    expect(digest[0]).toEqual(lineWith("unit", "exit 2"));
    expect(r.stdout).toContain("FAIL src/fictional.test.ts > orchard > picks a pear");
    expect(digest.at(-1)).toContain(lastLog());
    const kept = readFileSync(lastLog(), "utf8");
    expect(kept.trimEnd().split("\n")).toHaveLength(200);
    expect(kept.split("\n").filter((l) => /^noise line /.test(l))).toHaveLength(196);
    expect(kept).toContain(" Test Files  1 failed (1)");

    const list = join(root, "slice-list");
    writeFileSync(list, "loops/a.test.mjs\nloops/b.test.mjs\n");
    const flaky = `echo unit > ${inState("step")}; echo c.test.ts > ${inState("flaky")}`;
    const passed = run("slice", "quiet pass", `echo "ran fictional-pass.test.ts"; ${flaky}`, {
      RISA_CHECK_FILES: "2",
      RISA_CHECK_FILES_LIST: list,
    });
    expect(passed.status).toBe(0);
    expect(passed.stdout.split("\n").filter((l) => l.startsWith("  "))).toEqual([
      "  loops/a.test.mjs",
      "  loops/b.test.mjs",
    ]);
    expect(lastRun()).toMatchObject({ exit: 0, failedStep: "", failedFiles: [], flakyFiles: ["c.test.ts"] });
    expect(passed.stdout).toContain(lastLog());
    expect(passed.stdout).not.toContain("ran fictional-pass.test.ts");
    const keptPass = readFileSync(lastLog(), "utf8");
    expect(keptPass).toContain("ran fictional-pass.test.ts");
    expect(keptPass).not.toMatch(/noise line/);
  });

  // One failure, then a pass: the failure's output as it runs, each kept in turn (RISA-2681, RISA-3286).
  it("prints a failed quick check's output to stdout and stderr as it runs, and no digest; keeps each quick check's own output in .check-last.log; logs the counts a command writes to RISA_CHECK_COUNTS, and judges no time", () => {
    const counts = `echo "7 31" > "$RISA_CHECK_COUNTS"`;
    const r = run("quick", "loud failure", `${counts}; ${NOISY}`);
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("noise line 195\n");
    expect(r.stdout).not.toContain("noise line 196");
    expect(r.stderr).toContain("noise line 196\n");
    expect(r.stdout + r.stderr).not.toMatch(/full log:/);
    expect(readFileSync(lastLog(), "utf8")).toContain(" Test Files  1 failed (1)");
    expect(r.stdout + r.stderr).not.toMatch(/Time gate/);
    expect(lastRun()).toMatchObject({ failedStep: "unit", filesRun: 7, filesAll: 31, verdict: "" });
    expect(run("quick", "loud pass", `echo "lint clean"`).status).toBe(0);
    // A pass is judged, whatever the machine's load says of it.
    expect(lastRun().verdict).not.toBe("");
    const kept = readFileSync(lastLog(), "utf8");
    expect(kept).toContain("lint clean");
    expect(kept).not.toContain("Test Files  1 failed");
  });

  it("passes when the output can't be kept, naming the log on stderr", () => {
    const other = join(root, "no-loops");
    mkdirSync(other);
    runGroup("git", ["init", "-q", "-b", BRANCH], { cwd: other });
    writeFileSync(join(other, ".loops"), "a file, not a folder\n");
    const r = run("slice", "pass, no log", "echo fine", { cwd: other });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain(join(other, ".loops/.check-last.log"));
    expect(r.stdout).not.toMatch(/Its whole output/);
  });
});

describe("the slice's own check (check-hook.sh)", () => {
  // A sample repo whose config sets no testFile, on a slice branch, part/t/3; its plan
  // names Check: a.test.mjs for slice 3. The stubs print what ran: the static check,
  // the test-file runner, the check hook. A config with testFile runs the Check file
  // in the hook's place: check-hook.test.mjs's "the tooling step after the slice's own
  // check".
  const PLAN = "# T plan\n\n## Slice 3: one file\n\nStack: no · Reads: a · Tests: unit · Check: a.test.mjs\n";
  // One repo for both cases: the second gives its config the testFile and the static check.
  let own, cache;
  beforeAll(() => {
    own = join(root, "own/repo");
    makeRepo(own, {
      files: {
        "work/plans/t-plan.md": PLAN,
        // committed: a Check file the commit doesn't hold fails the check (RISA-3170)
        "a.test.mjs": "",
        "tools/static.sh": 'echo "static check"; exit "${STATIC_EXIT:-0}"\n',
        "tools/test-file.sh": 'echo "test file: $*"\n',
      },
    });
    cache = compileCache(join(root, "own"));
  });
  const { RISA_CONFIG: _, ...env } = process.env;
  const sliceCheck = (repo, n, extra = {}) => {
    execFileSync("git", ["-C", repo, "checkout", "-q", "-B", `part/t/${n}`]);
    const loops = join(repo, "loops");
    return runGroup(
      "bash",
      [
        // check-run.sh's quick mode prints the output; check-hook.sh's is the slice's.
        join(loops, "check-run.sh"),
        "quick",
        "own",
        "--",
        "bash",
        join(loops, "check-hook.sh"),
        "slice",
        "HEAD",
        "0",
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...env,
          ...cache,
          RISA_MACHINE_CONFIG: "",
          RISA_CHECK_LOG: join(root, "own-log"),
          RISA_LOAD_FILE: loadFile,
          RISA_LOAD_GATE: "off",
          RISA_LEASES: "",
          RISA_CHECK_POLL: "0.02",
          RISA_CHECK_LIMIT: "",
          RISA_CHECK_SILENCE: "",
          RISA_CHECK_BUDGET_LOAD: "1",
          RISA_CLOCK_FILE: "",
          SAMPLE_CHECK_EXIT: "",
          ...extra,
        },
      },
    );
  };

  it("runs the check hook as now for a config with no testFile, whatever the Check field names", () => {
    const r = sliceCheck(own, 3);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("sample check: slice HEAD\n");
    expect(r.stdout).not.toContain("test file:");
  });

  // RISA-3445: the load gate waits after the static step, before the tests. A config
  // with testFile and a static check that exits $STATIC_EXIT, on a busy machine whose
  // gate gives up after RISA_LOAD_WAIT.
  it("ends on a static failure with no load wait, and waits after a passing one, leaving the wait out of its seconds", () => {
    const cfg = JSON.parse(readFileSync(join(own, "risa.json"), "utf8"));
    Object.assign(cfg.commands, { staticCheck: "sh tools/static.sh", testFile: "sh tools/test-file.sh" });
    writeFileSync(join(own, "risa.json"), JSON.stringify(cfg));
    expect(runGroup("git", ["-C", own, "commit", "-qam", "testFile"]).status).toBe(0);
    const busyLoad = join(root, "gate-load");
    writeFileSync(busyLoad, "9 9 9\n");
    const gateLog = join(root, "gate-log");
    const gated = (extra) => {
      const t0 = Date.now();
      const r = sliceCheck(own, 3, {
        RISA_CHECK_LOG: gateLog,
        RISA_LOAD_FILE: busyLoad,
        RISA_LOAD_GATE: "",
        RISA_LOAD_BUSY: "4",
        RISA_LOAD_WAIT: "2",
        RISA_LOAD_POLL: "0.1",
        ...extra,
      });
      return {
        ...r,
        elapsed: (Date.now() - t0) / 1000,
        run: parseLog(readFileSync(gateLog, "utf8")).runs.at(-1),
      };
    };
    const failed = gated({ STATIC_EXIT: "3" });
    expect(failed.status).toBe(3);
    expect(failed.stdout).toContain("static check\n");
    expect(failed.stdout + failed.stderr).not.toMatch(/machine is busy|for the load/);
    expect(failed.run).toMatchObject({ exit: 3, failedStep: "static", loadWaited: 0 });

    const passed = gated({});
    expect(passed.status, passed.stderr).toBe(0);
    const out = passed.stdout;
    expect(out.indexOf("static check")).toBeLessThan(out.indexOf("machine is busy"));
    expect(out.indexOf("Gave up")).toBeLessThan(out.indexOf("test file: a.test.mjs"));
    expect(passed.run.loadWaited).toBeGreaterThanOrEqual(2);
    expect(passed.run.seconds).toBeLessThanOrEqual(passed.elapsed - passed.run.loadWaited + 1);
  });
});

describe("risa check --quick with a failing typecheck (RISA-1601)", () => {
  // A sample repo whose check hook runs its typecheck, which prints "typecheck
  // failed" and exits 3 (TC_EXIT moves it); a prd worktree (.loops/x, topic/x)
  // and a slice worktree (.loops/x-1, part/x/1), each run through the front door's check.
  let main, prd, slice, cache;
  const g = (cwd, ...a) => {
    const r = runGroup("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], {
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  beforeAll(() => {
    main = join(root, "tc/repo");

    makeRepo(main, {
      files: {
        "ci/tier-data.mjs": readFileSync(join(HERE, "../ci/tier-data.mjs"), "utf8"),
        "tools/typecheck.sh": 'echo "typecheck failed"; exit "${TC_EXIT:-3}"\n',
        "tools/tc-hook.sh": 'sh tools/typecheck.sh || exit\necho "hook tests ran"\n',
      },
    });
    cache = compileCache(join(root, "tc"));
    const cfg = JSON.parse(readFileSync(join(main, "risa.json"), "utf8"));
    cfg.commands.typecheck = "sh tools/typecheck.sh";
    cfg.hooks.check = "sh tools/tc-hook.sh";
    writeFileSync(join(main, "risa.json"), `${JSON.stringify(cfg, null, 2)}\n`);
    g(main, "commit", "-qam", "the typecheck hook");
    prd = join(main, ".loops/x");
    slice = join(main, ".loops/x-1");
    g(main, "worktree", "add", "-q", "-b", "topic/x", prd);
    g(main, "worktree", "add", "-q", "-b", "part/x/1", slice, "topic/x");
  });
  const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, RISA_MAIN: _m, ...base } = process.env;
  // The slice's and the prd worktree's checks run at once (two checkouts, the lease's two
  // check slots): each case's pair costs one check's time, not two.
  const check = (cwd, extra = {}) => {
    const child = spawnGroup(
      process.execPath,
      [join(main, "loops/commands/cli.ts"), "check", "--quick", "tc"],
      {
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...base,
          ...cache,
          RISA_MACHINE_CONFIG: "",
          RISA_CHECK_LOG: join(root, "tc-log"),
          RISA_LEASE_ROOT: join(root, "tc-leases"),
          RISA_LOAD_FILE: loadFile,
          RISA_LOAD_GATE: "off",
          RISA_CHECK_POLL: "0.02",
          RISA_CHECK_LIMIT: "",
          RISA_CHECK_SILENCE: "",
          RISA_CHECK_BUDGET_LOAD: "1",
          RISA_CLOCK_FILE: "",
          TC_EXIT: "",
          ...extra,
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => (stdout += d));
    child.stderr?.on("data", (d) => (stderr += d));
    return new Promise((resolve) => child.on("close", (status) => resolve({ status, stdout, stderr })));
  };
  const both = (extra = {}) => Promise.all([slice, prd].map((dir) => check(dir, extra)));
  const record = (dir) => join(g(dir, "rev-parse", "--absolute-git-dir").trim(), "sample-checked");
  const tcRuns = () => parseLog(readFileSync(join(root, "tc-log"), "utf8")).runs;

  it("exits with the typecheck's code and writes no passing line or record, in a slice and a prd worktree", async () => {
    for (const dir of [slice, prd]) writeFileSync(record(dir), "a stale record\n");
    const results = await both();
    for (const [i, dir] of [slice, prd].entries()) {
      const r = results[i];
      expect(r.status, r.stderr).toBe(3);
      expect(r.stdout).toContain("typecheck failed\n");
      expect(r.stdout).not.toContain("hook tests ran");
      expect(r.stdout + r.stderr).not.toMatch(/check passed/);
      expect(r.stderr).toEqual(lineWith("exit 3", /\b[0-9a-f]{7,}\b/));
      expect(existsSync(record(dir))).toBe(false);
      expect(tcRuns().at(-1)).toMatchObject({ exit: 3 });
    }
  });

  it("writes the passing line and record once the typecheck passes", async () => {
    const results = await both({ TC_EXIT: "0" });
    for (const [i, dir] of [slice, prd].entries()) {
      const r = results[i];
      expect(r.status, r.stderr).toBe(0);
      // A slice check prints no command output (check-run.sh's quiet slice check).
      if (dir === prd) expect(r.stdout).toContain("hook tests ran\n");
      expect(r.stdout).toMatch(/^quick check passed\b/m);
      expect(readFileSync(record(dir), "utf8")).toMatch(/ quick /);
    }
  });
});

describe("check lease slots", () => {
  const holders = (extra = {}) => {
    const env = { ...process.env, RISA_LEASE_ROOT: join(root, "leases"), ...extra };
    delete env.RISA_CHECK_SLOTS;
    Object.assign(env, extra);
    return spawnSync("bash", [join(HERE, "lease.sh"), "holders", "check"], { env, encoding: "utf8" }).stdout;
  };
  it("defaults to two, and RISA_CHECK_SLOTS changes it", () => {
    expect(holders()).toMatch(/^check leases: 0 of 2 held$/m);
    expect(holders({ RISA_CHECK_SLOTS: "5" })).toMatch(/^check leases: 0 of 5 held$/m);
  });
});
