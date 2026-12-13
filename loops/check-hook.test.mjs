// check-hook.sh, the core's side of the check hook, on the sample project: it runs
// the project's check (the config's hooks.check, the sample's two-line script)
// with the mode, the base and the own test files, and then, when the plan says the
// diff touches the tooling, the tooling tests (check-tooling.mjs) with the
// check's rerun rules and state files, after the project-data check
// (project-check.mjs), which passes on the repo's sample data. A stub vitest
// stands in for the tests.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkProjects, failedFiles, slowestFiles, unhandledError } from "./check-tooling.mjs";
import { makeRepo as makeSampleRepo, sampleData } from "./sample-project/repo.mjs";
import { copyBacklog } from "./test-support/test-backlog-files.mjs";
import { runGroup, tempDir } from "./test-support/test-temp.mjs";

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
if (args[0] === "list" && args.includes("--project") && !args.some((a) => a.startsWith("--json="))) {
  if (!process.env.STUB_LIST) process.exit(1);
  for (const f of process.env.STUB_LIST.split(",")) console.log("[tools:unit] " + f);
  process.exit(0);
}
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

// The words after `tag` on each line of `text` that starts with it, a list a line.
const words = (/** @type {string} */ text, /** @type {string} */ tag) =>
  text
    .split("\n")
    .filter((l) => l.startsWith(`${tag} `) || l === tag)
    .map((l) => l.slice(tag.length).trim().split(/\s+/).filter(Boolean));
// The files a text names (a path with an extension), in order: what the hook's
// lines name, read without their wording.
const named = (/** @type {string} */ text) =>
  text.match(/(?:[\w.-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:mjs|ts|tsx|json|md|sh)\b/g) ?? [];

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
  const out = r.stdout ?? "";
  return {
    status: r.status,
    out,
    err: r.stderr,
    // The stubs' lists: the sample check's arguments, testFile's and affectedTests'
    // files, the stub pnpm's folder and arguments, the quarantine stub's run and
    // skipped tests; null for a stub that never ran.
    sample: words(out, "sample check:")[0] ?? null,
    testFile: words(out, "test file:")[0] ?? null,
    affected: words(out, "affected:")[0] ?? null,
    pnpm: words(out, "pnpm ran:")[0] ?? null,
    tested: words(out, "ran:").flat(),
    skipped: words(out, "skipped:").flat(),
    // --steps' steps and --files' count
    steps: out.trim().split(","),
    count: /^\d+\n$/.test(out) ? Number(out) : null,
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
    expect(r.sample).toEqual(["slice", "abc123", "a.int.test.ts", "b.browser.test.tsx"]);
    expect(r.ran).toEqual([]);
    // only the project's check's time when the plan runs no tooling tests
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/)]);
    expect(r.slowest).toEqual([]);
  });

  it("runs it from the repo's root, wherever it is started", () => {
    mkdirSync(join(repo, "work"), { recursive: true });
    const r = hook(["quick", "abc123", "0"], {}, join(repo, "work"));
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toEqual(["quick", "abc123"]);
  });

  it("fails with the check's own code, and runs no tooling test after a failed check", () => {
    const r = hook(["full", "abc123", "1"], { SAMPLE_CHECK_EXIT: "5" });
    expect(r.status).toBe(5);
    expect(r.ran).toEqual([]);
  });

  it("then runs the config's tooling projects, and the browser harness's when the plan asks for it", () => {
    const r = hook(["slice", "abc123", "1"]);
    expect(r.status).toBe(0);
    expect(r.sample).toEqual(["slice", "abc123"]);
    expect(r.ran).toEqual([TOOLS]);
    expect(r.step).toBe("tooling");
    expect(hook(["full", "abc123", "2"]).ran).toEqual([`${TOOLS} --project tools:browser`]);
  });

  it("runs no tooling test again that the hook ran and passed (RISA-1273)", () => {
    const r = hook(["full", "abc123", "1"], { SAMPLE_CHECK_PROJECTS: "tools:unit other:unit" });
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toEqual(["full", "abc123"]);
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
    expect(r.ran).toEqual([TOOLS]);
  });

  it("fails the tooling step on the project-data check, naming the file, before any test", () => {
    const inbox = join(repo, "work/inbox.md");
    const text = readFileSync(inbox, "utf8");
    rmSync(inbox);
    try {
      const r = hook(["slice", "abc123", "1"]);
      expect(r.status).toBe(1);
      expect(named(r.out)).toContain("work/inbox.md");
      expect(r.step).toBe("tooling");
      expect(r.ran).toEqual([]);
    } finally {
      writeFileSync(inbox, text);
    }
  });

  it("runs only the docs guards, and counts no test file so no lease is taken, for a Markdown-only slice diff with no testFile (RISA-3670)", () => {
    const git = (...a) => runGroup("git", ["-C", repo, ...a], { encoding: "utf8" });
    const branch = git("branch", "--show-current").stdout.trim();
    git("checkout", "-q", "-B", "part/t/9");
    const base = git("rev-parse", "HEAD").stdout.trim();
    const prettier = join(repo, "node_modules/.bin/prettier");
    writeFileSync(prettier, '#!/bin/sh\necho "prettier ran: $*"\n');
    chmodSync(prettier, 0o755);
    try {
      writeFileSync(join(repo, "notes.md"), "# Notes\n");
      git("add", "notes.md");
      git("commit", "-q", "-m", "docs: notes");
      expect(hook(["--files", "slice", base, "1"]).count).toBe(0);
      const r = hook(["slice", base, "1"]);
      expect(r.status, r.err).toBe(0);
      expect(r.sample).toBeNull();
      expect(r.ran).toEqual([]);
      expect(words(r.out, "prettier ran:")).toEqual([["--check", "--ignore-unknown", "notes.md"]]);
      // one code file among them: the project's check runs as before
      writeFileSync(join(repo, "notes.ts"), "export {};\n");
      git("add", "notes.ts");
      git("commit", "-q", "-m", "feat: notes");
      expect(hook(["slice", base, "0"]).sample).toEqual(["slice", base]);
      // no Prettier: the guard is skipped, saying so, and the check still passes (RISA-3690)
      git("reset", "-q", "HEAD~1");
      rmSync(join(repo, "notes.ts"));
      rmSync(prettier);
      const bare = hook(["slice", base, "1"]);
      expect(bare.status, bare.err).toBe(0);
      expect(bare.out).toContain("node_modules/.bin/prettier");
      expect(readFileSync(join(state, "notes"), "utf8")).toContain("node_modules/.bin/prettier");
    } finally {
      git("reset", "-q", base);
      git("checkout", "-q", branch);
      for (const f of ["notes.md", "notes.ts", "node_modules/.bin/prettier"])
        rmSync(join(repo, f), { force: true });
    }
  });

  it("fails with no check hook in the config", () => {
    const text = readFileSync(join(repo, "risa.json"), "utf8");
    const { hooks: _h, ...cfg } = JSON.parse(text);
    writeFileSync(join(repo, "risa.json"), JSON.stringify(cfg));
    try {
      const r = hook(["slice", "abc123", "1"]);
      expect(r.status).toBe(2);
      expect(r.sample).toBeNull();
      expect(r.ran).toEqual([]);
    } finally {
      writeFileSync(join(repo, "risa.json"), text);
    }
  });
});

