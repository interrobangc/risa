// check-hook.sh on the files a slice's Check field names: run with the changed files' affected
// tests, quarantined, holding no test, not in the commit, or moved by the slice.
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { sampleData } from "./sample-project/repo.mjs";
import { hookBox, makeRepo, named } from "./test-support/check-hook-fixture.ts";
import { runShort } from "./test-support/test-temp.mjs";

const { hook, root } = hookBox("check-hook.sh");

// The affectedTests stub, standing in for vitest related and the quarantine setup: a
// module's test is its .test.mjs beside it; a test file the list names is skipped
// unless RISA_QUARANTINE_RUN names it; a test run in $STUB_FAILING fails.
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

describe("a slice's Check files and its changed files' affected tests, and its quarantined tests (RISA-1404, RISA-1409, RISA-3054)", () => {
  // A sample repo setting commands.testFile and affectedTests and a quarantine list.
  // The affectedTests stub is TESTS, above.
  const PLAN =
    "# T plan\n\n## Slice 7: names another test\n\nStack: no · Reads: a · Tests: unit · Check: src/other.test.mjs\n\n" +
    "## Slice 8: names a quarantined test\n\nStack: no · Reads: a · Tests: unit · Check: src/q.test.mjs\n\n" +
    "**Build (SAM-9):** fix q's flake (SAM-1).\n\n**Acceptance criteria:** SAM-2 is not this slice's.\n\n" +
    "## Slice 9: checks with a quarantined test it doesn't fix\n\nStack: no · Reads: a · Tests: unit · Check: src/q.test.mjs\n\n" +
    "**Build (SAM-9):** change p (SAM-12).\n\n" +
    "## Slice 10: changes a quarantined test file\n\nStack: no · Reads: a · Tests: unit · Check: src/q.test.mjs\n\n" +
    "**Build (SAM-10):** rewrite q's test.\n";
  let q, base;
  const git = (...a) => runShort("git", ["-C", q, ...a], { encoding: "utf8" });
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
    // The fixture's slice-fields.ts fails --get build and passes the rest to the real one.
    const real = join(q, "loops/prompts/slice-fields-real.ts");
    const wrapper = join(q, "loops/prompts/slice-fields.ts");
    const text = readFileSync(wrapper, "utf8");
    writeFileSync(real, text);
    writeFileSync(
      wrapper,
      [
        'import { spawnSync } from "node:child_process";',
        'export * from "./slice-fields-real.ts";',
        "const args = process.argv.slice(2);",
        'if (process.argv[1]?.endsWith("/slice-fields.ts")) {',
        '  if (args.includes("build")) process.exit(1);',
        '  const r = spawnSync(process.execPath, [new URL("./slice-fields-real.ts", import.meta.url).pathname, ...args], { stdio: "inherit" });',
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

// RISA-1856: with commands.affectedTests and no testFile, a check with no Check field
// (a slice's, or a prd branch's quick check) skipped every quarantined test, a fix's too.
describe("the quarantined tests of a check with no Check field, with no testFile (RISA-1856)", () => {
  const PLAN =
    "# T plan\n\n## Slice 1: rewrites q's test\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "**Build (SAM-10):** rewrite q's test.\n\n" +
    "## Slice 2: changes p\n\nStack: no · Reads: a · Tests: unit\n\n**Build (SAM-11):** change p.\n";
  let dir, base;
  const git = (/** @type {string[]} */ ...a) => runShort("git", ["-C", dir, ...a], { encoding: "utf8" });
  const change = (/** @type {string} */ file) => {
    writeFileSync(join(dir, file), "export const changed = 2;\n");
    git("commit", "-qam", `change ${file}`);
  };
  beforeAll(() => {
    dir = join(root, "affected-quarantine");
    const test = "// a test\n";
    makeRepo(dir, {
      files: {
        ...sampleData(),
        "work/plans/t-plan.md": PLAN,
        "work/quarantine.txt": "src/q.test.mjs\tq breaks\tSAM-1\nsrc/p.test.mjs\tp breaks\tSAM-2\n",
        "stub-tests.sh": TESTS,
        "src/p.mjs": "export const p = 1;\n",
        "src/q.mjs": "export const q = 1;\n",
        "src/p.test.mjs": test,
        "src/q.test.mjs": test,
      },
    });
    const cfg = JSON.parse(readFileSync(join(dir, "risa.json"), "utf8"));
    const { testFile: _t, ...commands } = cfg.commands;
    cfg.commands = { ...commands, staticCheck: "true", affectedTests: "sh stub-tests.sh" };
    cfg.paths.quarantine = "work/quarantine.txt";
    writeFileSync(join(dir, "risa.json"), JSON.stringify(cfg));
    git("add", "-A");
    git("commit", "-qm", "config");
    base = git("rev-parse", "HEAD").stdout.trim();
    git("checkout", "-q", "-B", "part/t/1", base);
    change("src/q.test.mjs");
    git("checkout", "-q", "-B", "part/t/2", base);
    change("src/p.mjs");
  });
  const on = (/** @type {string} */ branch, /** @type {string} */ mode, extra = {}) => {
    git("checkout", "-q", branch);
    return hook([mode, base, "0"], extra, dir, dir);
  };
  const told = (/** @type {string} */ out) =>
    out.split("\n").filter((l) => !/^(ran|skipped):/.test(l) && named(l).includes("src/q.test.mjs"));

  it("runs a quarantined test file the slice changes, says the slice is its fix, and fails on its failure", () => {
    const r = on("part/t/1", "slice");
    expect(r.status, r.err).toBe(0);
    expect(r.tested).toEqual(["src/q.test.mjs"]);
    expect(r.skipped).toEqual([]);
    expect(told(r.out)).toHaveLength(1);
    const failing = on("part/t/1", "slice", { STUB_FAILING: "src/q.test.mjs" });
    expect(failing.status).toBe(1);
    expect(failing.failed).toEqual(["sh stub-tests.sh"]);
  });

  it("keeps a changed module's quarantined test skipped when the slice neither changes nor names it", () => {
    const r = on("part/t/2", "slice", { STUB_FAILING: "src/p.test.mjs" });
    expect(r.status, r.err).toBe(0);
    expect(r.skipped).toEqual(["src/p.test.mjs"]);
    expect(r.tested).toEqual([]);
  });

  it("on a prd branch's quick check, runs a quarantined test file changed since its last merge, and no other", () => {
    git("checkout", "-q", "-B", "topic/a", base);
    change("src/q.test.mjs");
    const r = on("topic/a", "quick", { STUB_FAILING: "src/q.test.mjs" });
    expect(r.status).toBe(1);
    expect(r.tested).toEqual(["src/q.test.mjs"]);
    // the test file changed before the last merge, a module after it: the test stays skipped
    git("checkout", "-q", "-B", "topic/b", base);
    git("merge", "-q", "--no-ff", "-m", "merge part/t/1", "part/t/1");
    change("src/q.mjs");
    const later = on("topic/b", "quick", { STUB_FAILING: "src/q.test.mjs" });
    expect(later.status, later.err).toBe(0);
    expect(later.skipped).toEqual(["src/q.test.mjs"]);
    expect(later.tested).toEqual([]);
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
    slice(7, "loops/runs.test.mjs, loops/gone.test.mjs") +
    slice(8, "loops/runs.test.mjs");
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
    runShort("git", ["-C", dir, ...args], { encoding: "utf8" });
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

  // RISA-4280: a config whose top-level await never settles makes Vitest exit 0, printing
  // nothing; the check had passed it with no test run.
  it("fails naming the Check file when the Vitest config never finishes loading", () => {
    const r = onSlice(8, {}, () => {
      const config = join(dir, "vitest.config.mjs");
      writeFileSync(config, `await new Promise(() => {});\n${readFileSync(config, "utf8")}`);
      git("commit", "-qam", "hang");
    });
    expect(r.status).toBe(1);
    expect(r.failed).toEqual(["loops/runs.test.mjs"]);
    expect(r.ran).toEqual([]);
  });
});

// RISA-3661: a fix that `git mv`s the Check test left the plan naming the old path, and
// the check ran a file that was gone. An absent entry the slice's diff renames is followed.
describe("a Check test the slice moved (RISA-3661)", () => {
  const PLAN =
    "# T plan\n\n## Slice 11: moves its test\n\nStack: no · Reads: a · Tests: unit · Check: old/a.test.mjs\n\n" +
    "## Slice 12: a test not yet written\n\nStack: no · Reads: a · Tests: unit · Check: old/never.test.mjs\n";
  let dir, base;
  const git = (/** @type {string[]} */ ...a) => runShort("git", ["-C", dir, ...a], { encoding: "utf8" });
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
