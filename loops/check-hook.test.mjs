// check-hook.sh, the core's side of the check hook, on the sample project: it runs
// the project's check (the config's hooks.check, the sample's two-line script)
// with the mode, the base and the own test files, and then, when the plan says the
// diff touches the tooling, the tooling tests (check-tooling.ts) with the
// check's rerun rules and state files, after the project-data check
// (project-check.mjs), which passes on the repo's sample data. A stub vitest
// stands in for the tests. The hook's other parts have files of their own beside this
// one (check-hook-*.test.mjs), all on test-support/check-hook-fixture.ts. The cases run
// concurrently, each on its own copy of a repo built once (RISA-3998), as check-hook-cap's do.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { checkProjects, failedFiles, slowestFiles, unhandledError } from "./check-tooling.ts";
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
import { runShort } from "./test-support/test-temp.mjs";

/** @typedef {{ onTestFinished: (fn: () => void) => void }} Context */

const { root, lane: copyOf, warm } = useHookCases("check-hook.sh");
// Each template is a folder holding one repo, "repo": the sample (`main`), the slice one (`own`)
// and the loaded-check one (`fit`).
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
  it("runs the project's check with the mode, the base and the own test files, and no tooling argument", async (context) => {
    const { hook } = lane(context);
    const r = await hook(["slice", "abc123", "0", "a.int.test.ts", "b.browser.test.tsx"]);
    expect(r.status).toBe(0);
    expect(r.sample).toEqual(["slice", "abc123", "a.int.test.ts", "b.browser.test.tsx"]);
    expect(r.ran).toEqual([]);
    // only the project's check's time when the plan runs no tooling tests
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/)]);
    expect(r.slowest).toEqual([]);
  });

  it("runs it from the repo's root, wherever it is started", async (context) => {
    const { hook, repo } = lane(context);
    mkdirSync(join(repo, "work"), { recursive: true });
    const r = await hook(["quick", "abc123", "0"], {}, join(repo, "work"));
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toEqual(["quick", "abc123"]);
  });

  it("fails with the check's own code, and runs no tooling test after a failed check", async (context) => {
    const { hook } = lane(context);
    const r = await hook(["full", "abc123", "1"], { SAMPLE_CHECK_EXIT: "5" });
    expect(r.status).toBe(5);
    expect(r.ran).toEqual([]);
  });

  it("then runs the config's tooling projects, and the browser harness's when the plan asks for it", async (context) => {
    const { hook } = lane(context);
    const r = await hook(["slice", "abc123", "1"]);
    expect(r.status).toBe(0);
    expect(r.sample).toEqual(["slice", "abc123"]);
    expect(r.ran).toEqual([TOOLS]);
    expect(r.step).toBe("tooling");
    expect((await hook(["full", "abc123", "2"])).ran).toEqual([`${TOOLS} --project tools:browser`]);
  });

  it("runs no tooling test again that the hook ran and passed (RISA-1273)", async (context) => {
    const { hook } = lane(context);
    const r = await hook(["full", "abc123", "1"], { SAMPLE_CHECK_PROJECTS: "tools:unit other:unit" });
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toEqual(["full", "abc123"]);
    expect(r.ran).toEqual([]);
    expect(r.step).toBe("tooling");
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/), expect.stringMatching(/^\d+ tooling$/)]);
    // The browser harness the hook didn't run still runs, alone.
    expect((await hook(["full", "abc123", "2"], { SAMPLE_CHECK_PROJECTS: "tools:unit" })).ran).toEqual([
      "run --project tools:browser",
    ]);
  });

  it("runs its tooling step as now when the hook ran other tests (RISA-1273)", async (context) => {
    const { hook } = lane(context);
    const r = await hook(["full", "abc123", "1"], { SAMPLE_CHECK_PROJECTS: "app:unit" });
    expect(r.status, r.err).toBe(0);
    expect(r.ran).toEqual([TOOLS]);
  });

  it("fails the tooling step on the project-data check, naming the file, before any test", async (context) => {
    const { hook, repo } = lane(context);
    rmSync(join(repo, "work/inbox.md"));
    const r = await hook(["slice", "abc123", "1"]);
    expect(r.status).toBe(1);
    expect(named(r.out)).toContain("work/inbox.md");
    expect(r.step).toBe("tooling");
    expect(r.ran).toEqual([]);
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

  // A diff with a code file among the Markdown counts and runs tests as before: the RISA-2949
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
  // slice branches part/t/3 (Check: loops/a.test.mjs) and part/t/4 (no Check).
  const PLAN =
    "# T plan\n\n## Slice 3: one file\n\nStack: no · Reads: a · Tests: unit · Check: loops/a.test.mjs\n\n" +
    "## Slice 4: no field\n\nStack: no · Reads: a · Tests: unit\n\n" +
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

  it("runs only the slice's Check file of the tooling projects, never the whole suite", async (context) => {
    const { onSlice } = slices(context);
    const r = await onSlice(3);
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
    expect((await onSlice(3, "2")).ran).toEqual([
      `${TOOLS} --project tools:browser --passWithNoTests loops/a.test.mjs`,
    ]);
  });

  it("reruns that file alone when it fails, as the whole suite's step does", async (context) => {
    const { onSlice } = slices(context);
    const r = await onSlice(3, "1", { STUB_TESTS: "loops/a.test.mjs:1" });
    expect(r.status).toBe(0);
    expect(r.flaky).toEqual(["loops/a.test.mjs"]);
  });

  it("runs a Check field that is a command as the unit step, in testFile's place, then the whole tooling suite, having no Check files to narrow to (RISA-1143)", async (context) => {
    const { own, onSlice } = slices(context);
    const path = { PATH: `${join(root, "bin")}:${process.env.PATH}` };
    const r = await onSlice(5, "1", path);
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
    const f = await onSlice(5, "1", { ...path, STUB_PNPM_EXIT: "3" });
    expect(f.status).toBe(3);
    expect(f.step).toBe("unit");
    expect(f.failed).toEqual(["pnpm docs:budget"]);
    expect(f.ran).toEqual([]);
    expect(f.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
  });

  it("runs a backticked command Check as the command, not its output (RISA-1987)", async (context) => {
    const { dir, own, onSlice } = slices(context);
    const marker = join(dir, "made.marker");
    const r = await onSlice(10, "0", { PATH: `${join(root, "bin")}:${process.env.PATH}` });
    expect(r.status, r.err).toBe(0);
    expect(existsSync(marker)).toBe(true);
    expect(r.pnpm).toEqual([own, "docs:budget"]);
    expect(r.step).toBe("unit");
    expect(r.failed).toEqual([]);
  });

  it("runs a prose Check as no Check field, never eval'd into exit 127 (hotfix check-hook-127)", async (context) => {
    const { onSlice } = slices(context);
    const r = await onSlice(11);
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toEqual(["slice", "abc123"]);
    expect(r.testFile).toBeNull();
    expect(r.ran).toEqual([TOOLS]);
  });

  it("runs the whole tooling suite as now for a slice with no Check field", async (context) => {
    const { onSlice } = slices(context);
    const r = await onSlice(4);
    expect(r.status, r.err).toBe(0);
    expect(r.sample).toEqual(["slice", "abc123"]);
    expect(r.ran).toEqual([TOOLS]);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/), expect.stringMatching(/^\d+ tooling$/)]);
  });

  it("runs no tooling test when the plan says the diff touches none", async (context) => {
    const { onSlice } = slices(context);
    expect((await onSlice(3, "0")).ran).toEqual([]);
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
    const steps = (n, tooling) => {
      git("checkout", "-q", "-B", `part/t/${n}`);
      return hook(["--steps", "slice", "abc123", tooling]);
    };
    for (const [n, tooling, want] of [
      [3, "1", "static,unit,tooling"],
      [4, "0", "check"],
    ]) {
      const r = await steps(n, tooling);
      expect(r.status, r.err).toBe(0);
      expect(r.steps).toEqual(want.split(","));
      expect(r.ran).toEqual([]);
      expect(r.times).toEqual([]);
    }
    expect((await hook(["--steps", "full", "abc123", "1"])).steps).toEqual(["check", "tooling"]);
  });

  it("--files counts the test files the check would run, and runs none (RISA-1462)", async (context) => {
    const { own, git, hook } = slices(context);
    const files = (n) => {
      git("checkout", "-q", "-B", `part/t/${n}`);
      return hook(["--files", "slice", "abc123", "1"]);
    };
    // the Check file through testFile
    expect(await files(3)).toMatchObject({ status: 0, count: 1, ran: [], times: [] });
    // a full check, the hook: every tracked test file (two staged here; an untracked one doesn't count)
    for (const f of ["loops/b.test.mjs", "src/c.spec.mjs", "src/d.test.mjs"]) {
      mkdirSync(join(own, f, ".."), { recursive: true });
      writeFileSync(join(own, f), "// a test\n");
    }
    git("add", "loops/b.test.mjs", "src/c.spec.mjs");
    const all = git("ls-files", "--", "*.test.*", "*.spec.*").stdout.split("\n").filter(Boolean).length;
    expect(all).toBeGreaterThanOrEqual(2);
    expect(await hook(["--files", "full", "abc123", "1"])).toMatchObject({ status: 0, count: all, ran: [] });
    git("rm", "-q", "--cached", "loops/b.test.mjs", "src/c.spec.mjs");
    for (const f of ["loops/b.test.mjs", "src/c.spec.mjs", "src/d.test.mjs"]) rmSync(join(own, f));
    // a Check field that is a command: no count
    expect(await files(5)).toMatchObject({ status: 1, count: null });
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
    // a non-Markdown file among them: the Check file counts again
    writeFileSync(join(own, "notes.mjs"), "export {};\n");
    git("add", "notes.mjs");
    git("commit", "-q", "-m", "feat: notes");
    expect(await hook(["--files", "slice", base, "1"])).toMatchObject({ status: 0, count: 1 });
  });

  it("runs the Check file for a diff of a prompt's words alone, Markdown that tests read (RISA-2659)", async (context) => {
    const { own, git, hook } = slices(context);
    git("checkout", "-q", "-B", "part/t/3");
    const base = git("rev-parse", "HEAD").stdout.trim();
    const file = "loops/roles/words/throwaway.md";
    mkdirSync(dirname(join(own, file)), { recursive: true });
    writeFileSync(join(own, file), "Clean up.\n");
    git("add", file);
    git("commit", "-q", "-m", "feat: a prompt's words");
    expect(await hook(["--files", "slice", base, "1"])).toMatchObject({ status: 0, count: 1 });
    const r = await hook(["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.testFile).toEqual(["loops/a.test.mjs"]);
  });
});