describe("the tooling step after the slice's own check (RISA-1015)", () => {
  // A sample repo whose config sets commands.testFile and staticCheck (stubs), on
  // slice branches part/t/3 (Check: loops/a.test.mjs) and part/t/4 (no Check).
  const PLAN =
    "# T plan\n\n## Slice 3: one file\n\nStack: no · Reads: a · Tests: unit · Check: loops/a.test.mjs\n\n" +
    "## Slice 4: no field\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 5: a command\n\nStack: no · Reads: a · Tests: unit · Check: pnpm docs:budget\n\n" +
    "## Slice 10: a backticked command\n\nStack: no · Reads: a · Tests: unit · Check: `echo made > ../made.marker && pnpm docs:budget`\n\n" +
    "## Slice 11: prose\n\nStack: no · Reads: a · Tests: unit · Check: the land and check-tooling test files you touch\n";
  let own;
  beforeAll(() => {
    own = join(root, "own");
    // The Check file committed: one the commit doesn't hold fails the check (RISA-3170).
    makeRepo(own, { files: { ...sampleData(), "work/plans/t-plan.md": PLAN, "loops/a.test.mjs": "" } });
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
      '#!/bin/sh\necho "pnpm ran: $PWD $*"\nexit "${STUB_PNPM_EXIT:-0}"\n',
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
    expect(r.testFile).toEqual(["loops/a.test.mjs"]);
    expect(r.sample).toBeNull();
    expect(r.ran).toEqual([`${TOOLS} --passWithNoTests loops/a.test.mjs`]);
    expect(r.step).toBe("tooling");
    // its own steps timed, static and unit, before the tooling step's (RISA-1073)
    expect(r.times).toEqual([
      expect.stringMatching(/^\d+ static$/),
      expect.stringMatching(/^\d+ unit$/),
      expect.stringMatching(/^\d+ tooling$/),
    ]);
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

  it("runs a Check field that is a command as the unit step, in testFile's place, then the whole tooling suite, having no Check files to narrow to (RISA-1143)", () => {
    const path = { PATH: `${join(root, "bin")}:${process.env.PATH}` };
    const r = onSlice(5, "1", path);
    expect(r.status, r.err).toBe(0);
    expect(r.pnpm).toEqual([own, "docs:budget"]);
    expect(r.testFile).toBeNull();
    expect(r.ran).toEqual([TOOLS]);
    expect(r.failed).toEqual([]);
    expect(r.times).toEqual([
      expect.stringMatching(/^\d+ static$/),
      expect.stringMatching(/^\d+ unit$/),
      expect.stringMatching(/^\d+ tooling$/),
    ]);
    const f = onSlice(5, "1", { ...path, STUB_PNPM_EXIT: "3" });
    expect(f.status).toBe(3);
    expect(f.step).toBe("unit");
    expect(f.failed).toEqual(["pnpm docs:budget"]);
    expect(f.ran).toEqual([]);
    expect(f.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
  });

  it("runs a backticked command Check as the command, not its output (RISA-1987)", () => {
    const marker = join(root, "made.marker");
    rmSync(marker, { force: true });
    const r = onSlice(10, "0", { PATH: `${join(root, "bin")}:${process.env.PATH}` });
    expect(r.status, r.err).toBe(0);
    expect(existsSync(marker)).toBe(true);
    expect(r.pnpm).toEqual([own, "docs:budget"]);
    expect(r.step).toBe("unit");
    expect(r.failed).toEqual([]);
  });

  it("runs a prose Check as no Check field, never eval'd into exit 127 (hotfix check-hook-127)", () => {
    const r = onSlice(11);
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toEqual(["slice", "abc123"]);
    expect(r.testFile).toBeNull();
    expect(r.ran).toEqual([TOOLS]);
  });

  it("runs the whole tooling suite as now for a slice with no Check field", () => {
    const r = onSlice(4);
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toEqual(["slice", "abc123"]);
    expect(r.ran).toEqual([TOOLS]);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/), expect.stringMatching(/^\d+ tooling$/)]);
  });

  it("runs no tooling test when the plan says the diff touches none", () => {
    expect(onSlice(3, "0").ran).toEqual([]);
  });

  it("runs a Check file that is also a tooling test once: the unit step's run, not again (RISA-1021)", () => {
    const r = onSlice(3, "1", { STUB_LIST: "loops/a.test.mjs" });
    expect(r.status, r.err).toBe(0);
    expect(r.testFile).toEqual(["loops/a.test.mjs"]);
    expect(r.ran).toEqual([]);
    expect(r.step).toBe("tooling");
  });

  it("--steps prints the steps the check would run, and runs none (RISA-1073)", () => {
    const steps = (n, tooling) => {
      spawnSync("git", ["-C", own, "checkout", "-q", "-B", `part/t/${n}`]);
      return hook(["--steps", "slice", "abc123", tooling], {}, own, own);
    };
    for (const [n, tooling, want] of [
      [3, "1", "static,unit,tooling"],
      [4, "0", "check"],
    ]) {
      const r = steps(n, tooling);
      expect(r.status, r.err).toBe(0);
      expect(r.steps).toEqual(want.split(","));
      expect(r.ran).toEqual([]);
      expect(r.times).toEqual([]);
    }
    expect(hook(["--steps", "full", "abc123", "1"], {}, own, own).steps).toEqual(["check", "tooling"]);
  });

  it("--files counts the test files the check would run, and runs none (RISA-1462)", () => {
    const files = (n) => {
      spawnSync("git", ["-C", own, "checkout", "-q", "-B", `part/t/${n}`]);
      return hook(["--files", "slice", "abc123", "1"], {}, own, own);
    };
    // the Check file through testFile
    expect(files(3)).toMatchObject({ status: 0, count: 1, ran: [], times: [] });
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
        count: all,
        ran: [],
      });
    } finally {
      spawnSync("git", ["-C", own, "rm", "-q", "--cached", "loops/b.test.mjs", "src/c.spec.mjs"]);
      for (const f of ["loops/b.test.mjs", "src/c.spec.mjs", "src/d.test.mjs"]) rmSync(join(own, f));
    }
    // a Check field that is a command: no count
    expect(files(5)).toMatchObject({ status: 1, count: null });
  });

  it("counts and runs no test file on a Markdown-only diff, whatever its Check field names (RISA-2949)", () => {
    const git = (...a) => spawnSync("git", ["-C", own, ...a], { encoding: "utf8" });
    git("checkout", "-q", "-B", "part/t/3");
    const base = git("rev-parse", "HEAD").stdout.trim();
    try {
      writeFileSync(join(own, "notes.md"), "# Notes\n");
      git("add", "notes.md");
      git("commit", "-q", "-m", "docs: notes");
      expect(hook(["--files", "slice", base, "1"], {}, own, own)).toMatchObject({ status: 0, count: 0 });
      const r = hook(["slice", base, "1"], {}, own, own);
      expect(r.status, r.err).toBe(0);
      expect(r.testFile).toBeNull();
      expect(r.ran).toEqual([]);
      // a non-Markdown file among them: the Check file counts again
      writeFileSync(join(own, "notes.mjs"), "export {};\n");
      git("add", "notes.mjs");
      git("commit", "-q", "-m", "feat: notes");
      expect(hook(["--files", "slice", base, "1"], {}, own, own)).toMatchObject({ status: 0, count: 1 });
    } finally {
      // the config's uncommitted stubs stay: only the two commits and their files go
      git("reset", "-q", base);
      for (const f of ["notes.md", "notes.mjs"]) rmSync(join(own, f), { force: true });
    }
  });

  it("runs the Check file for a diff of a prompt's words alone, Markdown that tests read (RISA-2659)", () => {
    const git = (...a) => spawnSync("git", ["-C", own, ...a], { encoding: "utf8" });
    git("checkout", "-q", "-B", "part/t/3");
    const base = git("rev-parse", "HEAD").stdout.trim();
    const file = "loops/prompts/throwaway.md";
    try {
      mkdirSync(dirname(join(own, file)), { recursive: true });
      writeFileSync(join(own, file), "Clean up.\n");
      git("add", file);
      git("commit", "-q", "-m", "feat: a prompt's words");
      expect(hook(["--files", "slice", base, "1"], {}, own, own)).toMatchObject({ status: 0, count: 1 });
      const r = hook(["slice", base, "1"], {}, own, own);
      expect(r.status, r.err).toBe(0);
      expect(r.testFile).toEqual(["loops/a.test.mjs"]);
    } finally {
      git("reset", "-q", base);
      rmSync(join(own, file), { force: true });
    }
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
        "loops/a.test.mjs": "",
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
      [5, "loops/landing/land.sh"],
      [6, "loops/lease.sh"],
    ]) {
      git("checkout", "-q", "-B", `part/t/${n}`, base);
      writeFileSync(join(aff, script), `${readFileSync(join(aff, script), "utf8")}# changed\n`);
      git("commit", "-qam", `slice ${n}`);
    }
    // Slice 7 deletes a script a test names and a module a test imports (RISA-1574).
    git("checkout", "-q", "-B", "part/t/7", base);
    git("rm", "-q", "loops/landing/land.sh", "src/old.mjs");
    git("commit", "-qm", "slice 7");
    mkdirSync(join(aff, "node_modules/.bin"), { recursive: true });
    writeFileSync(join(aff, "node_modules/.bin/vitest"), STUB);
    chmodSync(join(aff, "node_modules/.bin/vitest"), 0o755);
  });
  const on = (branch, args, extra = {}) => {
    git("checkout", "-q", branch);
    return hook(args, extra, aff, aff);
  };

  it("runs static, then affectedTests with exactly the changed files, not the hook, then only the changed test files of the tooling projects, never the whole suite", () => {
    const r = on("part/t/4", ["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toBeNull();
    expect(words(r.out, "static")).toEqual([["ran"]]);
    expect(r.affected).toEqual(["src/x.mjs", "src/y.test.mjs"]);
    expect(r.ran).toEqual([`${TOOLS} --passWithNoTests src/y.test.mjs`]);
    expect(r.times).toEqual([
      expect.stringMatching(/^\d+ static$/),
      expect.stringMatching(/^\d+ unit$/),
      expect.stringMatching(/^\d+ tooling$/),
    ]);
  });

  it("runs no test with no changed file", () => {
    git("checkout", "-q", "part/t/4");
    const head = git("rev-parse", "HEAD").stdout.trim();
    const r = on("part/t/4", ["slice", head, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toBeNull();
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
    expect(r.affected).toEqual(["loops/landing/land.sh", "loops/land.test.mjs"]);
    expect(r.ran).toEqual([`${TOOLS} --passWithNoTests loops/land.test.mjs`]);
  });

  it("keeps a deleted script and module: their naming and importing tests run, not the deleted files (RISA-1574)", () => {
    const r = on("part/t/7", ["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toEqual(["loops/land.test.mjs", "src/old.test.mjs"]);
    expect(r.ran).toEqual([`${TOOLS} --passWithNoTests loops/land.test.mjs src/old.test.mjs`]);
  });

  it("runs the whole tooling tests for a changed script no test names", () => {
    const r = on("part/t/6", ["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toEqual(["loops/lease.sh"]);
    expect(r.ran).toEqual([TOOLS]);
  });

  it("--steps prints static,unit for it", () => {
    expect(on("part/t/4", ["--steps", "slice", base, "0"]).steps).toEqual(["static", "unit"]);
    expect(on("part/t/4", ["--steps", "quick", base, "0"]).steps).toEqual(["check"]);
  });

  it("--files counts the tests vitest related would reach, or gives no count (RISA-1462)", () => {
    // affectedTests here isn't `vitest related`: no count, but none to count with no change
    expect(on("part/t/4", ["--files", "slice", base, "0"])).toMatchObject({ status: 1, count: null });
    git("checkout", "-q", "part/t/4");
    const head = git("rev-parse", "HEAD").stdout.trim();
    expect(on("part/t/4", ["--files", "slice", head, "0"])).toMatchObject({ status: 0, count: 0 });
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
      ).toMatchObject({ status: 0, count: 2, ran: [] });
      expect(readFileSync(listed, "utf8").trim().split("\n").sort()).toEqual([
        "src/y.test.mjs",
        "src/z.test.mjs",
      ]);
      // Risa's own selection: no word that the hook picks its own (RISA-2799)
      expect(existsSync(`${listed}.hook`)).toBe(false);
      rmSync(listed);
      // and the test naming the changed script, once
      expect(on("part/t/5", ["--files", "slice", base, "0"], list).count).toBe(3);
      // and the Check file
      git("checkout", "-q", "-B", "part/t/3", "part/t/4");
      expect(on("part/t/3", ["--files", "slice", base, "0"], list).count).toBe(3);
    } finally {
      writeFileSync(join(aff, "risa.json"), JSON.stringify(cfg));
    }
  });

  it("runs a Check field's files with the changed files' affected tests, each once (RISA-1404)", () => {
    git("checkout", "-q", "-B", "part/t/3", "part/t/4");
    const r = on("part/t/3", ["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.testFile).toBeNull();
    expect(r.affected).toEqual(["loops/a.test.mjs", "src/x.mjs", "src/y.test.mjs"]);
    expect(r.ran).toEqual([`${TOOLS} --passWithNoTests loops/a.test.mjs src/y.test.mjs`]);
  });

  it("runs a prd branch's quick check on what changed since its last merge, and its full check as the hook (RISA-1577)", () => {
    // topic/t: a merged slice (src/x.mjs, src/y.test.mjs and a deletion), then a fix to one module
    git("checkout", "-q", "-B", "topic/t", base);
    git("merge", "-q", "--no-ff", "-m", "merge part/t/4", "part/t/4");
    writeFileSync(join(aff, "src/old.mjs"), "export const old = 2;\n");
    git("commit", "-qam", "a review fix");
    expect(on("topic/t", ["--steps", "quick", base, "0"]).steps).toEqual(["static", "unit"]);
    const r = on("topic/t", ["quick", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toBeNull();
    expect(r.affected).toEqual(["src/old.mjs"]);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
    expect(r.ran).toEqual([]);
    // no merge since the trunk: the files since BASE
    git("checkout", "-q", "-B", "topic/u", base);
    writeFileSync(join(aff, "src/old.mjs"), "export const old = 3;\n");
    git("commit", "-qam", "a fix");
    expect(on("topic/u", ["quick", base, "0"]).affected).toEqual(["src/old.mjs"]);
    // a full check there runs the hook as now
    expect(on("topic/t", ["--steps", "full", base, "0"]).steps).toEqual(["check"]);
    const full = on("topic/t", ["full", base, "0"]);
    expect(full.status, full.err).toBe(0);
    expect(full.sample?.[0]).toBe("full");
    expect(full.affected).toBeNull();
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
      expect(none).toMatchObject({ status: 1, count: null, ran: [] });
      // and names on stderr the table it couldn't read, never a mute no-count
      expect(named(none.err)).toContain("ci/test-times.json");
      expect(existsSync(`${listed}.hook`)).toBe(true);
      rmSync(`${listed}.hook`);
      // the table's unit tier: its files here, a browser test and a gone file left out
      const unit = ["src/old.test.mjs", "loops/land.test.mjs", "src/old2.test.mjs"];
      const timed = [...unit, "src/w.browser.test.tsx", "src/gone.test.mjs"];
      for (const f of unit) if (!existsSync(join(aff, f))) writeFileSync(join(aff, f), "// a test\n");
      writeFileSync(table, JSON.stringify({ files: Object.fromEntries(timed.map((f) => [f, 5])) }));
      const r = on("part/t/8", ["--files", "slice", base, "0"], { RISA_CHECK_FILES_LIST: listed });
      expect(r).toMatchObject({ status: 0, count: 3, ran: [] });
      expect(readFileSync(listed, "utf8").trim().split("\n").sort()).toEqual([...unit].sort());
      expect(existsSync(`${listed}.hook`)).toBe(true);
      // a quick check on the slice branch counts the same (RISA-3693: it counted every test)
      rmSync(`${listed}.hook`);
      rmSync(listed);
      const quick = on("part/t/8", ["--files", "quick", base, "0"], { RISA_CHECK_FILES_LIST: listed });
      expect(quick).toMatchObject({ status: 0, count: 3, ran: [] });
      expect(readFileSync(listed, "utf8").trim().split("\n").sort()).toEqual([...unit].sort());
      expect(existsSync(`${listed}.hook`)).toBe(true);
      // a prd branch's quick check and a full check: every tracked test, as now
      expect(on("topic/v", ["--files", "quick", base, "0"]).count).toBe(all);
      expect(on("part/t/8", ["--files", "full", base, "0"]).count).toBe(all);
    } finally {
      writeFileSync(join(aff, "risa.json"), JSON.stringify(cfg));
      rmSync(listed, { force: true });
      rmSync(`${listed}.hook`, { force: true });
      rmSync(table, { force: true });
      rmSync(join(aff, "src/old2.test.mjs"), { force: true });
    }
  });

  it("--files adds the tooling projects' files to the unit tier, never every tracked test (RISA-3489)", () => {
    git("checkout", "-q", "-B", "part/t/9", base);
    const before = readFileSync(join(aff, "risa.json"), "utf8");
    const cfg = JSON.parse(before);
    const { affectedTests: _a, ...commands } = cfg.commands;
    writeFileSync(join(aff, "risa.json"), JSON.stringify({ ...cfg, commands }));
    const table = join(aff, "ci/test-times.json");
    try {
      writeFileSync(table, JSON.stringify({ files: { "src/old.test.mjs": 5 } }));
      // a file in both the tier and a tooling project counts once
      const STUB_LIST = "src/old.test.mjs,tools/a.test.mjs,tools/b.test.mjs";
      const listed = join(root, "files-list-9");
      const extra = { STUB_LIST, RISA_CHECK_FILES_LIST: listed };
      const r = on("part/t/9", ["--files", "slice", base, "1"], extra);
      expect(r).toMatchObject({ status: 0, count: 3 });
      expect(readFileSync(listed, "utf8").trim().split("\n").sort()).toEqual(STUB_LIST.split(",").sort());
      rmSync(listed);
      rmSync(`${listed}.hook`);
      // a list Vitest can't give: no count
      expect(on("part/t/9", ["--files", "slice", base, "1"])).toMatchObject({ status: 1, count: null });
    } finally {
      writeFileSync(join(aff, "risa.json"), before);
      rmSync(table, { force: true });
    }
  });

  it("runs the hook as now with affectedTests unset", () => {
    const cfg = JSON.parse(readFileSync(join(aff, "risa.json"), "utf8"));
    const { affectedTests: _a, ...commands } = cfg.commands;
    writeFileSync(join(aff, "risa.json"), JSON.stringify({ ...cfg, commands }));
    try {
      const r = on("part/t/4", ["slice", base, "1"]);
      expect(r.status, r.err).toBe(0);
      expect(r.sample?.[0]).toBe("slice");
      expect(r.affected).toBeNull();
      expect(r.ran).toEqual([TOOLS]);
      expect(on("part/t/4", ["--steps", "slice", base, "0"]).steps).toEqual(["check"]);
    } finally {
      writeFileSync(join(aff, "risa.json"), JSON.stringify(cfg));
    }
  });
});

describe("a slice's Check files and its changed files' affected tests, and its quarantined tests (RISA-1404, RISA-1409, RISA-3054)", () => {
  // A sample repo setting commands.testFile and affectedTests and a quarantine list.
  // The affectedTests stub stands in for vitest related and the quarantine setup: a
  // module's test is its .test.mjs beside it; a test file the list names is skipped
  // unless RISA_QUARANTINE_RUN names it; a test run in $STUB_FAILING fails.
  const PLAN =
    "# T plan\n\n## Slice 7: names another test\n\nStack: no · Reads: a · Tests: unit · Check: src/other.test.mjs\n\n" +
    "## Slice 8: names a quarantined test\n\nStack: no · Reads: a · Tests: unit · Check: src/q.test.mjs\n\n" +
    "**Build (SAM-9):** fix q's flake (SAM-1).\n\n**Acceptance criteria:** SAM-2 is not this slice's.\n\n" +
    "## Slice 9: checks with a quarantined test it doesn't fix\n\nStack: no · Reads: a · Tests: unit · Check: src/q.test.mjs\n\n" +
    "**Build (SAM-9):** change p (SAM-12).\n\n" +
    "## Slice 10: changes a quarantined test file\n\nStack: no · Reads: a · Tests: unit · Check: src/q.test.mjs\n\n" +
    "**Build (SAM-10):** rewrite q's test.\n";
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
      [9, "src/p.mjs"],
      [10, "src/q.test.mjs"],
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
    expect(r.testFile).toBeNull();
    expect(r.tested).toEqual(["src/other.test.mjs", "src/m.test.mjs"]);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
  });

  it("fails the quick check when the changed module's own test fails, though the Check file passes", () => {
    const r = on(7, { STUB_FAILING: "src/m.test.mjs" });
    expect(r.status).toBe(1);
    expect(r.step).toBe("unit");
    expect(r.failed).toEqual(["sh stub-tests.sh"]);
  });

  it("runs a quarantined test the Check field names, and fails on its failure", () => {
    const r = on(8, { STUB_FAILING: "src/q.test.mjs" });
    expect(r.status).toBe(1);
    expect(r.tested).toContain("src/q.test.mjs");
  });

  it("leaves a Check file's quarantined test skipped, with a line, when the slice neither names its id nor changes it", () => {
    const r = on(9, { STUB_FAILING: "src/q.test.mjs" });
    expect(r.status, r.err).toBe(0);
    expect(r.skipped).toContain("src/q.test.mjs");
    expect(r.tested).not.toContain("src/q.test.mjs");
    const told = r.out.split("\n").filter((l) => !/^(ran|skipped|test file):/.test(l));
    expect(told.filter((l) => named(l).includes("src/q.test.mjs") && l.includes("SAM-1"))).toHaveLength(1);
  });

  it("runs a Check file's quarantined test when the slice changes that test file", () => {
    const r = on(10, { STUB_FAILING: "src/q.test.mjs" });
    expect(r.status).toBe(1);
    expect(r.tested).toContain("src/q.test.mjs");
  });

  it("runs a Check file's quarantined test, with a line, when the slice's Build can't be read", () => {
    // The fixture's slice-fields.mjs fails --get build and passes the rest to the real one.
    const real = join(q, "loops/prompts/slice-fields-real.mjs");
    const wrapper = join(q, "loops/prompts/slice-fields.mjs");
    const text = readFileSync(wrapper, "utf8");
    writeFileSync(real, text);
    writeFileSync(
      wrapper,
      [
        'import { spawnSync } from "node:child_process";',
        'export * from "./slice-fields-real.mjs";',
        "const args = process.argv.slice(2);",
        'if (process.argv[1]?.endsWith("/slice-fields.mjs")) {',
        '  if (args.includes("build")) process.exit(1);',
        '  const r = spawnSync(process.execPath, [new URL("./slice-fields-real.mjs", import.meta.url).pathname, ...args], { stdio: "inherit" });',
        "  process.exit(r.status ?? 1);",
        "}",
        "",
      ].join("\n"),
    );
    try {
      const r = on(9, { STUB_FAILING: "src/q.test.mjs" });
      expect(r.status).toBe(1);
      expect(r.tested).toContain("src/q.test.mjs");
      expect(r.out.split("\n").filter((l) => l.includes("--get build"))).toHaveLength(1);
    } finally {
      writeFileSync(wrapper, text);
      rmSync(real);
    }
  });

  it("leaves a quarantined test the Check field doesn't name skipped", () => {
    const r = on(8, { STUB_FAILING: "src/p.test.mjs" });
    expect(r.status, r.err).toBe(0);
    expect(r.skipped).toEqual(["src/p.test.mjs"]);
    expect(r.tested).not.toContain("src/p.test.mjs");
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
      expect(r.tested).toEqual(["src/q.test.mjs"]);
      expect(r.skipped).toEqual([]);
      expect(r.failed).toEqual(["src/q.test.mjs"]);
    } finally {
      writeFileSync(join(q, "risa.json"), JSON.stringify(cfg));
    }
  });
});

describe("a slice check narrows affected tests past the cap (RISA-1464)", () => {
  // A sample repo whose affectedTests stub stands in for `vitest related`: its
  // `list --changed` prints $STUB_LIST, a plain `list` a test of each file it is given
  // (all hold one, RISA-3402), a run echoes the files it is given. The
  // slice changes src/hub.mjs, which two tests import directly and one through
  // src/mid.mjs, and adds a test.
  const PLAN =
    "# T plan\n\n## Slice 3: a Check file\n\nStack: no · Reads: a · Tests: unit · Check: src/c.test.mjs\n\n" +
    "## Slice 4: no field\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 6: the route table\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 7: the route table, a Check file and a new test\n\nStack: no · Reads: a · Tests: unit · Check: src/c.test.mjs\n\n" +
    "## Slice 8: two modules\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 9: a module two others pass on\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 10: a widely imported module\n\nStack: no · Reads: a · Tests: unit\n";
  const STUB_RELATED = [
    "#!/bin/sh",
    'if [ "$2" = list ] && [ "$4" != --changed ]; then shift 2; for f; do echo "[tools:unit] $f > a test"; done; exit 0; fi',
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
        "loops/sample-run.test.mjs":
          'spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), "sample"]);\n',
        "loops/stack-run.test.mjs":
          'spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), "stack", "up"]);\n',
        "loops/commands/routes.ts": "export const ROUTES = [];\n",
        // RISA-3746: able and cheap reach core.mjs through one module, deep through two.
        "src/core.mjs": "export const core = 1;\n",
        "src/one.mjs": 'export { core } from "./core.mjs";\n',
        "src/two.mjs": 'export { core } from "./one.mjs";\n',
        "src/direct.test.mjs": 'import { core } from "./core.mjs";\n',
        "src/cheap.test.mjs": 'import { core } from "./one.mjs";\n',
        "src/able.test.mjs": 'import { core } from "./one.mjs";\n',
        "src/deep.test.mjs": 'import { core } from "./two.mjs";\n',
        "ci/test-times.json": JSON.stringify({
          files: { "src/able.test.mjs": 9, "src/cheap.test.mjs": 5, "src/deep.test.mjs": 1 },
        }),
      },
    });
    const cfg = JSON.parse(readFileSync(join(cap, "risa.json"), "utf8"));
    Object.assign(cfg.commands, {
      staticCheck: "true",
      testFile: "echo test file:",
      affectedTests: "sh related.sh vitest related --run",
    });
    writeFileSync(join(cap, "risa.json"), JSON.stringify(cfg));
    git("add", "-A");
    git("commit", "-qm", "config");
    base = git("rev-parse", "HEAD").stdout.trim();
    git("checkout", "-q", "-B", "part/t/4");
    writeFileSync(join(cap, "src/hub.mjs"), "export const hub = 2;\n");
    writeFileSync(join(cap, "src/new.test.mjs"), "// a new test\n");
    git("add", "-A");
    git("commit", "-qm", "the slice");
    git("checkout", "-q", "-B", "part/t/3", "part/t/4");
    // RISA-1940: slice 6 changes the route table, which every test starting a command follows.
    git("checkout", "-q", "-B", "part/t/6", base);
    writeFileSync(join(cap, "loops/commands/routes.ts"), "export const ROUTES = [1];\n");
    git("commit", "-qam", "part/t/6");
    // RISA-1689: slice 7 is slice 6 with a Check file and a new test.
    git("checkout", "-q", "-B", "part/t/7", "part/t/6");
    writeFileSync(join(cap, "src/new.test.mjs"), "// a new test\n");
    git("add", "-A");
    git("commit", "-qm", "part/t/7");
    // RISA-2433: slice 8 is slice 4 with a second module, imported by fewer tests.
    git("checkout", "-q", "-B", "part/t/8", "part/t/4");
    writeFileSync(join(cap, "src/mid.mjs"), 'export { hub as mid } from "./hub.mjs";\n');
    git("commit", "-qam", "part/t/8");
    // RISA-3746: slice 9 changes core.mjs alone, slice 10 hub.mjs alone.
    for (const [n, name] of [
      [9, "core"],
      [10, "hub"],
    ]) {
      git("checkout", "-q", "-B", `part/t/${n}`, base);
      writeFileSync(join(cap, `src/${name}.mjs`), `export const ${name} = 2;\n`);
      git("commit", "-qam", `part/t/${n}`);
    }
  });
  const on = (branch, args, extra = {}) => {
    git("checkout", "-q", branch);
    return hook(args, { STUB_LIST: LIST, ...extra }, cap, cap);
  };
  // A run over the cap: the files it gives the affected tests and the capped mark
  // `check` records as `--capped`, which land won't read (RISA-2174); with `count`,
  // its --files count too.
  const capped = (branch, cap, count = false) => {
    const mark = join(root, "capped");
    rmSync(mark, { force: true });
    const r = on(branch, ["slice", base, "0"], { RISA_AFFECTED_CAP: cap, RISA_CHECK_CAPPED: mark });
    expect(r.status, r.err).toBe(0);
    const run = { affected: r.affected, capped: existsSync(mark) };
    if (!count) return run;
    return { ...run, count: on(branch, ["--files", "slice", base, "0"], { RISA_AFFECTED_CAP: cap }).count };
  };

  it("runs only the changed tests and the direct importers' tests over the cap, and marks the run capped", () => {
    const files = ["src/new.test.mjs", "src/hub.test.mjs", "src/user.test.mjs"];
    expect(capped("part/t/4", "3", true)).toEqual({ affected: files, count: 3, capped: true });
    // A run at the cap runs the full list, and leaves no mark.
    expect(capped("part/t/4", "5", true)).toEqual({
      affected: ["src/hub.mjs", "src/new.test.mjs"],
      count: 5,
      capped: false,
    });
  });

  it("drops the direct importers' tests when they alone pass the cap (RISA-1576)", () => {
    expect(capped("part/t/4", "1", true)).toEqual({ affected: ["src/new.test.mjs"], count: 1, capped: true });
    expect(capped("part/t/3", "1").affected).toEqual(["src/c.test.mjs", "src/new.test.mjs"]);
    expect(capped("part/t/4", "2").affected).toEqual([
      "src/new.test.mjs",
      "src/hub.test.mjs",
      "src/user.test.mjs",
    ]);
  });

  it("keeps the importers of a less imported module, dropping a widely imported one's (RISA-2433)", () => {
    expect(capped("part/t/8", "1").affected).toEqual(["src/new.test.mjs", "src/far.test.mjs"]);
  });

  // The affected tests a run names as left to CI: those of `list` its own lines hold.
  const leaves = (/** @type {string} */ out, /** @type {string} */ list) => {
    const lines = out.split("\n").filter((l) => !l.startsWith("affected:"));
    const told = named(lines.join("\n"));
    return list.split(",").filter((f) => told.includes(f));
  };

  it("fills the places left under the cap with the nearest, then cheapest, and names every test left out (RISA-3746)", () => {
    const [able, cheap, deep, direct, z] = ["able", "cheap", "deep", "direct", "z"].map(
      (n) => `src/${n}.test.mjs`,
    );
    const STUB_LIST = [able, cheap, deep, direct, z].join(",");
    const run = (/** @type {string} */ max, /** @type {string} */ bound) => {
      const extra = { STUB_LIST, RISA_AFFECTED_CAP: max, RISA_IMPORTER_BOUND: bound };
      const r = on("part/t/9", ["slice", base, "0"], extra);
      expect(r.status, r.err).toBe(0);
      const { count } = on("part/t/9", ["--files", "slice", base, "0"], extra);
      return { affected: r.affected, left: leaves(r.out, STUB_LIST), count };
    };
    expect(run("2", "12")).toEqual({ affected: [direct, cheap], left: [able, deep, z], count: 2 });
    expect(run("3", "12")).toEqual({ affected: [direct, able, cheap], left: [deep, z], count: 3 });
    // The bound holds: core.mjs's importer and one more, though a place is left.
    expect(run("3", "2")).toEqual({ affected: [direct, cheap], left: [able, deep, z], count: 2 });
  });

  it("fills no place from a widely imported module's other tests, naming them (RISA-3746, RISA-1576)", () => {
    const r = on("part/t/10", ["slice", base, "0"], { RISA_AFFECTED_CAP: "1" });
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toBeNull();
    expect(leaves(r.out, LIST)).toEqual(LIST.split(","));
  });

  it("names 20 of a long list of tests left out, the whole list in a file under .loops/ (RISA-3746)", () => {
    const many = Array.from({ length: 30 }, (_, i) => `src/far${i}.test.mjs`).join(",");
    const list = join(cap, ".loops/.check-left-out.txt");
    const run = (/** @type {string} */ STUB_LIST) => {
      const r = on("part/t/10", ["slice", base, "0"], { STUB_LIST, RISA_AFFECTED_CAP: "1" });
      expect(r.status, r.err).toBe(0);
      // What a passing slice check shows of the hook's output (check-run.sh).
      return leaves(readFileSync(join(state, "notes"), "utf8"), STUB_LIST).length;
    };
    // No folder can be made at .loops: the check still passes.
    rmSync(join(cap, ".loops"), { recursive: true, force: true });
    writeFileSync(join(cap, ".loops"), "");
    expect(run(many)).toBe(20);
    rmSync(join(cap, ".loops"));
    expect(run(many)).toBe(20);
    expect(readFileSync(list, "utf8").trim().split("\n").sort()).toEqual(many.split(",").sort());
    // A short list prints whole, and an earlier run's file goes.
    expect(run(LIST)).toBe(5);
    expect(existsSync(list)).toBe(false);
  });

  it("adds the Check files over the cap", () => {
    const files = ["src/c.test.mjs", "src/new.test.mjs", "src/hub.test.mjs", "src/user.test.mjs"];
    expect(capped("part/t/3", "3", true)).toEqual({ affected: files, count: 4, capped: true });
  });

  it("names every test starting a command by the front door for a change to the route table (RISA-1940)", () => {
    expect(capped("part/t/6", "2").affected).toEqual([
      "loops/sample-run.test.mjs",
      "loops/stack-run.test.mjs",
    ]);
  });

  it("drops the tests naming a changed script when they alone pass the cap (RISA-1689)", () => {
    expect(capped("part/t/7", "1", true)).toEqual({
      affected: ["src/c.test.mjs", "src/new.test.mjs"],
      count: 2,
      capped: true,
    });
    // Fewer than the cap: they run, as before.
    expect(capped("part/t/7", "2").affected).toEqual([
      "src/c.test.mjs",
      "loops/sample-run.test.mjs",
      "loops/stack-run.test.mjs",
      "src/new.test.mjs",
    ]);
    // No Check field: only the changed tests, none here, so no test runs.
    expect(capped("part/t/6", "1").affected).toBeNull();
  });

  it("runs the full list as now under the cap, the default 40 or a higher RISA_AFFECTED_CAP", () => {
    // RISA_AFFECTED_CAP at the list's size: the case above
    const r = on("part/t/4", ["slice", base, "0"]);
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toEqual(["src/hub.mjs", "src/new.test.mjs"]);
    expect(on("part/t/4", ["--files", "slice", base, "0"]).count).toBe(5);
    expect(on("part/t/3", ["slice", base, "0"]).affected).toEqual([
      "src/c.test.mjs",
      "src/hub.mjs",
      "src/new.test.mjs",
    ]);
  });

  it("runs an affectedTests that isn't vitest related as now, whatever the cap", () => {
    const cfg = JSON.parse(readFileSync(join(cap, "risa.json"), "utf8"));
    const other = { ...cfg, commands: { ...cfg.commands, affectedTests: "echo affected:" } };
    writeFileSync(join(cap, "risa.json"), JSON.stringify(other));
    try {
      const r = on("part/t/4", ["slice", base, "0"], { RISA_AFFECTED_CAP: "0" });
      expect(r.status, r.err).toBe(0);
      expect(r.affected).toEqual(["src/hub.mjs", "src/new.test.mjs"]);
    } finally {
      writeFileSync(join(cap, "risa.json"), JSON.stringify(cfg));
    }
  });
});

