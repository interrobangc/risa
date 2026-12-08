// check-hook.sh, the core's side of the check hook, on the sample project: it runs
// the project's check (the config's hooks.check, the sample's two-line script)
// with the mode, the base and the own test files, and then, when the plan says the
// diff touches the tooling, the tooling tests (check-tooling.mjs) with the
// check's rerun rules and state files, after the project-data check
// (project-check.mjs), which passes on the repo's sample data. A stub vitest
// stands in for the tests.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkProjects, failedFiles, slowestFiles, unhandledError } from "./check-tooling.mjs";
import { makeRepo as makeSampleRepo, sampleData } from "./sample-project/repo.mjs";
import { copyBacklog } from "./test-backlog-files.mjs";
import { runGroup, tempDir } from "./test-temp.mjs";

// The sample repo, with the backlog/ modules (and their loops/ ones) that
// check-plan-format.mjs, which the hook runs before any step, imports: found from
// it, not listed (RISA-1557), committed with the rest.
const makeRepo = (/** @type {string} */ dir, /** @type {any} */ opts) => {
  copyBacklog(dir, { roots: ["loops/check-plan-format.mjs"] });
  return makeSampleRepo(dir, opts);
};

let root, repo, calls, state;

// The stub vitest: log the arguments (but the reporters); a run reads
// $STUB_TESTS, "<file>:<times it fails>" pairs: a listed file still failing goes
// in the JSON report and fails the run. A first run reports $STUB_TIMES,
// "<file>:<seconds>" pairs, as passing files with their times. A `list` (the
// tooling step's own list, unlogged) holds the files of $STUB_LIST it is given,
// and fails with $STUB_LIST empty, so the tooling step runs its files as before
// the list (a list that answers runs none after the unit step, RISA-1369). A
// `list --changed` (check-hook.sh --files) prints $STUB_LIST's files, one a line.
const STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "list" && args.includes("--changed")) {
  for (const f of (process.env.STUB_LIST || "").split(",").filter(Boolean)) console.log("[tools:unit] " + f);
  process.exit(0);
}
if (args[0] === "list") {
  if (!process.env.STUB_LIST) process.exit(1);
  const held = (process.env.STUB_LIST || "").split(",").filter((f) => f && args.includes(f));
  const json = args.find((a) => a.startsWith("--json=")).split("=")[1];
  fs.writeFileSync(json, JSON.stringify(held.map((f) => ({ file: process.cwd() + "/" + f, projectName: "tools:unit" }))));
  process.exit(0);
}
fs.appendFileSync(process.env.STUB_CALLS, args.filter((a) => !a.startsWith("--reporter=") && !a.startsWith("--outputFile.json=")).join(" ") + "\\n");
const out = args.find((a) => a.startsWith("--outputFile.json=")).split("=")[1];
if (process.env.STUB_UNHANDLED) console.log("Vitest caught 1 unhandled error during the test run");
if (process.env.STUB_TITLE) console.log(" \u2713 scripts/x.test.mjs > the check > " + process.env.STUB_TITLE + " 12ms");
const seen = process.env.STUB_CALLS + ".seen";
const counts = fs.existsSync(seen) ? JSON.parse(fs.readFileSync(seen, "utf8")) : {};
const rerun = args.includes("--no-file-parallelism");
const failed = [];
for (const pair of (process.env.STUB_TESTS || "").split(",").filter(Boolean)) {
  const [file, times] = pair.split(":");
  if (rerun && !args.includes(file)) continue;
  counts[file] = (counts[file] || 0) + 1;
  if (counts[file] <= Number(times)) failed.push(file);
}
fs.writeFileSync(seen, JSON.stringify(counts));
const results = failed.map((name) => ({ name: process.cwd() + "/" + name, status: "failed" }));
for (const pair of rerun ? [] : (process.env.STUB_TIMES || "").split(",").filter(Boolean)) {
  const [file, secs] = pair.split(":");
  results.push({ name: process.cwd() + "/" + file, status: "passed", startTime: 5000, endTime: 5000 + Number(secs) * 1000 });
}
fs.writeFileSync(out, JSON.stringify({ testResults: results }));
process.exit(failed.length || process.env.STUB_UNHANDLED ? 1 : 0);
`;

beforeAll(() => {
  root = realpathSync(tempDir("check-hook-"));
  repo = join(root, "repo");
  calls = join(root, "calls");
  state = join(root, "state");
  makeRepo(repo, { files: sampleData() });
  mkdirSync(join(repo, "node_modules/.bin"), { recursive: true });
  writeFileSync(join(repo, "node_modules/.bin/vitest"), STUB);
  chmodSync(join(repo, "node_modules/.bin/vitest"), 0o755);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const { RISA_CONFIG: _, ...env } = process.env;
const hook = (args, extra = {}, cwd = repo, at = repo) => {
  writeFileSync(calls, "");
  rmSync(`${calls}.seen`, { force: true });
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state);
  const r = runGroup("bash", [join(at, "loops/check-hook.sh"), ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...env,
      STUB_CALLS: calls,
      STUB_TESTS: "",
      STUB_TIMES: "",
      STUB_UNHANDLED: "",
      STUB_TITLE: "",
      STUB_LIST: "",
      SAMPLE_CHECK_EXIT: "",
      RISA_CHECK_STATE: state,
      RISA_CHECK_RERUN_MAX: "",
      ...extra,
    },
  });
  const read = (name) =>
    existsSync(join(state, name))
      ? readFileSync(join(state, name), "utf8").trim().split("\n").filter(Boolean)
      : [];
  return {
    status: r.status,
    out: r.stdout,
    err: r.stderr,
    ran: readFileSync(calls, "utf8").trimEnd().split("\n").filter(Boolean),
    step: read("step")[0],
    failed: read("failed"),
    flaky: read("flaky"),
    times: read("times"),
    slowest: read("slowest"),
  };
};

const TOOLS = "run --project tools:unit";

describe("check-hook.sh", () => {
  it("runs the project's check with the mode, the base and the own test files, and no tooling argument", () => {
    const r = hook(["slice", "abc123", "0", "a.int.test.ts", "b.browser.test.tsx"]);
    expect(r.status).toBe(0);
    expect(r.err).not.toContain("ERR_MODULE_NOT_FOUND");
    expect(r.out).toBe("sample check: slice abc123 a.int.test.ts b.browser.test.tsx\n");
    expect(r.ran).toEqual([]);
  });

  it("runs it from the repo's root, wherever it is started", () => {
    mkdirSync(join(repo, "work"), { recursive: true });
    expect(hook(["quick", "abc123", "0"], {}, join(repo, "work")).out).toBe("sample check: quick abc123\n");
  });

  it("fails with the check's own code, and runs no tooling test after a failed check", () => {
    const r = hook(["full", "abc123", "1"], { SAMPLE_CHECK_EXIT: "5" });
    expect(r.status).toBe(5);
    expect(r.ran).toEqual([]);
  });

  it("then runs the config's tooling projects, and the browser harness's when the plan asks for it", () => {
    const r = hook(["slice", "abc123", "1"]);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/^sample check: slice abc123\n/);
    expect(r.ran).toEqual([TOOLS]);
    expect(r.step).toBe("tooling");
    expect(hook(["full", "abc123", "2"]).ran).toEqual([`${TOOLS} --project tools:browser`]);
  });

  it("runs no tooling test again that the hook ran and passed, and says so (RISA-1273)", () => {
    const r = hook(["full", "abc123", "1"], { SAMPLE_CHECK_PROJECTS: "tools:unit other:unit" });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/^sample check: full abc123\n/);
    expect(r.out).toContain(
      "tooling: the project's check already ran and passed tools:unit, so the tooling step doesn't run it again\n",
    );
    expect(r.ran).toEqual([]);
    expect(r.step).toBe("tooling");
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/), expect.stringMatching(/^\d+ tooling$/)]);
    // The browser harness the hook didn't run still runs, alone.
    expect(hook(["full", "abc123", "2"], { SAMPLE_CHECK_PROJECTS: "tools:unit" }).ran).toEqual([
      "run --project tools:browser",
    ]);
  });

  it("runs its tooling step as now when the hook ran other tests (RISA-1273)", () => {
    const r = hook(["full", "abc123", "1"], { SAMPLE_CHECK_PROJECTS: "app:unit" });
    expect(r.status, r.err).toBe(0);
    expect(r.out).not.toContain("already ran");
    expect(r.ran).toEqual([TOOLS]);
    expect(hook(["full", "abc123", "1"]).ran).toEqual([TOOLS]);
  });

  it("fails the tooling step on the project-data check, with its lines, before any test", () => {
    const inbox = join(repo, "work/inbox.md");
    const text = readFileSync(inbox, "utf8");
    rmSync(inbox);
    try {
      const r = hook(["slice", "abc123", "1"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain("work/inbox.md: missing (paths.inbox)\n");
      expect(r.out).toContain("the project-data check failed");
      expect(r.step).toBe("tooling");
      expect(r.ran).toEqual([]);
    } finally {
      writeFileSync(inbox, text);
    }
  });

  it("fails with no check hook in the config", () => {
    const cfg = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
    delete cfg.hooks;
    const bare = join(root, "bare");
    makeRepo(bare, { files: { "risa.json": JSON.stringify(cfg) } });
    const r = spawnSync("bash", [join(bare, "loops/check-hook.sh"), "slice", "abc123", "1"], {
      cwd: bare,
      encoding: "utf8",
      env,
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/sets no check hook \(hooks\.check\)/);
  });
});

describe("the tooling step after the slice's own check (RISA-1015)", () => {
  // A sample repo whose config sets commands.testFile and staticCheck (stubs), on
  // slice branches part/t/3 (Check: loops/a.test.mjs) and part/t/4 (no Check).
  const PLAN =
    "# T plan\n\n## Slice 3: one file\n\nStack: no · Reads: a · Tests: unit · Check: loops/a.test.mjs\n\n" +
    "## Slice 4: no field\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 5: a command\n\nStack: no · Reads: a · Tests: unit · Check: pnpm docs:budget\n\n" +
    "## Slice 6: none, with a note\n\nStack: no · Reads: a · Tests: unit · Check: none (Markdown only: pnpm format:check, pnpm docs:budget)\n\n" +
    "## Slice 9: a file with a note\n\nStack: no · Reads: a · Tests: unit · Check: loops/a.test.mjs (new)\n\n" +
    "## Slice 10: a backticked command\n\nStack: no · Reads: a · Tests: unit · Check: `echo made > ../made.marker && pnpm docs:budget`\n\n" +
    "## Slice 11: prose\n\nStack: no · Reads: a · Tests: unit · Check: the land and check-tooling test files you touch\n\n" +
    "## Slice 12: backticked files\n\nStack: no · Reads: a · Tests: unit · Check: `loops/a.test.mjs`, `loops/b.test.mjs` (new)\n\n" +
    "## Slice 13: a backticked command with a note\n\nStack: no · Reads: a · Tests: unit · Check: `pnpm exec vitest run x.test.mjs` (fixture)\n";
  let own;
  beforeAll(() => {
    own = join(root, "own");
    makeRepo(own, { files: { ...sampleData(), "work/plans/t-plan.md": PLAN } });
    const cfg = JSON.parse(readFileSync(join(own, "risa.json"), "utf8"));
    Object.assign(cfg.commands, { staticCheck: "true", testFile: "echo test file:" });
    writeFileSync(join(own, "risa.json"), JSON.stringify(cfg));
    mkdirSync(join(own, "node_modules/.bin"), { recursive: true });
    writeFileSync(join(own, "node_modules/.bin/vitest"), STUB);
    chmodSync(join(own, "node_modules/.bin/vitest"), 0o755);
    // A stub pnpm on the PATH, for slice 5's command: it says how it ran and
    // exits $STUB_PNPM_EXIT.
    mkdirSync(join(root, "bin"), { recursive: true });
    writeFileSync(
      join(root, "bin/pnpm"),
      '#!/bin/sh\necho "pnpm ran: $* in $PWD"\nexit "${STUB_PNPM_EXIT:-0}"\n',
    );
    chmodSync(join(root, "bin/pnpm"), 0o755);
  });
  const onSlice = (n, tooling = "1", extra = {}) => {
    spawnSync("git", ["-C", own, "checkout", "-q", "-B", `part/t/${n}`]);
    return hook(["slice", "abc123", tooling], extra, own, own);
  };

  it("runs only the slice's Check file of the tooling projects, never the whole suite", () => {
    const r = onSlice(3);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("test file: loops/a.test.mjs\n");
    expect(r.ran).toEqual([`${TOOLS} --passWithNoTests loops/a.test.mjs`]);
    expect(r.step).toBe("tooling");
    expect(onSlice(3, "2").ran).toEqual([
      `${TOOLS} --project tools:browser --passWithNoTests loops/a.test.mjs`,
    ]);
  });

  it("reruns that file alone when it fails, as the whole suite's step does", () => {
    spawnSync("git", ["-C", own, "checkout", "-q", "-B", "part/t/3"]);
    const r = hook(["slice", "abc123", "1"], { STUB_TESTS: "loops/a.test.mjs:1" }, own, own);
    expect(r.status).toBe(0);
    expect(r.flaky).toEqual(["loops/a.test.mjs"]);
  });

  it("runs a Check field that is a command as the unit step, in testFile's place (RISA-1143)", () => {
    const path = { PATH: `${join(root, "bin")}:${process.env.PATH}` };
    const r = onSlice(5, "0", path);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(`pnpm ran: docs:budget in ${own}\n`);
    expect(r.out).not.toContain("test file:");
    expect(r.step).toBe("unit");
    expect(r.failed).toEqual([]);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
    const f = onSlice(5, "0", { ...path, STUB_PNPM_EXIT: "3" });
    expect(f.status).toBe(3);
    expect(f.step).toBe("unit");
    expect(f.failed).toEqual(["pnpm docs:budget"]);
    expect(f.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
  });

  it("runs a backticked command Check as the command, not its output (RISA-1987)", () => {
    const marker = join(root, "made.marker");
    rmSync(marker, { force: true });
    const r = onSlice(10, "0", { PATH: `${join(root, "bin")}:${process.env.PATH}` });
    expect(r.status, r.err).toBe(0);
    expect(existsSync(marker)).toBe(true);
    expect(r.out).toContain(`pnpm ran: docs:budget in ${own}\n`);
    expect(r.step).toBe("unit");
    expect(r.failed).toEqual([]);
  });

  it("runs a backticked command with a trailing note as the command (RISA-1987)", () => {
    const r = onSlice(13, "0", { PATH: `${join(root, "bin")}:${process.env.PATH}` });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(`pnpm ran: exec vitest run x.test.mjs in ${own}\n`);
    expect(r.step).toBe("unit");
  });

  it("counts backticked Check file names as the slice's Check files (RISA-1987)", () => {
    const r = onSlice(12, "0");
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("test file: loops/a.test.mjs loops/b.test.mjs\n");
    expect(r.out).not.toContain("is a command");
  });

  it("runs a prose Check as no Check field, never eval'd into exit 127 (hotfix check-hook-127)", () => {
    const r = onSlice(11);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(
      "The slice's Check field, the land and check-tooling test files you touch, is neither files nor a command",
    );
    expect(r.out).toMatch(/sample check: slice abc123\n/);
    expect(r.out).not.toContain("is a command");
    expect(r.err).not.toContain("command not found");
    expect(r.ran).toEqual([TOOLS]);
  });

  it("runs the whole tooling suite after a command Check, having no Check files to narrow to", () => {
    const r = onSlice(5, "1", { PATH: `${join(root, "bin")}:${process.env.PATH}` });
    expect(r.status, r.err).toBe(0);
    expect(r.ran).toEqual([TOOLS]);
  });

  it("runs the whole tooling suite as now for a slice with no Check field", () => {
    const r = onSlice(4);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/^sample check: slice abc123\n/);
    expect(r.ran).toEqual([TOOLS]);
  });

  it("runs the hook, not an eval, for a Check of none with a parenthesised note (RISA-1176)", () => {
    const r = onSlice(6);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toMatch(/^sample check: slice abc123\n/);
    expect(r.out).not.toContain("is a command");
    expect(r.ran).toEqual([TOOLS]);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/), expect.stringMatching(/^\d+ tooling$/)]);
  });

  it("runs a Check file with a trailing note as that file, no shell syntax error (RISA-1176)", () => {
    runGroup("git", ["-C", own, "checkout", "-q", "-B", "part/t/9"]);
    const r = hook(["slice", "abc123", "0"], {}, own, own);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("test file: loops/a.test.mjs\n");
    expect(r.out).not.toContain("is a command");
    expect(r.step).toBe("unit");
  });

  it("runs no tooling test when the plan says the diff touches none", () => {
    expect(onSlice(3, "0").ran).toEqual([]);
  });

  it("runs a Check file that is also a tooling test once: the unit step's run, not again (RISA-1021)", () => {
    const r = onSlice(3, "1", { STUB_LIST: "loops/a.test.mjs" });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("test file: loops/a.test.mjs\n");
    expect(r.out).toContain(
      "tooling: the slice's unit step already ran and passed every one of loops/a.test.mjs, so the tooling step starts no Vitest\n",
    );
    expect(r.ran).toEqual([]);
    expect(r.step).toBe("tooling");
  });

  it("times its own steps, static and unit, before the tooling step's (RISA-1073)", () => {
    expect(onSlice(3).times).toEqual([
      expect.stringMatching(/^\d+ static$/),
      expect.stringMatching(/^\d+ unit$/),
      expect.stringMatching(/^\d+ tooling$/),
    ]);
    expect(onSlice(4).times).toEqual([
      expect.stringMatching(/^\d+ check$/),
      expect.stringMatching(/^\d+ tooling$/),
    ]);
  });

  it("--steps prints the steps the check would run, and runs none (RISA-1073)", () => {
    const steps = (n, tooling) => {
      spawnSync("git", ["-C", own, "checkout", "-q", "-B", `part/t/${n}`]);
      return hook(["--steps", "slice", "abc123", tooling], {}, own, own);
    };
    for (const [n, tooling, want] of [
      [3, "1", "static,unit,tooling"],
      [3, "0", "static,unit"],
      [4, "2", "check,tooling"],
      [4, "0", "check"],
    ]) {
      const r = steps(n, tooling);
      expect(r.status, r.err).toBe(0);
      expect(r.out).toBe(`${want}\n`);
      expect(r.ran).toEqual([]);
      expect(r.times).toEqual([]);
    }
    expect(hook(["--steps", "full", "abc123", "1"], {}, own, own).out).toBe("check,tooling\n");
  });

  it("--files counts the test files the check would run, and runs none (RISA-1462)", () => {
    const files = (n) => {
      spawnSync("git", ["-C", own, "checkout", "-q", "-B", `part/t/${n}`]);
      return hook(["--files", "slice", "abc123", "1"], {}, own, own);
    };
    // the Check file through testFile
    expect(files(3)).toMatchObject({ status: 0, out: "1\n", ran: [], times: [] });
    // a full check, the hook: every tracked test file (two staged here; an untracked one doesn't count)
    for (const f of ["loops/b.test.mjs", "src/c.spec.mjs", "src/d.test.mjs"]) {
      mkdirSync(join(own, f, ".."), { recursive: true });
      writeFileSync(join(own, f), "// a test\n");
    }
    spawnSync("git", ["-C", own, "add", "loops/b.test.mjs", "src/c.spec.mjs"]);
    try {
      const all = spawnSync("git", ["-C", own, "ls-files", "--", "*.test.*", "*.spec.*"], {
        encoding: "utf8",
      })
        .stdout.split("\n")
        .filter(Boolean).length;
      expect(all).toBeGreaterThanOrEqual(2);
      expect(hook(["--files", "full", "abc123", "1"], {}, own, own)).toMatchObject({
        status: 0,
        out: `${all}\n`,
        ran: [],
      });
    } finally {
      spawnSync("git", ["-C", own, "rm", "-q", "--cached", "loops/b.test.mjs", "src/c.spec.mjs"]);
      for (const f of ["loops/b.test.mjs", "src/c.spec.mjs", "src/d.test.mjs"]) rmSync(join(own, f));
    }
    // a Check field that is a command: no count
    expect(files(5)).toMatchObject({ status: 1, out: "" });
  });

  it("starts no Vitest for a Check file outside the tooling tests, which it would find none of (RISA-1369)", () => {
    const r = onSlice(3, "1", { STUB_LIST: "loops/other.test.mjs" });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("those the unit step didn't run: loops/a.test.mjs.\n");
    expect(r.out).toContain("so the tooling step starts no Vitest\n");
    expect(r.ran).toEqual([]);
  });
});

describe("the slice check's affected tests, for a slice with no Check field (RISA-1254)", () => {
  // A sample repo like the one above, its config setting commands.affectedTests
  // too (a stub that echoes the files it is given); the slice branch commits a
  // change, a new tooling-like test and a deletion against `base`.
  const PLAN =
    "# T plan\n\n## Slice 3: one file\n\nStack: no · Reads: a · Tests: unit · Check: loops/a.test.mjs\n\n" +
    "## Slice 4: no field\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 5: a named script\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 6: an unnamed script\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 7: deletions\n\nStack: no · Reads: a · Tests: unit\n";
  let aff, base;
  const git = (...a) => spawnSync("git", ["-C", aff, ...a], { encoding: "utf8" });
  beforeAll(() => {
    aff = join(root, "affected");
    makeRepo(aff, {
      files: {
        ...sampleData(),
        "work/plans/t-plan.md": PLAN,
        "src/x.mjs": "export const x = 1;\n",
        "src/gone.mjs": "export const gone = 1;\n",
        "loops/land.test.mjs": "// drives land.sh\n",
        "src/old.mjs": "export const old = 1;\n",
        "src/old.test.mjs": 'import { old } from "./old.mjs";\n',
        "src/w.browser.test.tsx": "// a component test\n",
      },
    });
    const cfg = JSON.parse(readFileSync(join(aff, "risa.json"), "utf8"));
    Object.assign(cfg.commands, {
      staticCheck: "echo static ran",
      testFile: "echo test file:",
      affectedTests: "echo affected:",
    });
    writeFileSync(join(aff, "risa.json"), JSON.stringify(cfg));
    git("commit", "-qam", "config");
    base = git("rev-parse", "HEAD").stdout.trim();
    git("checkout", "-q", "-B", "part/t/4");
    writeFileSync(join(aff, "src/x.mjs"), "export const x = 2;\n");
    writeFileSync(join(aff, "src/y.test.mjs"), "// a test\n");
    rmSync(join(aff, "src/gone.mjs"));
    git("add", "-A");
    git("commit", "-qm", "the slice");
    // Slice 5 changes a script a test names (RISA-1284), slice 6 one none names.
    for (const [n, script] of [
      [5, "loops/land.sh"],
      [6, "loops/lease.sh"],
    ]) {
      git("checkout", "-q", "-B", `part/t/${n}`, base);
      writeFileSync(join(aff, script), `${readFileSync(join(aff, script), "utf8")}# changed\n`);
      git("commit", "-qam", `slice ${n}`);
    }
    // Slice 7 deletes a script a test names and a module a test imports (RISA-1574).
    git("checkout", "-q", "-B", "part/t/7", base);
    git("rm", "-q", "loops/land.sh", "src/old.mjs");
    git("commit", "-qm", "slice 7");
    mkdirSync(join(aff, "node_modules/.bin"), { recursive: true });
    writeFileSync(join(aff, "node_modules/.bin/vitest"), STUB);
    chmodSync(join(aff, "node_modules/.bin/vitest"), 0o755);
  });
  const on = (branch, args, extra = {}) => {
    git("checkout", "-q", branch);
    return hook(args, extra, aff, aff);
  };

  it("runs static, then affectedTests with exactly the changed files, not the hook", () => {
    const r = on("part/t/4", ["slice", base, "0"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).not.toContain("sample check:");
    expect(r.out).toContain("static ran\naffected: src/x.mjs src/y.test.mjs\n");
    expect(r.step).toBe("unit");
    expect(r.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
  });

  it("then runs only the changed test files of the tooling projects, never the whole suite", () => {
    const r = on("part/t/4", ["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.ran).toEqual([`${TOOLS} --passWithNoTests src/y.test.mjs`]);
  });

  it("runs no test with no changed file, and says so", () => {
    git("checkout", "-q", "part/t/4");
    const head = git("rev-parse", "HEAD").stdout.trim();
    const r = on("part/t/4", ["slice", head, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("changes no file");
    expect(r.out).not.toContain("affected:");
    expect(r.out).toContain("runs no tooling test");
    expect(r.ran).toEqual([]);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
  });

  it("puts the command in failed when the affected tests fail", () => {
    const cfg = JSON.parse(readFileSync(join(aff, "risa.json"), "utf8"));
    const failing = { ...cfg, commands: { ...cfg.commands, affectedTests: "false" } };
    writeFileSync(join(aff, "risa.json"), JSON.stringify(failing));
    try {
      const r = on("part/t/4", ["slice", base, "1"]);
      expect(r.status).toBe(1);
      expect(r.failed).toEqual(["false"]);
      expect(r.ran).toEqual([]);
    } finally {
      writeFileSync(join(aff, "risa.json"), JSON.stringify(cfg));
    }
  });

  it("adds the tests naming a changed script, and narrows the tooling step to them (RISA-1284)", () => {
    const r = on("part/t/5", ["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("affected: loops/land.sh loops/land.test.mjs\n");
    expect(r.ran).toEqual([`${TOOLS} --passWithNoTests loops/land.test.mjs`]);
  });

  it("keeps a deleted script and module: their naming and importing tests run, not the deleted files (RISA-1574)", () => {
    const r = on("part/t/7", ["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("its 2 changed file(s) affect");
    expect(r.out).toContain("which no import reaches: loops/land.test.mjs src/old.test.mjs.");
    expect(r.out).toContain("affected: loops/land.test.mjs src/old.test.mjs\n");
    expect(r.ran).toEqual([`${TOOLS} --passWithNoTests loops/land.test.mjs src/old.test.mjs`]);
  });

  it("runs the whole tooling tests for a changed script no test names", () => {
    const r = on("part/t/6", ["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("affected: loops/lease.sh\n");
    expect(r.out).toContain("No test names loops/lease.sh");
    expect(r.ran).toEqual([TOOLS]);
  });

  it("--steps prints static,unit for it", () => {
    expect(on("part/t/4", ["--steps", "slice", base, "0"]).out).toBe("static,unit\n");
    expect(on("part/t/4", ["--steps", "slice", base, "1"]).out).toBe("static,unit,tooling\n");
    expect(on("part/t/4", ["--steps", "quick", base, "0"]).out).toBe("check\n");
  });

  it("--files counts the tests vitest related would reach, or gives no count (RISA-1462)", () => {
    // affectedTests here isn't `vitest related`: no count, but none to count with no change
    expect(on("part/t/4", ["--files", "slice", base, "0"])).toMatchObject({ status: 1, out: "" });
    git("checkout", "-q", "part/t/4");
    const head = git("rev-parse", "HEAD").stdout.trim();
    expect(on("part/t/4", ["--files", "slice", head, "0"])).toMatchObject({ status: 0, out: "0\n" });
    const cfg = JSON.parse(readFileSync(join(aff, "risa.json"), "utf8"));
    const related = {
      ...cfg,
      commands: { ...cfg.commands, affectedTests: "node_modules/.bin/vitest related --run" },
    };
    writeFileSync(join(aff, "risa.json"), JSON.stringify(related));
    try {
      const list = { STUB_LIST: "src/y.test.mjs,src/z.test.mjs" };
      // Vitest's list of the tests the changes reach
      // and, given RISA_CHECK_FILES_LIST, the paths counted, for check-run.sh to print (RISA-2688)
      const listed = join(root, "files-list");
      expect(
        on("part/t/4", ["--files", "slice", base, "0"], { ...list, RISA_CHECK_FILES_LIST: listed }),
      ).toMatchObject({ status: 0, out: "2\n", ran: [] });
      expect(readFileSync(listed, "utf8").trim().split("\n").sort()).toEqual([
        "src/y.test.mjs",
        "src/z.test.mjs",
      ]);
      // Risa's own selection: no word that the hook picks its own (RISA-2799)
      expect(existsSync(`${listed}.hook`)).toBe(false);
      rmSync(listed);
      // and the test naming the changed script, once
      expect(on("part/t/5", ["--files", "slice", base, "0"], list).out).toBe("3\n");
      // and the Check file
      git("checkout", "-q", "-B", "part/t/3", "part/t/4");
      expect(on("part/t/3", ["--files", "slice", base, "0"], list).out).toBe("3\n");
    } finally {
      writeFileSync(join(aff, "risa.json"), JSON.stringify(cfg));
    }
  });

  it("runs a Check field's files with the changed files' affected tests, each once (RISA-1404)", () => {
    git("checkout", "-q", "-B", "part/t/3", "part/t/4");
    const r = on("part/t/3", ["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).not.toContain("test file:");
    expect(r.out).toContain("affected: loops/a.test.mjs src/x.mjs src/y.test.mjs\n");
    expect(r.ran).toEqual([`${TOOLS} --passWithNoTests loops/a.test.mjs src/y.test.mjs`]);
  });

  it("runs a prd branch's quick check on what changed since its last merge, and its full check as the hook (RISA-1577)", () => {
    // topic/t: a merged slice (src/x.mjs, src/y.test.mjs and a deletion), then a fix to one module
    git("checkout", "-q", "-B", "topic/t", base);
    git("merge", "-q", "--no-ff", "-m", "merge part/t/4", "part/t/4");
    writeFileSync(join(aff, "src/old.mjs"), "export const old = 2;\n");
    git("commit", "-qam", "a review fix");
    expect(on("topic/t", ["--steps", "quick", base, "0"]).out).toBe("static,unit\n");
    const r = on("topic/t", ["quick", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).not.toContain("sample check:");
    expect(r.out).toContain("A quick check on a prd branch");
    expect(r.out).toContain("the wave's CI run runs the rest");
    expect(r.out).toContain("static ran\naffected: src/old.mjs\n");
    expect(r.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
    expect(r.ran).toEqual([]);
    // no merge since the trunk: the files since BASE
    git("checkout", "-q", "-B", "topic/u", base);
    writeFileSync(join(aff, "src/old.mjs"), "export const old = 3;\n");
    git("commit", "-qam", "a fix");
    expect(on("topic/u", ["quick", base, "0"]).out).toContain("affected: src/old.mjs\n");
    // a full check there runs the hook as now
    expect(on("topic/t", ["--steps", "full", base, "0"]).out).toBe("check\n");
    const full = on("topic/t", ["full", base, "0"]);
    expect(full.status, full.err).toBe(0);
    expect(full.out).toMatch(/^sample check: full /);
    expect(full.out).not.toContain("affected:");
  });

  it("--files counts the project's unit tier, never the diff's tests, when the hook picks its own (RISA-2799)", () => {
    // part/t/8: a slice whose diff is two test files; the hook (affectedTests unset) runs its own
    git("checkout", "-q", "-B", "part/t/8", base);
    writeFileSync(join(aff, "src/old.test.mjs"), 'import { old } from "./old.mjs";\n// more\n');
    writeFileSync(join(aff, "src/v.test.mjs"), "// a new test\n");
    git("add", "src/old.test.mjs", "src/v.test.mjs");
    git("commit", "-qm", "slice 8");
    git("checkout", "-q", "-B", "topic/v", "part/t/8");
    const cfg = JSON.parse(readFileSync(join(aff, "risa.json"), "utf8"));
    const { affectedTests: _a, ...commands } = cfg.commands;
    writeFileSync(join(aff, "risa.json"), JSON.stringify({ ...cfg, commands }));
    const listed = join(root, "files-list-8");
    const table = join(aff, "ci/test-times.json");
    try {
      const all = git("ls-files", "--", "*.test.*", "*.spec.*").stdout.split("\n").filter(Boolean).length;
      expect(all).toBeGreaterThan(2);
      // no durations table: no count, and the list's sibling says the hook picks its own
      const none = on("part/t/8", ["--files", "slice", base, "0"], { RISA_CHECK_FILES_LIST: listed });
      expect(none).toMatchObject({ status: 1, out: "", ran: [] });
      // and says on stderr the table couldn't be read, never a mute no-count
      expect(none.err).toContain("ci/test-times.json");
      expect(existsSync(`${listed}.hook`)).toBe(true);
      rmSync(`${listed}.hook`);
      // the table's unit tier: its files here, a browser test and a gone file left out
      const unit = ["src/old.test.mjs", "loops/land.test.mjs", "src/old2.test.mjs"];
      const timed = [...unit, "src/w.browser.test.tsx", "src/gone.test.mjs"];
      for (const f of unit) if (!existsSync(join(aff, f))) writeFileSync(join(aff, f), "// a test\n");
      writeFileSync(table, JSON.stringify({ files: Object.fromEntries(timed.map((f) => [f, 5])) }));
      const r = on("part/t/8", ["--files", "slice", base, "0"], { RISA_CHECK_FILES_LIST: listed });
      expect(r).toMatchObject({ status: 0, out: "3\n", ran: [] });
      expect(readFileSync(listed, "utf8").trim().split("\n").sort()).toEqual([...unit].sort());
      expect(existsSync(`${listed}.hook`)).toBe(true);
      // a prd branch's quick check and a full check: every tracked test, as now
      expect(on("topic/v", ["--files", "quick", base, "0"]).out).toBe(`${all}\n`);
      expect(on("part/t/8", ["--files", "full", base, "0"]).out).toBe(`${all}\n`);
    } finally {
      writeFileSync(join(aff, "risa.json"), JSON.stringify(cfg));
      rmSync(listed, { force: true });
      rmSync(`${listed}.hook`, { force: true });
      rmSync(table, { force: true });
      rmSync(join(aff, "src/old2.test.mjs"), { force: true });
    }
  });

  it("runs the hook as now with affectedTests unset", () => {
    const cfg = JSON.parse(readFileSync(join(aff, "risa.json"), "utf8"));
    const { affectedTests: _a, ...commands } = cfg.commands;
    writeFileSync(join(aff, "risa.json"), JSON.stringify({ ...cfg, commands }));
    try {
      const r = on("part/t/4", ["slice", base, "1"]);
      expect(r.status, r.err).toBe(0);
      expect(r.out).toMatch(/^sample check: slice /);
      expect(r.out).not.toContain("affected:");
      expect(r.ran).toEqual([TOOLS]);
      expect(on("part/t/4", ["--steps", "slice", base, "0"]).out).toBe("check\n");
    } finally {
      writeFileSync(join(aff, "risa.json"), JSON.stringify(cfg));
    }
  });
});

describe("a slice's Check files and its changed files' affected tests, and its quarantined tests (RISA-1404, RISA-1409)", () => {
  // A sample repo setting commands.testFile and affectedTests and a quarantine list.
  // The affectedTests stub stands in for vitest related and the quarantine setup: a
  // module's test is its .test.mjs beside it; a test file the list names is skipped
  // unless RISA_QUARANTINE_RUN names it; a test run in $STUB_FAILING fails.
  const PLAN =
    "# T plan\n\n## Slice 7: names another test\n\nStack: no · Reads: a · Tests: unit · Check: src/other.test.mjs\n\n" +
    "## Slice 8: names a quarantined test\n\nStack: no · Reads: a · Tests: unit · Check: src/q.test.mjs\n";
  const TESTS = [
    "#!/bin/sh",
    'for f in "$@"; do',
    '  case $f in *.test.mjs) t=$f ;; *) t=${f%.mjs}.test.mjs; [ -f "$t" ] || continue ;; esac',
    '  if cut -f1 work/quarantine.txt | grep -qxF "$t" && ! echo " $RISA_QUARANTINE_RUN " | grep -qF " $t "; then',
    '    echo "skipped: $t"; continue',
    "  fi",
    '  echo "ran: $t"',
    '  case ",$STUB_FAILING," in *",$t,"*) code=1 ;; esac',
    "done",
    "exit ${code:-0}",
    "",
  ].join("\n");
  let q, base;
  const git = (...a) => spawnSync("git", ["-C", q, ...a], { encoding: "utf8" });
  beforeAll(() => {
    q = join(root, "quarantine");
    const test = "// a test\n";
    makeRepo(q, {
      files: {
        ...sampleData(),
        "work/plans/t-plan.md": PLAN,
        "work/quarantine.txt":
          "# known flakes\nsrc/q.test.mjs\tq breaks\tSAM-1\nsrc/p.test.mjs\tp breaks\tSAM-2\n",
        "stub-tests.sh": TESTS,
        "src/m.mjs": "export const m = 1;\n",
        "src/p.mjs": "export const p = 1;\n",
        "src/m.test.mjs": test,
        "src/p.test.mjs": test,
        "src/q.test.mjs": test,
        "src/other.test.mjs": test,
      },
    });
    const cfg = JSON.parse(readFileSync(join(q, "risa.json"), "utf8"));
    Object.assign(cfg.commands, {
      staticCheck: "true",
      testFile: "echo test file:",
      affectedTests: "sh stub-tests.sh",
    });
    cfg.paths.quarantine = "work/quarantine.txt";
    writeFileSync(join(q, "risa.json"), JSON.stringify(cfg));
    git("add", "-A");
    git("commit", "-qm", "config");
    base = git("rev-parse", "HEAD").stdout.trim();
    for (const [n, file] of [
      [7, "src/m.mjs"],
      [8, "src/p.mjs"],
    ]) {
      git("checkout", "-q", "-B", `part/t/${n}`, base);
      writeFileSync(join(q, file), "export const changed = 2;\n");
      git("commit", "-qam", `slice ${n}`);
    }
  });
  const on = (n, extra = {}) => {
    git("checkout", "-q", `part/t/${n}`);
    return hook(["slice", base, "0"], extra, q, q);
  };

  it("runs the Check file and the changed module's own test in one unit step", () => {
    const r = on(7);
    expect(r.status, r.err).toBe(0);
    expect(r.out).not.toContain("test file:");
    expect(r.out).toContain("ran: src/other.test.mjs\nran: src/m.test.mjs\n");
    expect(r.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
  });

  it("fails the quick check when the changed module's own test fails, though the Check file passes", () => {
    const r = on(7, { STUB_FAILING: "src/m.test.mjs" });
    expect(r.status).toBe(1);
    expect(r.step).toBe("unit");
    expect(r.failed).toEqual(["sh stub-tests.sh"]);
  });

  it("runs a quarantined test the Check field names, says so, and fails on its failure", () => {
    const r = on(8, { STUB_FAILING: "src/q.test.mjs" });
    expect(r.status).toBe(1);
    expect(r.out).toContain(
      "The quarantine list names src/q.test.mjs, which the slice's Check field names: the slice is its fix, so its quarantined tests run",
    );
    expect(r.out).toContain("ran: src/q.test.mjs\n");
    expect(on(8).status).toBe(0);
  });

  it("leaves a quarantined test the Check field doesn't name skipped", () => {
    const r = on(8, { STUB_FAILING: "src/p.test.mjs" });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("skipped: src/p.test.mjs\n");
    expect(r.out).not.toContain("ran: src/p.test.mjs");
  });

  it("runs only the Check file, its quarantined tests too, with affectedTests unset", () => {
    const cfg = JSON.parse(readFileSync(join(q, "risa.json"), "utf8"));
    const { affectedTests: _a, ...commands } = cfg.commands;
    writeFileSync(
      join(q, "risa.json"),
      JSON.stringify({ ...cfg, commands: { ...commands, testFile: "sh stub-tests.sh" } }),
    );
    try {
      const r = on(8, { STUB_FAILING: "src/q.test.mjs,src/p.test.mjs" });
      expect(r.status).toBe(1);
      expect(r.out).toContain("ran: src/q.test.mjs\n");
      expect(r.out).not.toContain("src/p.test.mjs");
      expect(r.failed).toEqual(["src/q.test.mjs"]);
    } finally {
      writeFileSync(join(q, "risa.json"), JSON.stringify(cfg));
    }
  });
});

describe("a slice check narrows affected tests past the cap (RISA-1464)", () => {
  // A sample repo whose affectedTests stub stands in for `vitest related`: its
  // `list --changed` prints $STUB_LIST, a run echoes the files it is given. The
  // slice changes src/hub.mjs, which two tests import directly and one through
  // src/mid.mjs, and adds a test.
  const PLAN =
    "# T plan\n\n## Slice 3: a Check file\n\nStack: no · Reads: a · Tests: unit · Check: src/c.test.mjs\n\n" +
    "## Slice 4: no field\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 5: one prd.sh case\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 6: prd.sh outside its cases\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 7: prd.sh, a Check file and a new test\n\nStack: no · Reads: a · Tests: unit · Check: src/c.test.mjs\n\n" +
    "## Slice 8: two modules\n\nStack: no · Reads: a · Tests: unit\n";
  const STUB_RELATED = [
    "#!/bin/sh",
    'if [ "$2" = list ]; then echo "$STUB_LIST" | tr , "\\n" | sed "s/^/[tools:unit] /"; exit 0; fi',
    "shift 3",
    'echo "affected: $*"',
    "",
  ].join("\n");
  const LIST = "src/hub.test.mjs,src/user.test.mjs,src/far.test.mjs,src/new.test.mjs,src/z.test.mjs";
  let cap, base;
  const git = (...a) => spawnSync("git", ["-C", cap, ...a], { encoding: "utf8" });
  beforeAll(() => {
    cap = join(root, "cap");
    makeRepo(cap, {
      files: {
        ...sampleData(),
        "work/plans/t-plan.md": PLAN,
        "related.sh": STUB_RELATED,
        "src/hub.mjs": "export const hub = 1;\n",
        "src/mid.mjs": 'export { hub } from "./hub.mjs";\n',
        "src/hub.test.mjs": 'import { hub } from "./hub.mjs";\n',
        "src/user.test.mjs": 'import { it } from "vitest";\nconst m = await import("../src/hub.mjs");\n',
        "src/far.test.mjs": 'import { hub } from "./mid.mjs";\n',
        "src/c.test.mjs": "// the Check file\n",
        "src/z.test.mjs": "// hub.mjs, mentioned only\n",
        "loops/sample-run.test.mjs": 'spawnSync("bash", [join(main, "loops/prd.sh"), "sample"]);\n',
        "loops/stack-run.test.mjs": 'spawnSync("bash", [join(main, "loops/prd.sh"), "stack", "up"]);\n',
      },
    });
    const cfg = JSON.parse(readFileSync(join(cap, "risa.json"), "utf8"));
    Object.assign(cfg.commands, {
      staticCheck: "true",
      testFile: "echo test file:",
      affectedTests: "sh related.sh vitest related --run",
    });
    writeFileSync(join(cap, "risa.json"), JSON.stringify(cfg));
    // A sample arm of the fixture's own, first in prd.sh's command case, so no real arm is needed.
    const opening = "\ncase $cmd in\n";
    const script = readFileSync(join(cap, "loops/prd.sh"), "utf8");
    const at = script.lastIndexOf(opening) + opening.length;
    if (at < opening.length) throw new Error("prd.sh: no command case");
    const arm = "  sample)\n    echo sample\n    ;;\n";
    writeFileSync(join(cap, "loops/prd.sh"), script.slice(0, at) + arm + script.slice(at));
    git("add", "-A");
    git("commit", "-qm", "config");
    base = git("rev-parse", "HEAD").stdout.trim();
    git("checkout", "-q", "-B", "part/t/4");
    writeFileSync(join(cap, "src/hub.mjs"), "export const hub = 2;\n");
    writeFileSync(join(cap, "src/new.test.mjs"), "// a new test\n");
    git("add", "-A");
    git("commit", "-qm", "the slice");
    git("checkout", "-q", "-B", "part/t/3", "part/t/4");
    // RISA-1570: slice 5 changes a line inside prd.sh's sample arm alone, slice 6 a line outside its cases.
    const prd = readFileSync(join(cap, "loops/prd.sh"), "utf8");
    for (const [branch, changed] of [
      ["part/t/5", prd.replace(/^( {4}echo sample)$/m, "$1 # the arm")],
      ["part/t/6", prd.replace(/^set -euo pipefail$/m, "set -euo pipefail # the top")],
    ]) {
      expect(changed, branch).not.toBe(prd);
      git("checkout", "-q", "-B", branch, base);
      writeFileSync(join(cap, "loops/prd.sh"), changed);
      git("commit", "-qam", branch);
    }
    // RISA-1689: slice 7 is slice 6 with a Check file and a new test.
    git("checkout", "-q", "-B", "part/t/7", "part/t/6");
    writeFileSync(join(cap, "src/new.test.mjs"), "// a new test\n");
    git("add", "-A");
    git("commit", "-qm", "part/t/7");
    // RISA-2433: slice 8 is slice 4 with a second module, imported by fewer tests.
    git("checkout", "-q", "-B", "part/t/8", "part/t/4");
    writeFileSync(join(cap, "src/mid.mjs"), 'export { hub as mid } from "./hub.mjs";\n');
    git("commit", "-qam", "part/t/8");
  });
  const on = (branch, args, extra = {}) => {
    git("checkout", "-q", branch);
    return hook(args, { STUB_LIST: LIST, ...extra }, cap, cap);
  };
  const line = (full, of, n) =>
    `The affected tests reach ${full} test files, over the cap of ${of} (RISA_AFFECTED_CAP): the unit step runs ${n} of them`;

  it("runs only the changed tests and the direct importers' tests over the cap, and says so", () => {
    const mark = { RISA_CHECK_CAPPED: join(state, "capped") };
    const r = on("part/t/4", ["slice", base, "0"], { RISA_AFFECTED_CAP: "3", ...mark });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(line(5, 3, 3));
    // The capped mark `check` records as `--capped`, which land won't read (RISA-2174).
    expect(existsSync(mark.RISA_CHECK_CAPPED)).toBe(true);
    on("part/t/4", ["slice", base, "0"], mark);
    expect(existsSync(mark.RISA_CHECK_CAPPED)).toBe(false);
    expect(r.out).toContain("leaves the rest to the wave's CI run.");
    expect(r.out).toContain("affected: src/new.test.mjs src/hub.test.mjs src/user.test.mjs\n");
    expect(on("part/t/4", ["--files", "slice", base, "0"], { RISA_AFFECTED_CAP: "3" }).out).toBe("3\n");
  });

  it("drops the direct importers' tests when they alone pass the cap, and names both counts (RISA-1576)", () => {
    const r = on("part/t/4", ["slice", base, "0"], { RISA_AFFECTED_CAP: "1" });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(line(5, 1, 1));
    expect(r.out).toContain(
      "the 2 tests importing a changed module directly pass the cap too, so it drops them",
    );
    expect(r.out).not.toContain("the other changed modules");
    expect(r.out).toContain("affected: src/new.test.mjs\n");
    expect(on("part/t/4", ["--files", "slice", base, "0"], { RISA_AFFECTED_CAP: "1" }).out).toBe("1\n");
    const c = on("part/t/3", ["slice", base, "0"], { RISA_AFFECTED_CAP: "1" });
    expect(c.status, c.err).toBe(0);
    expect(c.out).toContain(line(6, 1, 2));
    expect(c.out).toContain("affected: src/c.test.mjs src/new.test.mjs\n");
    expect(on("part/t/4", ["slice", base, "0"], { RISA_AFFECTED_CAP: "2" }).out).toContain(
      "affected: src/new.test.mjs src/hub.test.mjs src/user.test.mjs\n",
    );
  });

  it("names the importers it kept beside those it dropped (RISA-2433)", () => {
    const r = on("part/t/8", ["slice", base, "0"], { RISA_AFFECTED_CAP: "1" });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("the tests importing the other changed modules directly");
    expect(r.out).toContain("the 2 tests importing a widely imported module directly");
    expect(r.out).toContain("affected: src/new.test.mjs src/far.test.mjs\n");
  });

  it("adds the Check files over the cap", () => {
    const r = on("part/t/3", ["slice", base, "0"], { RISA_AFFECTED_CAP: "3" });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(line(6, 3, 4));
    expect(r.out).toContain("affected: src/c.test.mjs src/new.test.mjs src/hub.test.mjs src/user.test.mjs\n");
    expect(on("part/t/3", ["--files", "slice", base, "0"], { RISA_AFFECTED_CAP: "3" }).out).toBe("4\n");
  });

  it("narrows named to the tests naming one changed prd.sh case's command, and to every test running it outside its cases (RISA-1570)", () => {
    const one = on("part/t/5", ["slice", base, "0"], { RISA_AFFECTED_CAP: "1" });
    expect(one.status, one.err).toBe(0);
    expect(one.out).toContain(line(6, 1, 1));
    expect(one.out).toContain("affected: loops/sample-run.test.mjs\n");
    const all = on("part/t/6", ["slice", base, "0"], { RISA_AFFECTED_CAP: "2" });
    expect(all.status, all.err).toBe(0);
    expect(all.out).toContain(line(7, 2, 2));
    expect(all.out).toContain("affected: loops/sample-run.test.mjs loops/stack-run.test.mjs\n");
  });

  it("drops the tests naming a changed script when they alone pass the cap, and names the count (RISA-1689)", () => {
    const r = on("part/t/7", ["slice", base, "0"], { RISA_AFFECTED_CAP: "1" });
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(line(8, 1, 2));
    expect(r.out).toContain(
      "(the Check files, the changed tests and those importing a changed module directly; " +
        "the 2 tests naming changed scripts pass the cap too, so it drops them)",
    );
    expect(r.out).toContain("affected: src/c.test.mjs src/new.test.mjs\n");
    expect(on("part/t/7", ["--files", "slice", base, "0"], { RISA_AFFECTED_CAP: "1" }).out).toBe("2\n");
    // Fewer than the cap: they run, as before.
    const kept = on("part/t/7", ["slice", base, "0"], { RISA_AFFECTED_CAP: "2" });
    expect(kept.status, kept.err).toBe(0);
    expect(kept.out).toContain(line(8, 2, 4));
    expect(kept.out).not.toContain("so it drops them");
    expect(kept.out).toContain(
      "affected: src/c.test.mjs loops/sample-run.test.mjs loops/stack-run.test.mjs src/new.test.mjs\n",
    );
    // No Check field: only the changed tests, none here, so no test runs.
    const bare = on("part/t/6", ["slice", base, "0"], { RISA_AFFECTED_CAP: "1" });
    expect(bare.status, bare.err).toBe(0);
    expect(bare.out).toContain(line(7, 1, 0));
    expect(bare.out).not.toContain("affected:");
  });

  it("runs the full list as now under the cap, the default 40 or a higher RISA_AFFECTED_CAP", () => {
    for (const extra of [{}, { RISA_AFFECTED_CAP: "5" }]) {
      const r = on("part/t/4", ["slice", base, "0"], extra);
      expect(r.status, r.err).toBe(0);
      expect(r.out).not.toContain("over the cap");
      expect(r.out).toContain("affected: src/hub.mjs src/new.test.mjs\n");
      expect(on("part/t/4", ["--files", "slice", base, "0"], extra).out).toBe("5\n");
    }
    const r = on("part/t/3", ["slice", base, "0"]);
    expect(r.out).not.toContain("over the cap");
    expect(r.out).toContain("affected: src/c.test.mjs src/hub.mjs src/new.test.mjs\n");
  });

  it("runs an affectedTests that isn't vitest related as now, whatever the cap", () => {
    const cfg = JSON.parse(readFileSync(join(cap, "risa.json"), "utf8"));
    const other = { ...cfg, commands: { ...cfg.commands, affectedTests: "echo affected:" } };
    writeFileSync(join(cap, "risa.json"), JSON.stringify(other));
    try {
      const r = on("part/t/4", ["slice", base, "0"], { RISA_AFFECTED_CAP: "0" });
      expect(r.status, r.err).toBe(0);
      expect(r.out).not.toContain("over the cap");
      expect(r.out).toContain("affected: src/hub.mjs src/new.test.mjs\n");
    } finally {
      writeFileSync(join(cap, "risa.json"), JSON.stringify(cfg));
    }
  });
});

describe("a slice check's importer bound, per file, through the hook (RISA-2640)", () => {
  // The slice changes src/wide.mjs, whose own test and four others reach it (w4 through
  // src/wmid.mjs), past a bound of 2, and src/narrow.mjs, which n1 imports and n2 reaches
  // through src/nmid.mjs, within it; slice 2 also moves src/solo.mjs. The repo's
  // loops/importer-tests.mjs runs the real module, made to fail on $STUB_FAIL's read:
  // `moves` and `targets` hand it a ref git can't read, `bound` a cap it refuses.
  const PLAN =
    "# T plan\n\n## Slice 1: two modules\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 2: two modules and a move\n\nStack: no · Reads: a · Tests: unit\n";
  const WRAPPER = [
    'export * from "./importer-tests.real.mjs";',
    'import { spawnSync } from "node:child_process";',
    'import { readFileSync } from "node:fs";',
    'import { isMain } from "./is-main.mjs";',
    "if (isMain(import.meta.url)) {",
    "  const args = process.argv.slice(2);",
    "  const fail = process.env.STUB_FAIL;",
    '  const mode = args.includes("--targets") ? "targets" : args.includes("--moves") ? "moves" : args.includes("--bound") ? "bound" : "";',
    "  if (fail && fail === mode) {",
    '    const at = args.indexOf(mode === "bound" ? "--cap" : "--moves");',
    '    args[at + 1] = mode === "bound" ? "x" : "no-such-ref";',
    "  }",
    '  const real = new URL("./importer-tests.real.mjs", import.meta.url).pathname;',
    '  const r = spawnSync(process.execPath, [real, ...args], { input: readFileSync(0), stdio: ["pipe", "inherit", "inherit"] });',
    "  process.exit(r.status ?? 1);",
    "}",
    "",
  ].join("\n");
  const LIST = [
    "src/n1.test.mjs",
    "src/n2.test.mjs",
    "src/w1.test.mjs",
    "src/w2.test.mjs",
    "src/w3.test.mjs",
    "src/w4.test.mjs",
    "src/wide.test.mjs",
  ];
  let dir, base;
  const git = (...a) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  beforeAll(() => {
    dir = join(root, "bound");
    makeRepo(dir, {
      files: {
        ...sampleData(),
        "work/plans/t-plan.md": PLAN,
        "related.sh": [
          "#!/bin/sh",
          'if [ "$2" = list ]; then echo "$STUB_LIST" | tr , "\\n" | sed "s/^/[tools:unit] /"; exit 0; fi',
          "shift 3",
          'echo "affected: $*"',
          "",
        ].join("\n"),
        "src/wide.mjs": "export const wide = 1;\n",
        "src/wmid.mjs": 'export { wide } from "./wide.mjs";\n',
        "src/narrow.mjs": "export const narrow = 1;\n",
        "src/nmid.mjs": 'export { narrow } from "./narrow.mjs";\n',
        "src/solo.mjs": "export const solo = 1;\n",
        "src/wide.test.mjs": 'import { wide } from "./wide.mjs";\n',
        "src/w1.test.mjs": 'import { wide } from "./wide.mjs";\n',
        "src/w2.test.mjs": 'import { wide } from "./wide.mjs";\n',
        "src/w3.test.mjs": 'import { wide } from "./wide.mjs";\n',
        "src/w4.test.mjs": 'import { wide } from "./wmid.mjs";\n',
        "src/n1.test.mjs": 'import { narrow } from "./narrow.mjs";\n',
        "src/n2.test.mjs": 'import { narrow } from "./nmid.mjs";\n',
      },
    });
    const cfg = JSON.parse(readFileSync(join(dir, "risa.json"), "utf8"));
    Object.assign(cfg.commands, {
      staticCheck: "true",
      testFile: "echo test file:",
      affectedTests: "sh related.sh vitest related --run",
    });
    writeFileSync(join(dir, "risa.json"), JSON.stringify(cfg));
    const real = join(dir, "loops/importer-tests.mjs");
    writeFileSync(join(dir, "loops/importer-tests.real.mjs"), readFileSync(real, "utf8"));
    writeFileSync(real, WRAPPER);
    git("add", "-A");
    git("commit", "-qm", "config");
    base = git("rev-parse", "HEAD").stdout.trim();
    git("checkout", "-q", "-B", "part/t/1");
    writeFileSync(join(dir, "src/wide.mjs"), "export const wide = 2;\n");
    writeFileSync(join(dir, "src/narrow.mjs"), "export const narrow = 2;\n");
    git("commit", "-qam", "the slice");
    git("checkout", "-q", "-B", "part/t/2");
    mkdirSync(join(dir, "src/lib"));
    git("mv", "src/solo.mjs", "src/lib/solo.mjs");
    git("commit", "-qm", "a move");
  });
  const on = (branch, args, extra = {}) => {
    git("checkout", "-q", branch);
    return hook(args, { STUB_LIST: LIST.join(","), RISA_IMPORTER_BOUND: "2", ...extra }, dir, dir);
  };
  const PAST = ["src/w2.test.mjs", "src/w3.test.mjs", "src/w4.test.mjs"];
  const NARROWED = "affected: src/n1.test.mjs src/n2.test.mjs src/w1.test.mjs src/wide.test.mjs\n";

  it("within the cap, keeps the file under the bound whole and names every test it drops", () => {
    for (const branch of ["part/t/1", "part/t/2"]) {
      const r = on(branch, ["slice", base, "0"]);
      expect(r.status, r.err).toBe(0);
      expect(r.out).toContain("within the cap of 40");
      // narrow's transitive n2 stays; wide keeps its own test and the first of the rest.
      expect(r.out).toContain(NARROWED);
      const named = r.out.match(/the wave's CI run the (\d+) tests past the bound of 2 .*: (.*)\.\n/);
      expect(named?.[1]).toBe(String(PAST.length));
      expect(named?.[2].split(" ").sort()).toEqual(PAST);
      expect(on(branch, ["--files", "slice", base, "0"]).out).toBe("4\n");
    }
  });

  it("selects the full set with the bound off, when the moved files' new paths can't be read", () => {
    const r = on("part/t/2", ["slice", base, "0"], { STUB_FAIL: "targets" });
    expect(r.status, r.err).toBe(0);
    expect(r.err.split("\n").filter((l) => l.includes("moves"))).toEqual([
      expect.stringContaining("couldn't read the moved files' new paths"),
    ]);
    expect(r.out).not.toContain("past the bound");
    expect(r.out).toContain("affected: src/lib/solo.mjs src/narrow.mjs src/wide.mjs\n");
    expect(on("part/t/2", ["--files", "slice", base, "0"], { STUB_FAIL: "targets" }).out).toBe(
      `${LIST.length}\n`,
    );
  });

  it("falls back to the full list when the moves read or the bound fails, saying why once", () => {
    const moves = on("part/t/2", ["slice", base, "0"], { STUB_FAIL: "moves", RISA_IMPORTER_BOUND: "40" });
    expect(moves.status, moves.err).toBe(0);
    expect(moves.err.split("\n").filter((l) => l.includes("moves"))).toHaveLength(1);
    expect(moves.err).toContain(
      "couldn't read the slice's moves (importer-tests.mjs --moves failed: can't read",
    );
    expect(moves.out).toContain("affected: src/lib/solo.mjs src/narrow.mjs src/wide.mjs\n");
    const bound = on("part/t/1", ["slice", base, "0"], { STUB_FAIL: "bound" });
    expect(bound.status, bound.err).toBe(0);
    expect(bound.err).toContain(
      `couldn't narrow the affected tests by the cap or the bound (importer-tests.mjs failed), so it runs all ${LIST.length}`,
    );
    expect(bound.out).not.toContain("past the bound");
    expect(bound.out).toContain("affected: src/narrow.mjs src/wide.mjs\n");
  });
});

describe("a slice check runs the doc budget as land does (RISA-1512)", () => {
  // A sample repo whose docBudget hook stands in for a project's: in land mode it
  // measures docs/ at --head against <base>, a 20 B budget, and exits 1 for a doc
  // over it and bigger than at the base, naming it; a doc over and not grown only
  // warns. Slice 1 grows docs/x.md past it; slice 2 leaves docs/big.md, already
  // over, as it was.
  const BUDGET = [
    "#!/bin/sh",
    'echo "$*" >> budget-calls',
    'base=$2 head=$4 code=0 cap="${STUB_BUDGET:-20}"',
    'for f in $(git ls-tree -r --name-only "$head" docs); do',
    '  size=$(git cat-file -s "$head:$f"); was=$(git cat-file -s "$base:$f" 2>/dev/null || echo 0)',
    '  [ "$size" -gt "$cap" ] || continue',
    '  if [ "$size" -gt "$was" ]; then echo "$f: $size B, over its $cap B (was $was B)" >&2; code=1',
    '  else echo "doc budget: $f: $size B, over its $cap B (a warning: not grown)"; fi',
    "done",
    "exit ${STUB_BUDGET_EXIT:-$code}",
    "",
  ].join("\n");
  let dir, base;
  const git = (...a) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  const setHook = (cmd) => {
    const cfg = JSON.parse(readFileSync(join(dir, "risa.json"), "utf8"));
    if (cmd) cfg.hooks.docBudget = cmd;
    else delete cfg.hooks.docBudget;
    writeFileSync(join(dir, "risa.json"), JSON.stringify(cfg));
  };
  beforeAll(() => {
    dir = join(root, "budget");
    makeRepo(dir, {
      files: {
        ...sampleData(),
        "budget.sh": BUDGET,
        "docs/x.md": "# X\n",
        "docs/big.md": "# Big\n\nAlready over its budget.\n",
      },
    });
    writeFileSync(join(dir, ".git/info/exclude"), "budget-calls\n", { flag: "a" });
    setHook("sh budget.sh");
    git("add", "-A");
    git("commit", "-qm", "config");
    base = git("rev-parse", "HEAD").stdout.trim();
    git("checkout", "-q", "-B", "part/t/1", base);
    writeFileSync(join(dir, "docs/x.md"), "# X\n\nGrown past its budget here.\n");
    git("commit", "-qam", "slice 1");
    git("checkout", "-q", "-B", "part/t/2", base);
    writeFileSync(join(dir, "docs/x.md"), "# X, a\n");
    git("commit", "-qam", "slice 2");
  });
  const on = (n, mode = "slice", extra = {}, ref = `part/t/${n}`) => {
    git("checkout", "-q", ref);
    rmSync(join(dir, "budget-calls"), { force: true });
    return hook([mode, base, "0"], extra, dir, dir);
  };
  const calls = () =>
    existsSync(join(dir, "budget-calls")) ? readFileSync(join(dir, "budget-calls"), "utf8").trim() : "";

  it("fails a slice that grows a doc past its budget, naming the doc, its size and budget, as its first step", () => {
    const r = on(1);
    expect(r.status).toBe(1);
    expect(r.step).toBe("budget");
    expect(r.err).toContain("grows a doc past its budget");
    expect(r.err).toContain("docs/x.md: 33 B, over its 20 B (was 4 B)\n");
    expect(r.out).not.toContain("sample check:");
    expect(r.times).toEqual([]);
    expect(calls()).toBe(`land ${base} --head ${git("rev-parse", "part/t/1").stdout.trim()} --repo ${dir}`);
  });

  // RISA-2657: the wave's merged slices can grow a doc past it that no slice did alone.
  it("fails a quick check on a prd branch that grows a doc past its budget, measured from the check's base", () => {
    git("branch", "-f", "topic/t", "part/t/1");
    const r = on(1, "quick", {}, "topic/t");
    expect(r.status).toBe(1);
    expect(r.step).toBe("budget");
    expect(r.err).toContain("docs/x.md: 33 B, over its 20 B (was 4 B)\n");
    expect(r.out).not.toContain("sample check:");
    git("checkout", "-q", "part/t/2");
    git("branch", "-f", "topic/t", "part/t/2");
    const ok = on(2, "quick", {}, "topic/t");
    expect(ok.status, ok.err).toBe(0);
    expect(ok.out).toContain("sample check: quick ");
  });

  it("only warns for a doc already over that the slice didn't grow, and runs the check", () => {
    const r = on(2);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain("doc budget: docs/big.md: 32 B, over its 20 B (a warning: not grown)\n");
    expect(r.out).toContain("sample check: slice ");
    expect(r.err).not.toContain("past its budget");
  });

  it("fails on a hook that didn't run, telling it from a breach", () => {
    const r = on(2, "slice", { STUB_BUDGET_EXIT: "3" });
    expect(r.status).toBe(3);
    expect(r.err).toContain("the config's docBudget hook) failed to run (exit 3)");
    expect(r.err).not.toContain("past its budget");
  });

  it("fails on a hook killed by a signal as a failed run, not a breach (RISA-2683)", () => {
    setHook("kill -TERM $$;:");
    try {
      const r = on(1);
      expect(r.step).toBe("budget");
      expect(r.err).toContain("the config's docBudget hook) failed to run (exit 143)");
      expect(r.err).not.toContain("past its budget");
    } finally {
      setHook("sh budget.sh");
    }
  });

  it("runs no budget in a quick or full check, nor with no docBudget hook", () => {
    expect(on(1, "quick")).toMatchObject({ status: 0 });
    expect(calls()).toBe("");
    setHook(null);
    try {
      const r = on(1);
      expect(r.status, r.err).toBe(0);
      expect(r.out).toMatch(/^sample check: slice /);
      expect(r.err).not.toContain("past its budget");
      expect(calls()).toBe("");
    } finally {
      setHook("sh budget.sh");
    }
  });
});

describe("the check's tooling step reruns a failed test file", () => {
  it("a file that passes alone passes the step and is reported as a flake", () => {
    const r = hook(["slice", "abc123", "1"], { STUB_TESTS: "a.test.mjs:1" });
    expect(r.status).toBe(0);
    expect(r.flaky).toEqual(["a.test.mjs"]);
    expect(r.failed).toEqual([]);
    expect(r.ran).toEqual([TOOLS, "run --no-file-parallelism --project tools:unit a.test.mjs"]);
  });

  it("a file that fails twice fails the step, and a file that passed the rerun is a flake", () => {
    const r = hook(["slice", "abc123", "1"], { STUB_TESTS: "a.test.mjs:2,b.test.mjs:1" });
    expect(r.status).toBe(1);
    expect(r.step).toBe("tooling");
    expect(r.failed).toEqual(["a.test.mjs"]);
    expect(r.flaky).toEqual(["b.test.mjs"]);
    expect(r.out).toContain("tooling: failed again: a.test.mjs");
  });

  it("doesn't rerun after an unhandled error, or past the limit of failed files", () => {
    const u = hook(["slice", "abc123", "1"], { STUB_TESTS: "a.test.mjs:1", STUB_UNHANDLED: "1" });
    expect(u.status).toBe(1);
    expect(u.failed).toEqual(["a.test.mjs"]);
    expect(u.ran).toEqual([TOOLS]);
    const m = hook(["slice", "abc123", "1"], {
      STUB_TESTS: "a.test.mjs:1,b.test.mjs:1",
      RISA_CHECK_RERUN_MAX: "1",
    });
    expect(m.status).toBe(1);
    expect(m.failed).toEqual(["a.test.mjs", "b.test.mjs"]);
    expect(m.ran).toEqual([TOOLS]);
  });
  it("reruns when only a passing test's title says unhandled error (B-623, B-860)", () => {
    const r = hook(["slice", "abc123", "1"], {
      STUB_TESTS: "a.test.mjs:1",
      STUB_TITLE: "doesn't rerun after an Unhandled Error or an unhandled error",
    });
    expect(r.status).toBe(0);
    expect(r.flaky).toEqual(["a.test.mjs"]);
    expect(r.out).not.toContain("an unhandled error, so no rerun");
    expect(r.ran).toEqual([TOOLS, `run --no-file-parallelism --project tools:unit a.test.mjs`]);
  });
});

describe("the check's tooling step's times", () => {
  it("writes its seconds and its slowest files to the check's state directory", () => {
    const times = ["slow.test.mjs:90", ...Array.from({ length: 11 }, (_, i) => `t${i}.test.mjs:${i}`)];
    const r = hook(["slice", "abc123", "1"], { STUB_TIMES: times.join(",") });
    expect(r.status).toBe(0);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/), expect.stringMatching(/^\d+ tooling$/)]);
    expect(r.slowest).toHaveLength(10);
    expect(r.slowest.slice(0, 2)).toEqual(["90 slow.test.mjs", "10 t10.test.mjs"]);
  });

  it("times a failed step too, its rerun included", () => {
    const r = hook(["slice", "abc123", "1"], { STUB_TESTS: "a.test.mjs:2" });
    expect(r.status).toBe(1);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/), expect.stringMatching(/^\d+ tooling$/)]);
  });

  it("writes only the project's check's time when the plan runs no tooling tests", () => {
    const r = hook(["slice", "abc123", "0"]);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/)]);
    expect(r.slowest).toEqual([]);
  });
});

describe("check-tooling.mjs", () => {
  it("finds an unhandled error only in Vitest's own report line, never in a test's title", () => {
    expect(unhandledError("\nVitest caught 1 unhandled error during the test run.\nThis might cause")).toBe(
      true,
    );
    expect(unhandledError("\x1b[31m\x1b[1m\nVitest caught 2 unhandled errors during the test run.")).toBe(
      true,
    );
    expect(unhandledError("x\n\x1b[31mVitest caught 1 unhandled error during the test run.")).toBe(true);
    expect(unhandledError("There were unhandled errors during test collection\n")).toBe(true);
    expect(
      unhandledError(
        " ✓ scripts/x.test.mjs > the check > doesn't rerun after an unhandled error 12ms\n" +
          " ✓ scripts/x.test.mjs > Unhandled Error and Unhandled Rejection are named 3ms\n" +
          " ✓ a > says Vitest caught 1 unhandled error during the test run 1ms\n",
      ),
    ).toBe(false);
  });

  it("names the projects, and none for a config with no tooling tests", () => {
    const config = { testProjects: { tooling: ["t:unit"], browserHarness: "t:browser" } };
    expect(checkProjects(config, false)).toEqual(["t:unit"]);
    expect(checkProjects(config, true)).toEqual(["t:unit", "t:browser"]);
    expect(checkProjects({ testProjects: { tooling: ["t:unit"] } }, true)).toEqual(["t:unit"]);
    expect(checkProjects({}, true)).toBeNull();
  });

  it("reads the slowest files of a report, and none of a broken one", () => {
    const report = JSON.stringify({
      testResults: [
        { name: "/r/a.test.mjs", status: "passed", startTime: 0, endTime: 1500 },
        { name: "/r/b.test.mjs", status: "failed", startTime: 0, endTime: 4000 },
        { name: "/r/c.test.mjs", status: "passed" },
      ],
    });
    expect(slowestFiles(report, "/r")).toEqual([
      { name: "b.test.mjs", seconds: 4 },
      { name: "a.test.mjs", seconds: 1.5 },
    ]);
    expect(slowestFiles("not json", "/r")).toEqual([]);
  });

  it("reads the failed files of a report, and none of a broken one", () => {
    const report = JSON.stringify({
      testResults: [
        { name: "/r/b.test.mjs", status: "failed" },
        { name: "/r/a.test.mjs", status: "failed" },
        { name: "/r/ok.test.mjs", status: "passed" },
      ],
    });
    expect(failedFiles(report, "/r")).toEqual(["a.test.mjs", "b.test.mjs"]);
    expect(failedFiles("not json", "/r")).toEqual([]);
  });
});

describe("a failing typecheck fails the quick check with its code (RISA-1601)", () => {
  // A sample repo whose commands.typecheck prints "typecheck failed" and exits 3
  // (TC_EXIT moves it), and whose check hook runs that typecheck first; on a prd
  // branch with a fix since its trunk, so a quick check with affectedTests set
  // runs the static step (no staticCheck: the typecheck), and without it the hook.
  let tc, base;
  const git = (...a) => runGroup("git", ["-C", tc, ...a], { encoding: "utf8" });
  const config = (affected) => {
    const cfg = JSON.parse(readFileSync(join(tc, "risa.json"), "utf8"));
    const { affectedTests: _a, staticCheck: _s, ...commands } = cfg.commands;
    cfg.commands = { ...commands, typecheck: "sh tools/typecheck.sh" };
    if (affected) cfg.commands.affectedTests = "echo affected:";
    cfg.hooks.check = "sh tools/tc-hook.sh";
    writeFileSync(join(tc, "risa.json"), JSON.stringify(cfg));
  };
  beforeAll(() => {
    tc = join(root, "typecheck");
    makeRepo(tc, {
      files: {
        ...sampleData(),
        "src/x.mjs": "export const x = 1;\n",
        "tools/typecheck.sh": 'echo "typecheck failed"; exit "${TC_EXIT:-3}"\n',
        "tools/tc-hook.sh": 'sh tools/typecheck.sh || exit\necho "hook tests ran"\n',
      },
    });
    base = git("rev-parse", "HEAD").stdout.trim();
    git("checkout", "-q", "-B", "topic/tc");
    writeFileSync(join(tc, "src/x.mjs"), "export const x = 2;\n");
    git("commit", "-qam", "a fix");
    mkdirSync(join(tc, "node_modules/.bin"), { recursive: true });
    writeFileSync(join(tc, "node_modules/.bin/vitest"), STUB);
    chmodSync(join(tc, "node_modules/.bin/vitest"), 0o755);
  });

  it("exits with the typecheck's code in the static step, with affectedTests set, and runs no test", () => {
    config(true);
    const r = hook(["quick", base, "1"], {}, tc, tc);
    expect(r.status).toBe(3);
    expect(r.out).toContain("typecheck failed\n");
    expect(r.out).not.toContain("affected:");
    expect(r.step).toBe("static");
    expect(r.ran).toEqual([]);
    expect(hook(["quick", base, "1"], { TC_EXIT: "0" }, tc, tc).out).toContain("affected: src/x.mjs\n");
  });

  it("exits with the typecheck's code through the hook, with affectedTests unset, and runs no test", () => {
    config(false);
    const r = hook(["quick", base, "1"], {}, tc, tc);
    expect(r.status).toBe(3);
    expect(r.out).toBe("typecheck failed\n");
    expect(r.ran).toEqual([]);
    expect(hook(["quick", base, "0"], { TC_EXIT: "0" }, tc, tc).status).toBe(0);
  });
});

describe("the store's plan copies, formatted by a hook run in the sample repo (RISA-1557)", () => {
  // A _Status_ row wider than its column: what Prettier pads the table for.
  const UNFORMATTED =
    "# Plan: t\n\n## Status\n\n| Slice | Merge |\n| ----- | ----- |\n| 1 | 0123456789abcdef |\n";
  let fmt;
  beforeAll(() => {
    fmt = join(root, "fmt");
    makeRepo(fmt, { files: sampleData() });
    mkdirSync(join(fmt, "node_modules/.bin"), { recursive: true });
    writeFileSync(join(fmt, "node_modules/.bin/vitest"), STUB);
    chmodSync(join(fmt, "node_modules/.bin/vitest"), 0o755);
    // The project's Prettier: this checkout's, linked in.
    const prettier = dirname(createRequire(import.meta.url).resolve("prettier/package.json"));
    symlinkSync(prettier, join(fmt, "node_modules/prettier"));
    // A store copy: untracked, and in info/exclude.
    writeFileSync(join(fmt, "work/plans/t-plan.md"), UNFORMATTED);
    appendFileSync(join(fmt, ".git/info/exclude"), "/work/plans/t-plan.md\n");
  });

  it("imports what check-plan-format.mjs needs, and formats the copy", () => {
    const r = hook(["slice", "abc123", "0"], {}, fmt, fmt);
    expect(r.status, r.err).toBe(0);
    expect(r.err).not.toContain("ERR_MODULE_NOT_FOUND");
    expect(r.out).toContain("Formatted the store's plan copy work/plans/t-plan.md");
    const text = readFileSync(join(fmt, "work/plans/t-plan.md"), "utf8");
    expect(text).not.toBe(UNFORMATTED);
    expect(text).toContain("| 1     | 0123456789abcdef |");
  });
});
