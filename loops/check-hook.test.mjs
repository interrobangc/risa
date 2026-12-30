// check-hook.sh, the core's side of the check hook, on the sample project: it runs
// the project's check (the config's hooks.check, the sample's two-line script)
// with the mode, the base and the own test files, and then, when the plan says the
// diff touches the tooling, the tooling tests (check-tooling.ts) with the
// check's rerun rules and state files, after the project-data check
// (project-check.mjs), which passes on the repo's sample data. A stub vitest
// stands in for the tests. The step's own rules (its reruns, the projects the hook ran, its
// times) are asked of toolingStep itself, at the end. The hook's other parts have files of their own beside this
// one (check-hook-*.test.mjs), all on test-support/check-hook-fixture.ts. The cases run
// concurrently, each on its own copy of a repo built once (RISA-3998), as check-hook-cap's do.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { checkProjects, failedFiles, slowestFiles, toolingStep, unhandledError } from "./check-tooling.ts";
import { sampleData } from "./sample-project/repo.mjs";
import {
  makeTemplate,
  named,
  packRepo,
  stubVitest,
  TOOLS,
  useHookCases,
  words,
} from "./test-support/check-hook-fixture.ts";
import { inProcess } from "./test-support/in-process.ts";
import { removeTemp, runShort, tempDir } from "./test-support/test-temp.mjs";

/** @typedef {{ onTestFinished: (fn: () => void) => void }} Context */

const { root, lane: copyOf, warm } = useHookCases("check-hook.sh");
// Each template is a folder holding one repo, "repo": the sample (`main`) and the slice one (`own`).
const template = (/** @type {string} */ kind) => join(root, kind);
beforeAll(() => {
  const repo = join(template("main"), "repo");
  makeTemplate(repo, { files: sampleData() });
  stubVitest(repo);
  packRepo(repo);
  warm(template("main"), ["slice", "abc123", "1"]);
});

/**
 * A case's own copy of KIND's template (`dir`, its repo at `repo`, the hook's `state`), removed
 * when it ends, and `hook`, which runs check-hook.sh in it from CWD (the repo by default).
 */
const lane = (/** @type {Context} */ context, kind = "main") => {
  const { dir, repo, state, hookAsync } = copyOf(context, template(kind));
  const hook = (/** @type {string[]} */ args, /** @type {Record<string, string>} */ extra = {}, cwd = repo) =>
    hookAsync(args, extra, cwd, repo, context.onTestFinished);
  return { dir, repo, state, hook };
};