describe("a slice check's importer bound, per file, through the hook (RISA-2640)", () => {
  // The slice changes src/wide.mjs, whose own test and four others reach it (w4 through
  // src/wmid.mjs), past a bound of 2, and src/narrow.mjs, which n1 imports and n2 reaches
  // through src/nmid.mjs, within it; slice 2 also moves src/solo.mjs, slice 3 src/mod.mjs,
  // which its own test and 20 others import. The repo's loops/importer-tests.mjs runs the
  // real module, made to fail on $STUB_FAIL's read: `moves` hands it a ref git can't read,
  // `bound` a cap it refuses.
  const MOVED = Array.from({ length: 20 }, (_, i) => `src/m${String(i).padStart(2, "0")}.test.mjs`);
  const MOD_TESTS = ["src/mod.test.mjs", ...MOVED];
  const PLAN =
    "# T plan\n\n## Slice 1: two modules\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 2: two modules and a move\n\nStack: no · Reads: a · Tests: unit\n";
  const WRAPPER = [
    'export * from "./importer-tests.real.mjs";',
    'import { spawnSync } from "node:child_process";',
    'import { readFileSync } from "node:fs";',
    'import { isMain } from "./shared/is-main.mjs";',
    "if (isMain(import.meta.url)) {",
    "  const args = process.argv.slice(2);",
    "  const fail = process.env.STUB_FAIL;",
    '  const mode = args.includes("--moves") ? "moves" : args.includes("--bound") ? "bound" : "";',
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
  // Guard tests (check-plan.mjs GUARD_TESTS) that slice 4's prompt words select by their
  // reads: three of them, past the bound of 2 (RISA-2131).
  const GUARDS = [
    "loops/prompt.test.mjs",
    "loops/prompts/duplicate-rules.test.mjs",
    "loops/prompts/prompt-text.test.mjs",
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
        "src/mod.mjs": "export const mod = 1;\n",
        ...Object.fromEntries(MOD_TESTS.map((t) => [t, 'import { mod } from "./mod.mjs";\n'])),
        ...Object.fromEntries(GUARDS.map((g) => [g, "// a guard\n"])),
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
    git("checkout", "-q", "-B", "part/t/3", base);
    mkdirSync(join(dir, "src/lib"));
    git("mv", "src/mod.mjs", "src/lib/mod.mjs");
    for (const t of MOD_TESTS) writeFileSync(join(dir, t), 'import { mod } from "./lib/mod.mjs";\n');
    git("commit", "-qam", "a widely imported move");
    git("checkout", "-q", "-B", "part/t/4", "part/t/1");
    writeFileSync(join(dir, "loops/prompts/fixture-guarded.md"), "A prompt's words.\n");
    git("add", "-A");
    git("commit", "-qm", "prompt words the guards read");
  });
  const on = (branch, args, extra = {}) => {
    git("checkout", "-q", branch);
    return hook(args, { STUB_LIST: LIST.join(","), RISA_IMPORTER_BOUND: "2", ...extra }, dir, dir);
  };
  const PAST = ["src/w2.test.mjs", "src/w3.test.mjs", "src/w4.test.mjs"];
  // narrow's transitive n2 stays; wide keeps its own test and the first of the rest.
  const NARROWED = ["src/n1.test.mjs", "src/n2.test.mjs", "src/w1.test.mjs", "src/wide.test.mjs"];
  const FULL = ["src/lib/solo.mjs", "src/narrow.mjs", "src/wide.mjs"];
  // The tests the hook's own lines name (the stub's affected line left out): those it
  // leaves to CI.
  const left = (/** @type {string} */ out) =>
    named(
      out
        .split("\n")
        .filter((l) => !l.startsWith("affected:"))
        .join("\n"),
    )
      .filter((f) => f.includes(".test."))
      .sort();
  // The hook's stderr lines naming importer-tests.mjs: its word on a failed read.
  const why = (/** @type {string} */ err) =>
    err.split("\n").filter((l) => named(l).includes("importer-tests.mjs"));

  it("within the cap, keeps the file under the bound whole and names every test it drops", () => {
    for (const branch of ["part/t/1", "part/t/2"]) {
      const r = on(branch, ["slice", base, "0"]);
      expect(r.status, r.err).toBe(0);
      expect(r.affected).toEqual(NARROWED);
      expect(left(r.out)).toEqual(PAST);
      expect(on(branch, ["--files", "slice", base, "0"]).count).toBe(4);
    }
  });

  it("keeps the guard tests a change selects though `named` passes the bound (RISA-2131)", () => {
    const r = on("part/t/4", ["slice", base, "0"]);
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toEqual(expect.arrayContaining(GUARDS));
  });

  it("runs a widely imported move's own test and at most the bound of its 20 test followers, naming the rest (RISA-3535)", () => {
    const extra = { STUB_LIST: MOD_TESTS.join(",") };
    const r = on("part/t/3", ["slice", base, "0"], extra);
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toContain("src/mod.test.mjs");
    expect(r.affected).toHaveLength(3);
    expect([...(r.affected ?? []), ...left(r.out)].sort()).toEqual([...MOD_TESTS].sort());
    expect(on("part/t/3", ["--files", "slice", base, "0"], extra).count).toBe(3);
  });

  it("falls back to the full list when the moves read or the bound fails, saying why (the moves once)", () => {
    const moves = on("part/t/2", ["slice", base, "0"], { STUB_FAIL: "moves", RISA_IMPORTER_BOUND: "40" });
    expect(moves.status, moves.err).toBe(0);
    expect(why(moves.err)).toHaveLength(1);
    expect(moves.affected).toEqual(FULL);
    const bound = on("part/t/1", ["slice", base, "0"], { STUB_FAIL: "bound" });
    expect(bound.status, bound.err).toBe(0);
    expect(why(bound.err)).not.toEqual([]);
    expect(left(bound.out)).toEqual([]);
    expect(bound.affected).toEqual(["src/narrow.mjs", "src/wide.mjs"]);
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
    // a non-Markdown file too: a docs-only slice runs no check hook (RISA-3670)
    writeFileSync(join(dir, "code.txt"), "1\n");
    git("add", "-A");
    git("commit", "-qm", "slice 1");
    git("checkout", "-q", "-B", "part/t/2", base);
    writeFileSync(join(dir, "docs/x.md"), "# X, a\n");
    // a non-Markdown file too: a docs-only slice runs no check hook (RISA-3670)
    writeFileSync(join(dir, "code.txt"), "2\n");
    git("add", "-A");
    git("commit", "-qm", "slice 2");
  });
  const on = (n, mode = "slice", extra = {}, ref = `part/t/${n}`) => {
    git("checkout", "-q", ref);
    rmSync(join(dir, "budget-calls"), { force: true });
    return hook([mode, base, "0"], extra, dir, dir);
  };
  const calls = () =>
    existsSync(join(dir, "budget-calls")) ? readFileSync(join(dir, "budget-calls"), "utf8").trim() : "";

  it("fails a slice that grows a doc past its budget, naming the doc, as its first step", () => {
    const r = on(1);
    expect(r.status).toBe(1);
    expect(r.step).toBe("budget");
    expect(named(r.err)).toContain("docs/x.md");
    expect(r.sample).toBeNull();
    expect(r.times).toEqual([]);
    expect(calls()).toBe(`land ${base} --head ${git("rev-parse", "part/t/1").stdout.trim()} --repo ${dir}`);
  });

  // RISA-2657: the wave's merged slices can grow a doc past it that no slice did alone.
  it("fails a quick check on a prd branch that grows a doc past its budget, measured from the check's base", () => {
    git("branch", "-f", "topic/t", "part/t/1");
    const r = on(1, "quick", {}, "topic/t");
    expect(r.status).toBe(1);
    expect(r.step).toBe("budget");
    expect(named(r.err)).toContain("docs/x.md");
    expect(r.sample).toBeNull();
    git("checkout", "-q", "part/t/2");
    git("branch", "-f", "topic/t", "part/t/2");
    const ok = on(2, "quick", {}, "topic/t");
    expect(ok.status, ok.err).toBe(0);
    expect(ok.sample?.[0]).toBe("quick");
  });

  // RISA-3445: `risa check` runs --budget before the lease, and the check inside it skips the step.
  it("--budget runs the budget step alone, and a check after its pass runs none", () => {
    git("checkout", "-q", "part/t/1");
    expect(hook(["--budget", "slice", base, "0"], {}, dir, dir)).toMatchObject({ status: 1, sample: null });
    const pass = on(2, "slice", { RISA_CHECK_BUDGET_DONE: "1" });
    expect(pass.sample?.[0]).toBe("slice");
    expect(calls()).toBe("");
    git("checkout", "-q", "part/t/2");
    expect(hook(["--budget", "slice", base, "0"], {}, dir, dir)).toMatchObject({ status: 0, sample: null });
  });

  it("only warns for a doc already over that the slice didn't grow, and runs the check", () => {
    const r = on(2);
    expect(r.status, r.err).toBe(0);
    expect(r.sample?.[0]).toBe("slice");
  });

  // A breach exits 1; a hook that didn't run exits with its own code, never 1.
  it("fails on a hook that didn't run with its code, telling it from a breach", () => {
    const r = on(2, "slice", { STUB_BUDGET_EXIT: "3" });
    expect(r.status).toBe(3);
    expect(r.step).toBe("budget");
    expect(r.sample).toBeNull();
  });

  it("fails on a hook killed by a signal as a failed run, not a breach (RISA-2683)", () => {
    setHook("kill -TERM $$;:");
    try {
      const r = on(1);
      expect(r.step).toBe("budget");
      expect(r.status).toBe(143);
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
      expect(r.sample?.[0]).toBe("slice");
      expect(calls()).toBe("");
    } finally {
      setHook("sh budget.sh");
    }
  });
});

