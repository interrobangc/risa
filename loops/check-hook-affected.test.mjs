// check-hook.sh's affected tests (commands.affectedTests) for a slice with no Check field and a
// prd branch's quick check, --steps and --files with them, and the static step before them. The
// cases run concurrently, each on its own copy of the sample repo built once (RISA-4616).
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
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

const { root, lane, warm } = useHookCases("check-hook.sh");

/** The config of the repo at REPO, less its affectedTests, which then runs the project's own hook. */
const unsetAffected = (/** @type {string} */ repo) => {
  const cfg = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
  const { affectedTests: _a, ...commands } = cfg.commands;
  writeFileSync(join(repo, "risa.json"), JSON.stringify({ ...cfg, commands }));
};
/** The config of the repo at REPO, its affectedTests set to COMMAND. */
const setAffected = (/** @type {string} */ repo, /** @type {string} */ command) => {
  const cfg = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
  cfg.commands.affectedTests = command;
  writeFileSync(join(repo, "risa.json"), JSON.stringify(cfg));
};
/** The paths in the list file at LISTED, sorted. */
const paths = (/** @type {string} */ listed) => readFileSync(listed, "utf8").trim().split("\n").sort();

describe("the slice check's affected tests, for a slice with no Check field (RISA-1254)", () => {
  // A sample repo whose config sets commands.staticCheck, testFile and affectedTests
  // (a stub that echoes the files it is given); the slice branch commits a
  // change, a new tooling-like test and a deletion against `base`.
  const PLAN =
    "# T plan\n\n## Slice 3: one file\n\nStack: no · Reads: a · Tests: unit · Check: loops/a.test.mjs\n\n" +
    "## Slice 4: no field\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 5: a named script\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 6: an unnamed script\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 7: deletions\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 10: the Vitest config\n\nStack: no · Reads: a · Tests: unit\n";
  // The template the cases copy, in a folder of its own.
  const at = join(root, "affected");
  const aff = join(at, "repo");
  let base;
  const git = (...a) => runShort("git", ["-C", aff, ...a], { encoding: "utf8" });
  beforeAll(() => {
    makeTemplate(aff, {
      files: {
        ...sampleData(),
        "work/plans/t-plan.md": PLAN,
        "loops/a.test.mjs": "",
        "src/x.mjs": "export const x = 1;\n",
        "src/gone.mjs": "export const gone = 1;\n",
        "loops/landing/land.sh": "#!/bin/bash\n",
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
    packRepo(aff);
    stubVitest(aff);
    warm(at, ["slice", base, "1"], { branch: "part/t/5" });
  });

  it.concurrent(
    "runs static, then affectedTests with exactly the changed files, not the hook, then only the changed test files of the tooling projects, never the whole suite",
    async (context) => {
      const r = await lane(context, at).on("part/t/4", ["slice", base, "1"]);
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
    },
  );

  it.concurrent("runs no test with no changed file", async (context) => {
    const { git: run, on } = lane(context, at);
    const r = await on("part/t/4", ["slice", run("rev-parse", "part/t/4"), "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toBeNull();
    expect(r.ran).toEqual([]);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
  });

  it.concurrent("puts the command in failed when the affected tests fail", async (context) => {
    const { repo, on } = lane(context, at);
    setAffected(repo, "false");
    const r = await on("part/t/4", ["slice", base, "1"]);
    expect(r.status).toBe(1);
    expect(r.failed).toEqual(["false"]);
    expect(r.ran).toEqual([]);
  });

  it.concurrent(
    "adds the tests naming a changed script, and narrows the tooling step to them (RISA-1284)",
    async (context) => {
      const r = await lane(context, at).on("part/t/5", ["slice", base, "1"]);
      expect(r.status, r.err).toBe(0);
      expect(r.affected).toEqual(["loops/landing/land.sh", "loops/land.test.mjs"]);
      expect(r.ran).toEqual([`${TOOLS} --passWithNoTests loops/land.test.mjs`]);
    },
  );

  it.concurrent(
    "keeps a deleted script and module: their naming and importing tests run, not the deleted files (RISA-1574)",
    async (context) => {
      const r = await lane(context, at).on("part/t/7", ["slice", base, "1"]);
      expect(r.status, r.err).toBe(0);
      expect(r.affected).toEqual(["loops/land.test.mjs", "src/old.test.mjs"]);
      expect(r.ran).toEqual([`${TOOLS} --passWithNoTests loops/land.test.mjs src/old.test.mjs`]);
    },
  );

  it.concurrent("runs the whole tooling tests for a changed script no test names", async (context) => {
    const r = await lane(context, at).on("part/t/6", ["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toEqual(["loops/lease.sh"]);
    expect(r.ran).toEqual([TOOLS]);
  });

  // Slice 3 has a Check field; slice 10 is in the plan with none.
  it.concurrent.for([
    ["a Check field", "part/t/3"],
    ["none", "part/t/10"],
  ])(
    "gives vitest related no Vitest config when its tests can't be listed, with %s (RISA-4520)",
    async ([_what, branch], context) => {
      const { repo, git: run, on } = lane(context, at);
      run("checkout", "-q", "-B", branch, base);
      // Its list of the changes' tests fails, as under load; a plain list holds a test of each
      // file, and a run echoes the files it is given.
      const stub = [
        '[ "$4" != --changed ] || exit 1',
        'if [ "$2" = list ]; then shift 2; for f; do echo "[tools:unit] $f > a test"; done; exit 0; fi',
        "shift 3",
        'echo "affected: $*"',
        "",
      ];
      writeFileSync(join(repo, "related.sh"), stub.join("\n"));
      setAffected(repo, "sh related.sh vitest related --run");
      writeFileSync(join(repo, "vitest.config.mjs"), "export default {};\n");
      writeFileSync(join(repo, "src/x.mjs"), "export const x = 3;\n");
      // Not -A: it would commit the stub vitest.
      run("add", "risa.json", "related.sh", "vitest.config.mjs", "src/x.mjs");
      run("commit", "-qm", "the slice");
      const r = await on(branch, ["slice", base, "0"]);
      expect(r.status, r.err).toBe(0);
      expect(r.affected).toContain("src/x.mjs");
      expect(r.affected).not.toContain("vitest.config.mjs");
    },
  );

  it.concurrent("--steps prints static,unit for it", async (context) => {
    const { on } = lane(context, at);
    expect((await on("part/t/4", ["--steps", "slice", base, "0"])).steps).toEqual(["static", "unit"]);
    // a quick check there is the slice check, never the hook's whole suite (RISA-4520)
    expect((await on("part/t/4", ["--steps", "quick", base, "0"])).steps).toEqual(["static", "unit"]);
  });

  it.concurrent(
    "--files gives no count when affectedTests isn't vitest related, and none to count with no change (RISA-1462)",
    async (context) => {
      const { git: run, on } = lane(context, at);
      expect(await on("part/t/4", ["--files", "slice", base, "0"])).toMatchObject({ status: 1, count: null });
      const head = run("rev-parse", "part/t/4");
      expect(await on("part/t/4", ["--files", "slice", head, "0"])).toMatchObject({ status: 0, count: 0 });
    },
  );

  const RELATED = "node_modules/.bin/vitest related --run";
  const REACHED = { STUB_LIST: "src/y.test.mjs,src/z.test.mjs" };

  it.concurrent(
    "--files counts and lists the tests vitest related would reach (RISA-1462)",
    async (context) => {
      const { dir, repo, on } = lane(context, at);
      setAffected(repo, RELATED);
      // given RISA_CHECK_FILES_LIST, the paths counted, for check-run.sh to print (RISA-2688)
      const listed = join(dir, "files-list");
      const extra = { ...REACHED, RISA_CHECK_FILES_LIST: listed };
      const r = await on("part/t/4", ["--files", "slice", base, "0"], extra);
      expect(r).toMatchObject({ status: 0, count: 2, ran: [] });
      expect(paths(listed)).toEqual(["src/y.test.mjs", "src/z.test.mjs"]);
      // Risa's own selection: no word that the hook picks its own (RISA-2799)
      expect(existsSync(`${listed}.hook`)).toBe(false);
    },
  );

  // Slice 3 here is slice 4's commit, with a Check field.
  it.concurrent.for([
    ["the test naming the changed script, once", "part/t/5", "part/t/5"],
    ["the Check file", "part/t/3", "part/t/4"],
  ])("--files adds %s, to vitest related's tests (RISA-1462)", async ([_what, branch, from], context) => {
    const { repo, git: run, on } = lane(context, at);
    setAffected(repo, RELATED);
    run("checkout", "-q", "-B", branch, from);
    expect((await on(branch, ["--files", "slice", base, "0"], REACHED)).count).toBe(3);
  });

  it.concurrent(
    "runs a Check field's files with the changed files' affected tests, each once (RISA-1404)",
    async (context) => {
      const { git: run, on } = lane(context, at);
      run("checkout", "-q", "-B", "part/t/3", "part/t/4");
      const r = await on("part/t/3", ["slice", base, "1"]);
      expect(r.status, r.err).toBe(0);
      expect(r.testFile).toBeNull();
      expect(r.affected).toEqual(["loops/a.test.mjs", "src/x.mjs", "src/y.test.mjs"]);
      expect(r.ran).toEqual([`${TOOLS} --passWithNoTests loops/a.test.mjs src/y.test.mjs`]);
    },
  );

  // A lane on topic/t: a merged slice (src/x.mjs, src/y.test.mjs and a deletion), then a fix to
  // one module.
  const merged = (/** @type {Parameters<typeof lane>[0]} */ context) => {
    const l = lane(context, at);
    l.git("checkout", "-q", "-B", "topic/t", base);
    l.git("merge", "-q", "--no-ff", "-m", "merge part/t/4", "part/t/4");
    writeFileSync(join(l.repo, "src/old.mjs"), "export const old = 2;\n");
    l.git("commit", "-qam", "a review fix");
    return l;
  };

  it.concurrent(
    "runs a prd branch's quick check on what changed since its last merge (RISA-1577)",
    async (context) => {
      const { on } = merged(context);
      expect((await on("topic/t", ["--steps", "quick", base, "0"])).steps).toEqual(["static", "unit"]);
      const r = await on("topic/t", ["quick", base, "1"]);
      expect(r.status, r.err).toBe(0);
      expect(r.sample).toBeNull();
      expect(r.affected).toEqual(["src/old.mjs"]);
      expect(r.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
      expect(r.ran).toEqual([]);
    },
  );

  it.concurrent(
    "runs a prd branch's quick check on the files since the base, with no merge since the trunk (RISA-1577)",
    async (context) => {
      const { repo, git: run, on } = lane(context, at);
      run("checkout", "-q", "-B", "topic/u", base);
      writeFileSync(join(repo, "src/old.mjs"), "export const old = 3;\n");
      run("commit", "-qam", "a fix");
      expect((await on("topic/u", ["quick", base, "0"])).affected).toEqual(["src/old.mjs"]);
    },
  );

  it.concurrent("runs a prd branch's full check as the hook (RISA-1577)", async (context) => {
    const { on } = merged(context);
    expect((await on("topic/t", ["--steps", "full", base, "0"])).steps).toEqual(["check"]);
    const full = await on("topic/t", ["full", base, "0"]);
    expect(full.status, full.err).toBe(0);
    expect(full.sample?.[0]).toBe("full");
    expect(full.affected).toBeNull();
  });

  describe("--files when the hook picks its own tests (RISA-2799)", () => {
    const UNIT = ["src/old.test.mjs", "loops/land.test.mjs", "src/old2.test.mjs"];
    // A lane on part/t/8, a slice whose diff is two test files, with affectedTests unset, so the
    // hook runs its own; topic/v is the same commit. `all` counts its tracked tests.
    const own = (/** @type {Parameters<typeof lane>[0]} */ context) => {
      const l = lane(context, at);
      l.git("checkout", "-q", "-B", "part/t/8", base);
      writeFileSync(join(l.repo, "src/old.test.mjs"), 'import { old } from "./old.mjs";\n// more\n');
      writeFileSync(join(l.repo, "src/v.test.mjs"), "// a new test\n");
      l.git("add", "src/old.test.mjs", "src/v.test.mjs");
      l.git("commit", "-qm", "slice 8");
      l.git("branch", "topic/v");
      unsetAffected(l.repo);
      const all = l.git("ls-files", "--", "*.test.*", "*.spec.*").split("\n").filter(Boolean).length;
      expect(all).toBeGreaterThan(UNIT.length);
      return { ...l, all, listed: join(l.dir, "files-list") };
    };
    // The durations table in REPO: its unit tier is UNIT, a browser test and a gone file left out.
    const tabled = (/** @type {string} */ repo) => {
      const timed = [...UNIT, "src/w.browser.test.tsx", "src/gone.test.mjs"];
      writeFileSync(join(repo, "src/old2.test.mjs"), "// a test\n");
      writeFileSync(
        join(repo, "ci/test-times.json"),
        JSON.stringify({ files: Object.fromEntries(timed.map((f) => [f, 5])) }),
      );
    };

    it.concurrent(
      "gives no count with no durations table, says the hook picks its own, and names the table",
      async (context) => {
        const { listed, on } = own(context);
        const r = await on("part/t/8", ["--files", "slice", base, "0"], { RISA_CHECK_FILES_LIST: listed });
        expect(r).toMatchObject({ status: 1, count: null, ran: [] });
        // on stderr the table it couldn't read, never a mute no-count
        expect(named(r.err)).toContain("ci/test-times.json");
        expect(existsSync(`${listed}.hook`)).toBe(true);
      },
    );

    // A quick check on the slice branch counts the same (RISA-3693: it counted every test).
    it.concurrent.for(["slice", "quick"])(
      "counts the project's unit tier, never the diff's tests, for a slice branch's %s check",
      async (mode, context) => {
        const { repo, listed, on } = own(context);
        tabled(repo);
        const r = await on("part/t/8", ["--files", mode, base, "0"], { RISA_CHECK_FILES_LIST: listed });
        expect(r).toMatchObject({ status: 0, count: 3, ran: [] });
        expect(paths(listed)).toEqual([...UNIT].sort());
        expect(existsSync(`${listed}.hook`)).toBe(true);
      },
    );

    it.concurrent.for([
      ["a prd branch's quick check", "topic/v", "quick"],
      ["a full check", "part/t/8", "full"],
    ])("counts every tracked test for %s", async ([_what, branch, mode], context) => {
      const { repo, all, on } = own(context);
      tabled(repo);
      expect((await on(branch, ["--files", mode, base, "0"])).count).toBe(all);
    });
  });

  it.concurrent(
    "--files adds the tooling projects' files to the unit tier, never every tracked test (RISA-3489)",
    async (context) => {
      const { dir, repo, git: run, on } = lane(context, at);
      run("checkout", "-q", "-B", "part/t/9", base);
      unsetAffected(repo);
      writeFileSync(join(repo, "ci/test-times.json"), JSON.stringify({ files: { "src/old.test.mjs": 5 } }));
      // a file in both the tier and a tooling project counts once
      const STUB_LIST = "src/old.test.mjs,tools/a.test.mjs,tools/b.test.mjs";
      const listed = join(dir, "files-list");
      const extra = { STUB_LIST, RISA_CHECK_FILES_LIST: listed };
      const r = await on("part/t/9", ["--files", "slice", base, "1"], extra);
      expect(r).toMatchObject({ status: 0, count: 3 });
      expect(paths(listed)).toEqual(STUB_LIST.split(",").sort());
      // a list Vitest can't give: no count
      const none = await on("part/t/9", ["--files", "slice", base, "1"]);
      expect(none).toMatchObject({ status: 1, count: null });
    },
  );

  it.concurrent("runs the hook as now with affectedTests unset", async (context) => {
    const { repo, on } = lane(context, at);
    unsetAffected(repo);
    const r = await on("part/t/4", ["slice", base, "1"]);
    expect(r.status, r.err).toBe(0);
    expect(r.sample?.[0]).toBe("slice");
    expect(r.affected).toBeNull();
    expect(r.ran).toEqual([TOOLS]);
    expect((await on("part/t/4", ["--steps", "slice", base, "0"])).steps).toEqual(["check"]);
  });
});

describe("a failing typecheck fails the quick check with its code (RISA-1601)", () => {
  // A sample repo whose commands.typecheck prints "typecheck failed" and exits 3
  // (TC_EXIT moves it), and whose check hook runs that typecheck first; on a prd
  // branch with a fix since its trunk, so a quick check with affectedTests set
  // runs the static step (no staticCheck: the typecheck). Without affectedTests the
  // hook runs it: check-run.test.mjs's RISA-1601 cases, through the front door.
  const at = join(root, "typecheck");
  const tc = join(at, "repo");
  let base;
  const git = (...a) => runShort("git", ["-C", tc, ...a], { encoding: "utf8" });
  beforeAll(() => {
    makeTemplate(tc, {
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
    packRepo(tc);
    stubVitest(tc);
    const cfg = JSON.parse(readFileSync(join(tc, "risa.json"), "utf8"));
    const { staticCheck: _s, ...commands } = cfg.commands;
    cfg.commands = { ...commands, typecheck: "sh tools/typecheck.sh", affectedTests: "echo affected:" };
    cfg.hooks.check = "sh tools/tc-hook.sh";
    writeFileSync(join(tc, "risa.json"), JSON.stringify(cfg));
  });

  it("exits with the typecheck's code in the static step, with affectedTests set, and runs no test", async (context) => {
    const { on } = lane(context, at);
    const r = await on("topic/tc", ["quick", base, "1"]);
    expect(r.status).toBe(3);
    expect(r.affected).toBeNull();
    expect(r.step).toBe("static");
    expect(r.ran).toEqual([]);
    const passing = await on("topic/tc", ["quick", base, "1"], { TC_EXIT: "0" });
    expect(passing.affected).toEqual(["src/x.mjs"]);
  });
});