describe.concurrent("a loaded slice check runs the test files the slice changed first (RISA-3932)", () => {
  // A sample repo whose affectedTests stub echoes the files it runs and lists $STUB_LIST: the
  // slice changes src/hub.mjs and adds three tests outside its Check field (src/c.test.mjs),
  // none of them in ci/test-times.json, as RISA-3932's slice split job.test.mjs. Five passing
  // runs of ten files in 100 s at a load of 10, and a hard limit of 60 s: at a load of 20 each
  // file costs 20 s, so the fit is 3 files; at 10, all six picked fit.
  const NEW = ["src/a1.test.mjs", "src/a2.test.mjs", "src/a3.test.mjs"];
  const OTHERS = ["src/hub.test.mjs", "src/user.test.mjs"];
  const PICKED = ["src/c.test.mjs", ...NEW, ...OTHERS].join(",");
  let base;
  beforeAll(() => {
    const fit = join(template("fit"), "repo");
    const stub = [
      "#!/bin/sh",
      'if [ "$2" = list ] && [ "$4" != --changed ]; then shift 2; for f; do echo "[tools:unit] $f > a test"; done; exit 0; fi',
      'if [ "$2" = list ]; then echo "$STUB_LIST" | tr , "\\n" | sed "s/^/[tools:unit] /"; exit 0; fi',
      "shift 3",
      'echo "affected: $*"',
      "",
    ].join("\n");
    const plan =
      "# T plan\n\n## Slice 3: a Check file\n\nStack: no · Reads: a · Tests: unit · Check: src/c.test.mjs\n";
    makeTemplate(fit, {
      files: {
        ...sampleData(),
        "work/plans/t-plan.md": plan,
        "related.sh": stub,
        "src/hub.mjs": "export const hub = 1;\n",
        "src/hub.test.mjs": 'import { hub } from "./hub.mjs";\n',
        "src/user.test.mjs": 'import { hub } from "./hub.mjs";\n',
        "src/c.test.mjs": "// the Check file\n",
        "ci/test-times.json": JSON.stringify({ files: { "src/c.test.mjs": 10 } }),
      },
    });
    const git = (...a) => runShort("git", ["-C", fit, ...a], { encoding: "utf8" });
    const cfg = JSON.parse(readFileSync(join(fit, "risa.json"), "utf8"));
    Object.assign(cfg.commands, {
      staticCheck: "true",
      testFile: "echo test file:",
      affectedTests: "sh related.sh vitest related --run",
    });
    writeFileSync(join(fit, "risa.json"), JSON.stringify(cfg));
    git("add", "-A");
    git("commit", "-qm", "config");
    base = git("rev-parse", "HEAD").stdout.trim();
    git("checkout", "-q", "-B", "part/t/3");
    writeFileSync(join(fit, "src/hub.mjs"), "export const hub = 2;\n");
    for (const f of NEW) writeFileSync(join(fit, f), "// a new test\n");
    git("add", "-A");
    git("commit", "-qm", "the slice");
    packRepo(fit);
  });
  const run = async (/** @type {Context} */ context, /** @type {string} */ load) => {
    const { dir, state, hook } = lane(context, "fit");
    const log = join(dir, "fit-log");
    const line =
      "2026-11-01T10:00:00Z\twt\tpart/x/1\tslice\t\t100\t10\t10\t0\t10\t\t\t\t\t\t\tok\tstatic:0,unit:100\n";
    writeFileSync(log, line.repeat(5));
    const r = await hook(["slice", base, "0"], {
      STUB_LIST: PICKED,
      RISA_CHECK_LOG: log,
      RISA_CHECK_LIMIT: "60",
      RISA_CHECK_BUDGET_LOAD: load,
    });
    expect(r.status, r.err).toBe(0);
    const notes = existsSync(join(state, "notes")) ? readFileSync(join(state, "notes"), "utf8") : "";
    return { ...r, left: PICKED.split(",").filter((f) => named(notes).includes(f)) };
  };

  it("runs the Check file and the changed tests that fit the hard limit, 3 in all, naming the dropped ones (RISA-4640)", async (context) => {
    const r = await run(context, "20");
    expect(r.affected).toEqual(["src/c.test.mjs", ...NEW.slice(0, 2)]);
    expect(r.left).toEqual([NEW[2], ...OTHERS]);
  });

  it("leaves the selection as now at a low load", async (context) => {
    const r = await run(context, "10");
    expect(r.affected).toEqual(["src/c.test.mjs", ...NEW, "src/hub.mjs"]);
    expect(r.left).toEqual([]);
  });
});