// RISA-3445: `risa check` runs the doc budget before it takes the check lease, so a
// breach fails at once with every check slot held, never after a queue, and still logs
// its line. A sample repo with the docBudget stub above (20 B), a prd worktree's slice
// worktree (.loops/x-1, part/x/1) growing docs/x.md past it; its one check slot held
// by a lease.sh hold, a watcher writing down any waiter queued for it meanwhile.
describe("the doc budget before the check lease (RISA-3445)", () => {
  const BUDGET = [
    "#!/bin/sh",
    "base=$2 head=$4 code=0",
    'for f in $(git ls-tree -r --name-only "$head" docs); do',
    '  size=$(git cat-file -s "$head:$f"); was=$(git cat-file -s "$base:$f" 2>/dev/null || echo 0)',
    '  if [ "$size" -gt 20 ] && [ "$size" -gt "$was" ]; then echo "$f: $size B, over its 20 B" >&2; code=1',
    '  elif [ "$size" -gt 20 ]; then echo "$f: $size B, over its 20 B (a warning)"; fi',
    "done",
    "exit $code",
    "",
  ].join("\n");
  let main, slice, at;
  const g = (cwd, ...a) => {
    const r = runGroup("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], {
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  beforeAll(() => {
    at = join(root, "budget-lease");
    main = join(at, "main");
    makeRepo(main, { files: { ...sampleData(), "budget.sh": BUDGET, "docs/x.md": "# X\n" } });
    const cfg = JSON.parse(readFileSync(join(main, "risa.json"), "utf8"));
    cfg.hooks.docBudget = "sh budget.sh";
    writeFileSync(join(main, "risa.json"), `${JSON.stringify(cfg, null, 2)}\n`);
    g(main, "commit", "-qam", "the doc budget");
    slice = join(main, ".loops/x-1");
    g(main, "branch", "topic/x");
    g(main, "worktree", "add", "-q", "-b", "part/x/1", slice, "topic/x");
    writeFileSync(join(slice, "docs/x.md"), "# X\n\nGrown past its budget here.\n");
    g(slice, "commit", "-qam", "slice 1");
  });
  const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, RISA_MAIN: _m, ...base } = process.env;

  it("fails a slice growing a doc past its budget with the lease held by another process and nothing queued", () => {
    const leases = join(at, "leases");
    const seen = join(at, "queued");
    const script = [
      `(sleep 60 | bash "${join(main, "loops/lease.sh")}" hold check --label holder > "${at}/held") > /dev/null 2>&1 &`,
      `until grep -q '^lease ' "${at}/held" 2>/dev/null; do sleep 0.05; done`,
      `(while :; do ls -A "${leases}/check/.waiting" 2>/dev/null >> "${seen}"; sleep 0.02; done) > /dev/null 2>&1 &`,
      `node "${join(main, "loops/commands/cli.ts")}" check --quick "budget"`,
    ].join("\n");
    const r = runGroup("bash", ["-c", script], {
      cwd: slice,
      encoding: "utf8",
      limit: 15,
      env: {
        ...base,
        RISA_MACHINE_CONFIG: "",
        RISA_CHECK_LOG: join(at, "log"),
        RISA_LEASE_ROOT: leases,
        RISA_CHECK_SLOTS: "1",
        RISA_CHECK_SHORT_SLOTS: "0",
        RISA_CHECK_WAIT: "5",
        RISA_LOAD_GATE: "off",
        RISA_CHECK_POLL: "0.02",
        RISA_CHECK_LIMIT: "",
        RISA_CHECK_SILENCE: "",
        RISA_CHECK_BUDGET_LOAD: "1",
        RISA_CLOCK_FILE: "",
      },
    });
    expect(r.status, r.stderr).toBe(1);
    expect(named(r.stdout + r.stderr)).toContain("docs/x.md");
    expect(existsSync(seen) ? readFileSync(seen, "utf8").trim() : "").toBe("");
    // Its line in the check log: exit 1, failed at the budget step.
    const line = readFileSync(join(at, "log"), "utf8").trimEnd().split("\n").at(-1).split("\t");
    expect([line[8], line[12]]).toEqual(["1", "budget"]);
  });

  // RISA-3690: the check skips the budget step after its pass, so it prints the pass's lines.
  it("shows a passing budget's warning lines in the check's output", () => {
    const warn = join(main, ".loops/x-2");
    writeFileSync(join(main, "docs/big.md"), "# Big\n\nAlready over its budget.\n");
    g(main, "add", "docs/big.md");
    g(main, "commit", "-qm", "a doc already over");
    g(main, "branch", "topic/y");
    g(main, "worktree", "add", "-q", "-b", "part/y/2", warn, "topic/y");
    writeFileSync(join(warn, "code.txt"), "1\n");
    g(warn, "add", "code.txt");
    g(warn, "commit", "-qm", "slice 2");
    const r = runGroup("node", [join(main, "loops/commands/cli.ts"), "check", "--quick", "warns"], {
      cwd: warn,
      encoding: "utf8",
      limit: 60,
      env: {
        ...base,
        RISA_MACHINE_CONFIG: "",
        RISA_CHECK_LOG: join(at, "log-warn"),
        RISA_LEASE_ROOT: join(at, "leases-warn"),
        RISA_LOAD_GATE: "off",
        RISA_CHECK_LIMIT: "",
        RISA_CHECK_SILENCE: "",
        RISA_CLOCK_FILE: "",
      },
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(named(r.stdout)).toContain("docs/big.md");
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
    // timed too, its rerun included
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/), expect.stringMatching(/^\d+ tooling$/)]);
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
  // runs the static step (no staticCheck: the typecheck). Without affectedTests the
  // hook runs it: check-run.test.mjs's RISA-1601 cases, through the front door.
  let tc, base;
  const git = (...a) => runGroup("git", ["-C", tc, ...a], { encoding: "utf8" });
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
    const cfg = JSON.parse(readFileSync(join(tc, "risa.json"), "utf8"));
    const { staticCheck: _s, ...commands } = cfg.commands;
    cfg.commands = { ...commands, typecheck: "sh tools/typecheck.sh", affectedTests: "echo affected:" };
    cfg.hooks.check = "sh tools/tc-hook.sh";
    writeFileSync(join(tc, "risa.json"), JSON.stringify(cfg));
  });

  it("exits with the typecheck's code in the static step, with affectedTests set, and runs no test", () => {
    const r = hook(["quick", base, "1"], {}, tc, tc);
    expect(r.status).toBe(3);
    expect(r.affected).toBeNull();
    expect(r.step).toBe("static");
    expect(r.ran).toEqual([]);
    expect(hook(["quick", base, "1"], { TC_EXIT: "0" }, tc, tc).affected).toEqual(["src/x.mjs"]);
  });
});