describe.concurrent("check-hook.sh", () => {
  it("runs the project's check from the repo's root, wherever it is started, with the mode, the base and the own test files, and no tooling argument", async (context) => {
    const { hook, repo } = lane(context);
    mkdirSync(join(repo, "work"), { recursive: true });
    const own = ["a.int.test.ts", "b.browser.test.tsx"];
    const r = await hook(["quick", "abc123", "0", ...own], {}, join(repo, "work"));
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toEqual(["quick", "abc123", ...own]);
    expect(r.ran).toEqual([]);
    // only the project's check's time when the plan runs no tooling tests
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/)]);
    expect(r.slowest).toEqual([]);
  });

  it("fails with the check's own code, and runs no tooling test after a failed check", async (context) => {
    const { hook } = lane(context);
    const r = await hook(["full", "abc123", "1"], { SAMPLE_CHECK_EXIT: "5" });
    expect(r.status).toBe(5);
    expect(r.ran).toEqual([]);
  });

  // The harness's run has the check's limit of failed files too: none here, so no rerun.
  it("then runs the config's tooling projects, and the browser harness's when the plan asks for it", async (context) => {
    const { hook } = lane(context);
    const more = { STUB_TESTS: "a.test.mjs:1", RISA_CHECK_RERUN_MAX: "0" };
    const r = await hook(["full", "abc123", "2"], more);
    expect(r.status).toBe(1);
    expect(r.failed).toEqual(["a.test.mjs"]);
    expect(r.ran).toEqual([`${TOOLS} --project tools:browser`]);
  });

  it("a file that fails twice fails the tooling step, and a file that passed the rerun is a flake", async (context) => {
    const { hook } = lane(context);
    const r = await hook(["slice", "abc123", "1"], { STUB_TESTS: "a.test.mjs:2,b.test.mjs:1" });
    expect(r.status).toBe(1);
    expect(r.sample).toEqual(["slice", "abc123"]);
    expect(r.step).toBe("tooling");
    expect(r.ran).toEqual([TOOLS, "run --no-file-parallelism --project tools:unit a.test.mjs b.test.mjs"]);
    expect(r.failed).toEqual(["a.test.mjs"]);
    expect(r.flaky).toEqual(["b.test.mjs"]);
    // timed too, its rerun included
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/), expect.stringMatching(/^\d+ tooling$/)]);
  });

  it("runs no tooling test again that the hook ran and passed, the browser harness alone (RISA-1273)", async (context) => {
    const { hook } = lane(context);
    const r = await hook(["full", "abc123", "2"], { SAMPLE_CHECK_PROJECTS: "other:unit tools:unit" });
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toEqual(["full", "abc123"]);
    expect(r.ran).toEqual(["run --project tools:browser"]);
  });

  /**
   * A case's copy of the sample on part/t/9 (a slice with no Check field) with one commit adding
   * notes.md past `base`, and `prettier`, a stub Prettier that says how it ran, written when asked.
   */
  const docsSlice = (/** @type {Context} */ context, { prettier = true } = {}) => {
    const { hook, repo, state } = lane(context);
    const git = (...a) => runShort("git", ["-C", repo, ...a], { encoding: "utf8" });
    git("checkout", "-q", "-B", "part/t/9");
    const base = git("rev-parse", "HEAD").stdout.trim();
    if (prettier) {
      const stub = join(repo, "node_modules/.bin/prettier");
      writeFileSync(stub, '#!/bin/sh\necho "prettier ran: $*"\n');
      chmodSync(stub, 0o755);
    } else rmSync(join(repo, "node_modules/.bin/prettier"), { force: true });
    writeFileSync(join(repo, "notes.md"), "# Notes\n");
    git("add", "notes.md");
    git("commit", "-q", "-m", "docs: notes");
    return { hook, repo, state, base };
  };

  // A diff with a code file among the Markdown counts and runs tests as before: the RISA-2659
  // case below proves it on the same md_only test (RISA-4246 cut that run from here).
  it("runs only the docs guards, and counts no test file so no lease is taken, for a Markdown-only slice diff with no testFile (RISA-3670)", async (context) => {
    const { hook, base } = docsSlice(context);
    expect((await hook(["--files", "slice", base, "1"])).count).toBe(0);
    const r = await hook(["slice", base, "1"], { CI: "true" });
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toBeNull();
    expect(r.ran).toEqual([]);
    expect(words(r.out, "prettier ran:")).toEqual([["--check", "--ignore-unknown", "notes.md"]]);
  });

  it("fixes the docs' format locally and notes the files, failing only when Prettier does (RISA-4057)", async (context) => {
    const { hook, repo, state, base } = docsSlice(context);
    // Prettier's own contract: it names the file it rewrote and exits 0, or 2 on one it can't parse.
    const stub = (/** @type {number} */ code) =>
      writeFileSync(
        join(repo, "node_modules/.bin/prettier"),
        `#!/bin/sh\n[ "$1 $2" = "--write --list-different" ] || exit 9\necho notes.md\nexit ${code}\n`,
      );
    stub(0);
    const fixed = await hook(["slice", base, "1"], { CI: "" });
    expect(fixed.status, fixed.err).toBe(0);
    expect(readFileSync(join(state, "notes"), "utf8").split("\n")).toContain("notes.md");
    stub(2);
    expect((await hook(["slice", base, "1"], { CI: "" })).status).toBe(2);
  });

  it("skips the format guard of a Markdown-only slice diff with no Prettier, saying so, and still passes (RISA-3690)", async (context) => {
    const { hook, state, base } = docsSlice(context, { prettier: false });
    const bare = await hook(["slice", base, "1"]);
    expect(bare.status, bare.err).toBe(0);
    expect(bare.sample).toBeNull();
    expect(bare.out).toContain("node_modules/.bin/prettier");
    expect(readFileSync(join(state, "notes"), "utf8")).toContain("node_modules/.bin/prettier");
  });

  it("fails with no check hook in the config", async (context) => {
    const { hook, repo } = lane(context);
    const { hooks: _h, ...cfg } = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
    writeFileSync(join(repo, "risa.json"), JSON.stringify(cfg));
    const r = await hook(["slice", "abc123", "1"]);
    expect(r.status).toBe(2);
    expect(r.sample).toBeNull();
    expect(r.ran).toEqual([]);
  });
});