describe.concurrent("the check's tooling step reruns a failed test file", () => {
  it("a file that passes alone passes the step and is reported as a flake", async (context) => {
    const { hook } = lane(context);
    const r = await hook(["slice", "abc123", "1"], { STUB_TESTS: "a.test.mjs:1" });
    expect(r.status).toBe(0);
    expect(r.flaky).toEqual(["a.test.mjs"]);
    expect(r.failed).toEqual([]);
    expect(r.ran).toEqual([TOOLS, "run --no-file-parallelism --project tools:unit a.test.mjs"]);
  });

  it("a file that fails twice fails the step, and a file that passed the rerun is a flake", async (context) => {
    const { hook } = lane(context);
    const r = await hook(["slice", "abc123", "1"], { STUB_TESTS: "a.test.mjs:2,b.test.mjs:1" });
    expect(r.status).toBe(1);
    expect(r.step).toBe("tooling");
    expect(r.failed).toEqual(["a.test.mjs"]);
    expect(r.flaky).toEqual(["b.test.mjs"]);
    // timed too, its rerun included
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/), expect.stringMatching(/^\d+ tooling$/)]);
  });

  it("doesn't rerun after an unhandled error, or past the limit of failed files", async (context) => {
    const { hook } = lane(context);
    const u = await hook(["slice", "abc123", "1"], { STUB_TESTS: "a.test.mjs:1", STUB_UNHANDLED: "1" });
    expect(u.status).toBe(1);
    expect(u.failed).toEqual(["a.test.mjs"]);
    expect(u.ran).toEqual([TOOLS]);
    const m = await hook(["slice", "abc123", "1"], {
      STUB_TESTS: "a.test.mjs:1,b.test.mjs:1",
      RISA_CHECK_RERUN_MAX: "1",
    });
    expect(m.status).toBe(1);
    expect(m.failed).toEqual(["a.test.mjs", "b.test.mjs"]);
    expect(m.ran).toEqual([TOOLS]);
  });
  it("reruns when only a passing test's title says unhandled error (B-623, B-860)", async (context) => {
    const { hook } = lane(context);
    const r = await hook(["slice", "abc123", "1"], {
      STUB_TESTS: "a.test.mjs:1",
      STUB_TITLE: "doesn't rerun after an Unhandled Error or an unhandled error",
    });
    expect(r.status).toBe(0);
    expect(r.flaky).toEqual(["a.test.mjs"]);
    expect(r.ran).toEqual([TOOLS, `run --no-file-parallelism --project tools:unit a.test.mjs`]);
  });
});

describe.concurrent("the check's tooling step's times", () => {
  it("writes its seconds and its slowest files to the check's state directory", async (context) => {
    const { hook } = lane(context);
    const times = ["slow.test.mjs:90", ...Array.from({ length: 11 }, (_, i) => `t${i}.test.mjs:${i}`)];
    const r = await hook(["slice", "abc123", "1"], { STUB_TIMES: times.join(",") });
    expect(r.status).toBe(0);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ check$/), expect.stringMatching(/^\d+ tooling$/)]);
    expect(r.slowest).toHaveLength(10);
    expect(r.slowest.slice(0, 2)).toEqual(["90 slow.test.mjs", "10 t10.test.mjs"]);
  });
});

describe("check-tooling.ts", () => {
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