describe("a Check file that runs no test (RISA-3402, RISA-3471)", () => {
  // A sample repo running the real Vitest, whose one project takes loops/*.test.mjs and
  // passes with no tests, as `vitest related` does by itself. It stands outside any
  // node_modules, so it borrows this checkout's. Its running test logs to the calls file.
  const bin = join(import.meta.dirname, "..", "node_modules/.bin");
  const slice = (/** @type {number} */ n, /** @type {string} */ files) =>
    `## Slice ${n}: s${n}\n\nStack: no · Reads: a · Tests: unit · Check: ${files}\n\n`;
  const PLAN =
    "# T plan\n\n" +
    slice(3, "loops/runs.test.mjs, loops/skips.test.mjs") +
    slice(4, "loops/runs.test.mjs, loops/skips.test.mjs, loops/dump.test.mjs, other/stray.test.mjs") +
    slice(5, "loops/broken.test.mjs") +
    slice(6, "loops/loose.test.mjs, build/gen.test.mjs, loops/never.test.mjs") +
    slice(7, "loops/runs.test.mjs, loops/gone.test.mjs");
  const IT = 'import { it } from "vitest";\n';
  const testFile = "vitest run --project unit";
  let dir;
  beforeAll(() => {
    dir = join(root, "testless");
    makeRepo(dir, {
      files: {
        ...sampleData(),
        "work/plans/t-plan.md": PLAN,
        "vitest.config.mjs":
          'export default { test: { passWithNoTests: true, projects: [{ test: { name: "unit", include: ["loops/*.test.mjs"] } }] } };\n',
        "loops/runs.test.mjs": `${IT}import { appendFileSync } from "node:fs";\nit("runs", () => appendFileSync(process.env.STUB_CALLS, "runs\\n"));\n`,
        "loops/skips.test.mjs": `${IT}it.skip("skipped", () => {});\n`,
        "loops/dump.test.mjs": '[{ name: "a > b", file: "loops/runs.test.mjs" }];\n',
        "other/stray.test.mjs": `${IT}it("strays", () => {});\n`,
      },
    });
    rmSync(join(dir, "node_modules"), { recursive: true, force: true });
    symlinkSync(join(import.meta.dirname, "..", "node_modules"), join(dir, "node_modules"));
  });
  const git = (/** @type {string[]} */ ...args) =>
    spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  const onSlice = (
    /** @type {number} */ n,
    /** @type {Record<string, string>} */ commands,
    /** @type {() => void} */ change = () => {},
  ) => {
    const cfg = JSON.parse(readFileSync(join(dir, "risa.json"), "utf8"));
    cfg.commands = { ...cfg.commands, staticCheck: "true", testFile, affectedTests: undefined, ...commands };
    writeFileSync(join(dir, "risa.json"), JSON.stringify(cfg));
    git("checkout", "-q", "-B", `part/t/${n}`);
    const base = git("rev-parse", "HEAD").stdout.trim();
    change();
    return hook(["slice", base, "0"], { PATH: `${bin}:${process.env.PATH}` }, dir, dir);
  };
  const PATHS = [
    ["testFile", {}],
    ["affectedTests", { affectedTests: "vitest related --run" }],
  ];

  it.each(PATHS)(
    "through %s, fails naming the empty and the unincluded file, and runs none",
    (_, commands) => {
      const r = onSlice(4, commands);
      expect(r.status).toBe(1);
      expect(named(r.err)).toEqual(["loops/dump.test.mjs", "other/stray.test.mjs"]);
      expect(r.failed).toEqual(["loops/dump.test.mjs", "other/stray.test.mjs"]);
      expect(r.ran).toEqual([]);
    },
  );

  it.each(PATHS)("through %s, passes a running test beside a file of skipped tests", (_, commands) => {
    const r = onSlice(3, commands);
    expect(r.status, r.err).toBe(0);
    expect(r.ran).toEqual(["runs"]);
  });

  it("leaves a file that fails to load to the run", () => {
    writeFileSync(join(dir, "loops/broken.test.mjs"), 'import "./nowhere.mjs";\n');
    git("add", "loops/broken.test.mjs");
    git("commit", "-qm", "broken");
    const r = onSlice(5, {});
    expect(r.status).toBe(1);
    expect(r.step).toBe("unit");
  });

  it("fails naming each Check file the commit doesn't hold, and runs none (RISA-3170, RISA-3582)", () => {
    writeFileSync(join(dir, "loops/loose.test.mjs"), `${IT}it("loose", () => {});\n`);
    mkdirSync(join(dir, "build"), { recursive: true });
    writeFileSync(join(dir, "build/gen.test.mjs"), `${IT}it("gen", () => {});\n`);
    writeFileSync(join(dir, ".gitignore"), "build/\n");
    try {
      const r = onSlice(6, {});
      expect(r.status).toBe(1);
      const want = ["loops/loose.test.mjs", "build/gen.test.mjs", "loops/never.test.mjs"];
      expect(named(r.err)).toEqual(want);
      expect(r.failed).toEqual(want);
      expect(r.ran).toEqual([]);
    } finally {
      for (const f of ["loops/loose.test.mjs", "build", ".gitignore"])
        rmSync(join(dir, f), { recursive: true, force: true });
    }
  });

  // A runner of its own (not Vitest, which no_test_run asks about the deleted file too).
  it("passes a Check file the slice deletes beside a committed one", () => {
    writeFileSync(join(dir, "loops/gone.test.mjs"), `${IT}it("gone", () => {});\n`);
    git("add", "loops/gone.test.mjs");
    git("commit", "-qm", "gone");
    const r = onSlice(7, { testFile: "true" }, () => {
      git("rm", "-q", "loops/gone.test.mjs");
      git("commit", "-qm", "drop gone");
    });
    expect(r.status, r.err).toBe(0);
    expect(r.failed).toEqual([]);
  });
});

