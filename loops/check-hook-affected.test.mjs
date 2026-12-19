// check-hook.sh's affected tests (commands.affectedTests) for a slice with no Check field and a
// prd branch's quick check, --steps and --files with them, and the static step before them.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { sampleData } from "./sample-project/repo.mjs";
import { hookBox, makeRepo, named, stubVitest, TOOLS, words } from "./test-support/check-hook-fixture.ts";
import { runShort } from "./test-support/test-temp.mjs";

const { hook, root } = hookBox("check-hook.sh");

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
  let aff, base;
  const git = (...a) => runShort("git", ["-C", aff, ...a], { encoding: "utf8" });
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
    stubVitest(aff);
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

  it("gives vitest related no Vitest config when its tests can't be listed, with a Check field or none (RISA-4520)", () => {
    git("checkout", "-q", "-B", "part/t/3", base);
    const cfg = JSON.parse(readFileSync(join(aff, "risa.json"), "utf8"));
    // Its list of the changes' tests fails, as under load; a plain list holds a test of each
    // file, and a run echoes the files it is given.
    const stub = [
      '[ "$4" != --changed ] || exit 1',
      'if [ "$2" = list ]; then shift 2; for f; do echo "[tools:unit] $f > a test"; done; exit 0; fi',
      "shift 3",
      'echo "affected: $*"',
      "",
    ];
    writeFileSync(join(aff, "related.sh"), stub.join("\n"));
    cfg.commands.affectedTests = "sh related.sh vitest related --run";
    writeFileSync(join(aff, "risa.json"), JSON.stringify(cfg));
    writeFileSync(join(aff, "vitest.config.mjs"), "export default {};\n");
    writeFileSync(join(aff, "src/x.mjs"), "export const x = 3;\n");
    // Not -A: it would commit the stub vitest, which the next checkout then deletes.
    git("add", "risa.json", "related.sh", "vitest.config.mjs", "src/x.mjs");
    git("commit", "-qm", "slice 3");
    // Slice 10 is in the plan with no Check field.
    git("branch", "-f", "part/t/10", "part/t/3");
    for (const branch of ["part/t/3", "part/t/10"]) {
      const r = on(branch, ["slice", base, "0"]);
      expect(r.status, r.err).toBe(0);
      expect(r.affected).toContain("src/x.mjs");
      expect(r.affected).not.toContain("vitest.config.mjs");
    }
  });

  it("--steps prints static,unit for it", () => {
    expect(on("part/t/4", ["--steps", "slice", base, "0"]).steps).toEqual(["static", "unit"]);
    // a quick check there is the slice check, never the hook's whole suite (RISA-4520)
    expect(on("part/t/4", ["--steps", "quick", base, "0"]).steps).toEqual(["static", "unit"]);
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

describe("a failing typecheck fails the quick check with its code (RISA-1601)", () => {
  // A sample repo whose commands.typecheck prints "typecheck failed" and exits 3
  // (TC_EXIT moves it), and whose check hook runs that typecheck first; on a prd
  // branch with a fix since its trunk, so a quick check with affectedTests set
  // runs the static step (no staticCheck: the typecheck). Without affectedTests the
  // hook runs it: check-run.test.mjs's RISA-1601 cases, through the front door.
  let tc, base;
  const git = (...a) => runShort("git", ["-C", tc, ...a], { encoding: "utf8" });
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
    stubVitest(tc);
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