describe.concurrent("the tooling step after the slice's own check (RISA-1015)", () => {
  // A sample repo whose config sets commands.testFile and staticCheck (stubs), on
  // slice branches part/t/3 (Check: loops/a.test.mjs), 5 and 10 (a command) and 11 (prose).
  const PLAN =
    "# T plan\n\n## Slice 3: one file\n\nStack: no · Reads: a · Tests: unit · Check: loops/a.test.mjs\n\n" +
    "## Slice 5: a command\n\nStack: no · Reads: a · Tests: unit · Check: pnpm docs:budget\n\n" +
    "## Slice 10: a backticked command\n\nStack: no · Reads: a · Tests: unit · Check: `echo made > ../made.marker && pnpm docs:budget`\n\n" +
    "## Slice 11: prose\n\nStack: no · Reads: a · Tests: unit · Check: the land and check-tooling test files you touch\n";
  beforeAll(() => {
    const own = join(template("own"), "repo");
    // The Check file committed: one the commit doesn't hold fails the check (RISA-3170).
    makeTemplate(own, { files: { ...sampleData(), "work/plans/t-plan.md": PLAN, "loops/a.test.mjs": "" } });
    const cfg = JSON.parse(readFileSync(join(own, "risa.json"), "utf8"));
    Object.assign(cfg.commands, { staticCheck: "true", testFile: "echo test file:" });
    writeFileSync(join(own, "risa.json"), JSON.stringify(cfg));
    stubVitest(own);
    packRepo(own);
    // A stub pnpm on the PATH, for slice 5's command: it says how it ran and
    // exits $STUB_PNPM_EXIT.
    mkdirSync(join(root, "bin"), { recursive: true });
    writeFileSync(
      join(root, "bin/pnpm"),
      '#!/bin/sh\necho "pnpm ran: $PWD $*"\nexit "${STUB_PNPM_EXIT:-0}"\n',
    );
    chmodSync(join(root, "bin/pnpm"), 0o755);
  });
  /** A case's copy of the slice repo (`own`), and `onSlice`, its hook run on part/t/N. */
  const slices = (/** @type {Context} */ context) => {
    const { dir, repo: own, hook } = lane(context, "own");
    const git = (...a) => runShort("git", ["-C", own, ...a], { encoding: "utf8" });
    const onSlice = (n, tooling = "1", extra = {}) => {
      git("checkout", "-q", "-B", `part/t/${n}`);
      return hook(["slice", "abc123", tooling], extra);
    };
    return { dir, own, hook, git, onSlice };
  };

  it("runs only the slice's Check file of the tooling projects, never the whole suite, that file alone again when it fails", async (context) => {
    const { onSlice } = slices(context);
    const r = await onSlice(3, "1", { STUB_TESTS: "loops/a.test.mjs:1" });
    expect(r.status, r.err).toBe(0);
    expect(r.testFile).toEqual(["loops/a.test.mjs"]);
    expect(r.sample).toBeNull();
    expect(r.ran).toEqual([
      `${TOOLS} --passWithNoTests loops/a.test.mjs`,
      "run --no-file-parallelism --project tools:unit loops/a.test.mjs",
    ]);
    expect(r.flaky).toEqual(["loops/a.test.mjs"]);
    expect(r.step).toBe("tooling");
    // its own steps timed, static and unit, before the tooling step's (RISA-1073)
    expect(r.times).toEqual([
      expect.stringMatching(/^\d+ static$/),
      expect.stringMatching(/^\d+ unit$/),
      expect.stringMatching(/^\d+ tooling$/),
    ]);
  });

  // Slice 10's command is in backticks: run as the command, not its output (RISA-1987).
  it("runs a Check field that is a command as the unit step, in testFile's place, then the whole tooling suite, having no Check files to narrow to (RISA-1143)", async (context) => {
    const { dir, own, onSlice } = slices(context);
    const path = { PATH: `${join(root, "bin")}:${process.env.PATH}` };
    const r = await onSlice(10, "1", path);
    expect(r.status, r.err).toBe(0);
    expect(existsSync(join(dir, "made.marker"))).toBe(true);
    expect(r.pnpm).toEqual([own, "docs:budget"]);
    expect(r.testFile).toBeNull();
    expect(r.ran).toEqual([TOOLS]);
    expect(r.failed).toEqual([]);
    expect(r.times).toEqual([
      expect.stringMatching(/^\d+ static$/),
      expect.stringMatching(/^\d+ unit$/),
      expect.stringMatching(/^\d+ tooling$/),
    ]);
    const f = await onSlice(5, "1", { ...path, STUB_PNPM_EXIT: "3" });
    expect(f.status).toBe(3);
    expect(f.pnpm).toEqual([own, "docs:budget"]);
    expect(f.step).toBe("unit");
    expect(f.failed).toEqual(["pnpm docs:budget"]);
    expect(f.ran).toEqual([]);
    expect(f.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
  });

  it("runs a prose Check as no Check field, never eval'd into exit 127 (hotfix check-hook-127)", async (context) => {
    const { onSlice } = slices(context);
    const r = await onSlice(11);
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toEqual(["slice", "abc123"]);
    expect(r.testFile).toBeNull();
    expect(r.ran).toEqual([TOOLS]);
  });

  it("runs a Check file that is also a tooling test once: the unit step's run, not again (RISA-1021)", async (context) => {
    const { onSlice } = slices(context);
    const r = await onSlice(3, "1", { STUB_LIST: "loops/a.test.mjs" });
    expect(r.status, r.err).toBe(0);
    expect(r.testFile).toEqual(["loops/a.test.mjs"]);
    expect(r.ran).toEqual([]);
    expect(r.step).toBe("tooling");
  });

  it("--steps prints the steps the check would run, and runs none (RISA-1073)", async (context) => {
    const { git, hook } = slices(context);
    git("checkout", "-q", "-B", "part/t/3");
    const r = await hook(["--steps", "slice", "abc123", "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.steps).toEqual(["static", "unit", "tooling"]);
    expect(r.ran).toEqual([]);
    expect(r.times).toEqual([]);
    expect((await hook(["--steps", "full", "abc123", "1"])).steps).toEqual(["check", "tooling"]);
  });

  it("--files gives no count for a Check field that is a command (RISA-1462)", async (context) => {
    const { git, hook } = slices(context);
    git("checkout", "-q", "-B", "part/t/5");
    expect(await hook(["--files", "slice", "abc123", "1"])).toMatchObject({ status: 1, count: null });
  });

  it("counts and runs no test file on a Markdown-only diff, whatever its Check field names (RISA-2949)", async (context) => {
    const { own, git, hook } = slices(context);
    git("checkout", "-q", "-B", "part/t/3");
    const base = git("rev-parse", "HEAD").stdout.trim();
    writeFileSync(join(own, "notes.md"), "# Notes\n");
    git("add", "notes.md");
    git("commit", "-q", "-m", "docs: notes");
    expect(await hook(["--files", "slice", base, "1"])).toMatchObject({ status: 0, count: 0 });
    const r = await hook(["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.testFile).toBeNull();
    expect(r.ran).toEqual([]);
  });

  it("counts and runs the Check file for a diff of a prompt's words, Markdown that tests read, among docs (RISA-2659)", async (context) => {
    const { own, git, hook } = slices(context);
    git("checkout", "-q", "-B", "part/t/3");
    const base = git("rev-parse", "HEAD").stdout.trim();
    const file = "loops/roles/words/throwaway.md";
    mkdirSync(dirname(join(own, file)), { recursive: true });
    writeFileSync(join(own, file), "Clean up.\n");
    writeFileSync(join(own, "notes.md"), "# Notes\n");
    git("add", file, "notes.md");
    git("commit", "-q", "-m", "feat: a prompt's words");
    expect(await hook(["--files", "slice", base, "1"])).toMatchObject({ status: 0, count: 1, ran: [] });
    const r = await hook(["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.testFile).toEqual(["loops/a.test.mjs"]);
  });
});

describe("check-tooling.ts", () => {
  it("fails on the project-data check, naming the file, before any test", (context) => {
    const { dir, repo, state } = lane(context);
    rmSync(join(repo, "work/inbox.md"));
    mkdirSync(state);
    const { RISA_CONFIG: _, ...env } = process.env;
    const r = runShort("node", ["loops/check-tooling.ts", "--state", state], {
      cwd: repo,
      encoding: "utf8",
      env: { ...env, STUB_CALLS: join(dir, "calls") },
    });
    expect(r.status).toBe(1);
    expect(named(r.stdout)).toContain("work/inbox.md");
    expect(readFileSync(join(state, "step"), "utf8").trim()).toBe("tooling");
    expect(existsSync(join(dir, "calls"))).toBe(false);
  });

  /** The step on the stub vitest under STUBS, in a folder of its own: its code, its runs and its state files. */
  const step = async (
    /** @type {Record<string, string>} */ stubs,
    /** @type {{ rerunMax?: number, hookRan?: string[] }} */ opts = {},
  ) => {
    const dir = tempDir("check-tooling-step-");
    stubVitest(dir);
    const [calls, state] = [join(dir, "calls"), join(dir, "state")];
    mkdirSync(state);
    writeFileSync(calls, "");
    const lines = (/** @type {string} */ file) =>
      existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    try {
      const { status: code } = await inProcess(
        () => toolingStep({ root: dir, projects: ["tools:unit"], state, load: () => null, ...opts }),
        { env: { ...process.env, STUB_CALLS: calls, ...stubs } },
      );
      const [failed, flaky, times, slowest] = ["failed", "flaky", "times", "slowest"].map((f) =>
        lines(join(state, f)),
      );
      return { code, ran: lines(calls), failed, flaky, times, slowest };
    } finally {
      removeTemp(dir);
    }
  };
  const RERUN = "run --no-file-parallelism --project tools:unit a.test.mjs";

  // The second's passing test is titled as Vitest says an unhandled error (B-623, B-860).
  it.each([
    ["", {}],
    [
      ", though a passing test's title says unhandled error",
      { STUB_TITLE: "no rerun after an Unhandled Error or an unhandled error" },
    ],
  ])("passes a file that passes alone, reported as a flake%s", async (_what, title) => {
    const r = await step({ STUB_TESTS: "a.test.mjs:1", ...title });
    expect(r).toMatchObject({ code: 0, flaky: ["a.test.mjs"], failed: [], ran: [TOOLS, RERUN] });
  });

  it("doesn't rerun after an unhandled error, or past the limit of failed files", async () => {
    const u = await step({ STUB_TESTS: "a.test.mjs:1", STUB_UNHANDLED: "1" });
    expect(u).toMatchObject({ code: 1, failed: ["a.test.mjs"], ran: [TOOLS] });
    const m = await step({ STUB_TESTS: "a.test.mjs:1,b.test.mjs:1" }, { rerunMax: 1 });
    expect(m).toMatchObject({ code: 1, failed: ["a.test.mjs", "b.test.mjs"], ran: [TOOLS] });
  });

  it("runs none of the projects the hook ran, still timed, and its own when the hook ran others (RISA-1273)", async () => {
    const r = await step({}, { hookRan: ["tools:unit", "other:unit"] });
    expect(r).toMatchObject({ code: 0, ran: [], times: [expect.stringMatching(/^\d+ tooling$/)] });
    expect(await step({}, { hookRan: ["app:unit"] })).toMatchObject({ code: 0, ran: [TOOLS] });
  });

  it("writes its seconds and its slowest files to the check's state directory", async () => {
    const times = ["slow.test.mjs:90", ...Array.from({ length: 11 }, (_, i) => `t${i}.test.mjs:${i}`)];
    const r = await step({ STUB_TIMES: times.join(",") });
    expect(r).toMatchObject({ code: 0, times: [expect.stringMatching(/^\d+ tooling$/)] });
    expect(r.slowest).toHaveLength(10);
    expect(r.slowest.slice(0, 2)).toEqual(["90 slow.test.mjs", "10 t10.test.mjs"]);
  });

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