// RISA-3661: a fix that `git mv`s the Check test left the plan naming the old path, and
// the check ran a file that was gone. An absent entry the slice's diff renames is followed.
describe("a Check test the slice moved (RISA-3661)", () => {
  const PLAN =
    "# T plan\n\n## Slice 11: moves its test\n\nStack: no · Reads: a · Tests: unit · Check: old/a.test.mjs\n\n" +
    "## Slice 12: a test not yet written\n\nStack: no · Reads: a · Tests: unit · Check: old/never.test.mjs\n";
  let dir, base;
  const git = (/** @type {string[]} */ ...a) => spawnSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  beforeAll(() => {
    dir = join(root, "moved");
    makeRepo(dir, {
      files: {
        ...sampleData(),
        "work/plans/t-plan.md": PLAN,
        "old/a.test.mjs": "// a's test\n// its cases\n",
        "src/m.mjs": "export const m = 1;\n",
      },
    });
    const cfg = JSON.parse(readFileSync(join(dir, "risa.json"), "utf8"));
    const { affectedTests: _a, ...commands } = cfg.commands;
    writeFileSync(
      join(dir, "risa.json"),
      JSON.stringify({ ...cfg, commands: { ...commands, staticCheck: "true", testFile: "echo test file:" } }),
    );
    git("add", "-A");
    git("commit", "-qm", "config");
    base = git("rev-parse", "HEAD").stdout.trim();
    git("checkout", "-q", "-B", "part/t/11", base);
    mkdirSync(join(dir, "new"));
    git("mv", "old/a.test.mjs", "new/a.test.mjs");
    git("commit", "-qm", "slice 11");
    git("checkout", "-q", "-B", "part/t/12", base);
    writeFileSync(join(dir, "src/m.mjs"), "export const m = 2;\n");
    git("commit", "-qam", "slice 12");
  });
  const on = (/** @type {number} */ n, /** @type {string[]} */ args, extra = {}) => {
    git("checkout", "-q", `part/t/${n}`);
    return hook([...args, base, "0"], extra, dir, dir);
  };

  it("runs and counts the moved test at its new path, naming both", () => {
    const r = on(11, ["slice"]);
    expect(r.status, r.err).toBe(0);
    expect(r.testFile).toEqual(["new/a.test.mjs"]);
    expect(named(r.err)).toEqual(["old/a.test.mjs", "new/a.test.mjs"]);
    const listed = join(root, "files-list-11");
    try {
      expect(on(11, ["--files", "slice"], { RISA_CHECK_FILES_LIST: listed }).count).toBe(1);
      expect(readFileSync(listed, "utf8").trim()).toBe("new/a.test.mjs");
    } finally {
      rmSync(listed, { force: true });
    }
  });

  it("counts an absent Check test the diff doesn't rename as the one named", () => {
    const listed = join(root, "files-list-12");
    try {
      expect(on(12, ["--files", "slice"], { RISA_CHECK_FILES_LIST: listed }).count).toBe(1);
      expect(readFileSync(listed, "utf8").trim()).toBe("old/never.test.mjs");
    } finally {
      rmSync(listed, { force: true });
    }
  });
});
