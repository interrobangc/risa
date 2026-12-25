// check-hook.sh on the files a slice's Check field names: run with the changed files' affected
// tests, quarantined, holding no test, not in the commit, or moved by the slice. The cases of
// a group run concurrently, each on its own copy of the group's sample repo (RISA-4616).
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { sameTest } from "./checks/moved-only.ts";
import { sampleData } from "./sample-project/repo.mjs";
import { makeTemplate, named, packRepo, useHookCases } from "./test-support/check-hook-fixture.ts";
import { runShort } from "./test-support/test-temp.mjs";

const { root, lane, warm } = useHookCases("check-hook.sh");

/** @typedef {{ onTestFinished: (fn: () => void) => void }} Context */
/** @typedef {Record<string, string>} Env */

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

/**
 * A `node` for the case's PATH that stands in for `backlog plans pull` alone, writing the plan as it was before
 * AMEND made its copy the older one (slice 7's Check file absent). Its folder is under AT.
 */
const stalePlan = (/** @type {string} */ at) => {
  const bin = join(at, "stale-bin");
  const stored = join(at, "stored-plan.md");
  mkdirSync(bin, { recursive: true });
  const amend = (/** @type {string} */ repo) => {
    const plan = join(repo, "work/plans/t-plan.md");
    const text = readFileSync(plan, "utf8");
    writeFileSync(stored, text);
    writeFileSync(plan, text.replace("Check: src/other.test.mjs", "Check: src/gone.test.mjs"));
    writeFileSync(
      join(bin, "node"),
      `#!/bin/sh\ncase "$*" in *"backlog-front.ts plans pull t "*) cp "${stored}" "${plan}" ;; *) exec "${process.execPath}" "$@" ;; esac\n`,
      { mode: 0o755 },
    );
  };
  return { bin, amend };
};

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
    "**Build (SAM-10):** rewrite q's test.\n\n" +
    [11, 12]
      .map(
        (n) =>
          `## Slice ${n}: moves a quarantined test file\n\nStack: no · Reads: a · Tests: unit · Check: src/deep/q.test.mjs\n\n` +
          "**Build (SAM-11):** move the test.\n\n",
      )
      .join("");
  // The template the cases copy, in a folder of its own.
  const at = join(root, "quarantine");
  const q = join(at, "repo");
  let base;
  const git = (...a) => runShort("git", ["-C", q, ...a], { encoding: "utf8" });
  beforeAll(() => {
    const test = "// a test\n";
    makeTemplate(q, {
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
        "src/q.test.mjs": 'import { q } from "./q.mjs";\n// it reads q and says what it got\nq();\n',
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
    // Slices 11 and 12 move the quarantined test into a folder; 12 changes it too.
    for (const n of [11, 12]) {
      git("checkout", "-q", "-B", `part/t/${n}`, base);
      mkdirSync(join(q, "src/deep"), { recursive: true });
      git("mv", "src/q.test.mjs", "src/deep/q.test.mjs");
      const moved = join(q, "src/deep/q.test.mjs");
      const text = readFileSync(moved, "utf8").replace(/(["'])\.\//g, "$1../");
      writeFileSync(moved, n === 12 ? `${text}\n// steadier\n` : text);
      writeFileSync(join(q, "work/quarantine.txt"), "src/deep/q.test.mjs\twaits\tSAM-1\n");
      git("commit", "-qam", `slice ${n}`);
    }
    packRepo(q);
    warm(at, ["slice", base, "0"], { branch: "part/t/7" });
  });
  // Slice N's check in the case's own copy, which CHANGE edits first.
  const on = (
    /** @type {Context} */ context,
    /** @type {number} */ n,
    /** @type {Env} */ extra = {},
    /** @type {(repo: string) => void} */ change = () => {},
  ) => {
    const l = lane(context, at);
    change(l.repo);
    return l.on(`part/t/${n}`, ["slice", base, "0"], extra);
  };

  it.concurrent("runs the Check file and the changed module's own test in one unit step", async (context) => {
    const r = await on(context, 7);
    expect(r.status, r.err).toBe(0);
    expect(r.testFile).toBeNull();
    expect(r.tested).toEqual(["src/other.test.mjs", "src/m.test.mjs"]);
    expect(r.times).toEqual([expect.stringMatching(/^\d+ static$/), expect.stringMatching(/^\d+ unit$/)]);
  });

  // RISA-4465: the orchestrator amended the store's plan after this copy was pulled. The pull is a stub's.
  it.concurrent(
    "pulls an older plan copy whose Check file isn't there, and runs the amended one",
    async (context) => {
      const { bin, amend } = stalePlan(at);
      const r = await on(context, 7, { PATH: `${bin}:${process.env.PATH}` }, amend);
      expect(r.status, r.err).toBe(0);
      expect(r.tested).toEqual(["src/other.test.mjs", "src/m.test.mjs"]);
    },
  );

  it.concurrent(
    "fails the quick check when the changed module's own test fails, though the Check file passes",
    async (context) => {
      const r = await on(context, 7, { STUB_FAILING: "src/m.test.mjs" });
      expect(r.status).toBe(1);
      expect(r.step).toBe("unit");
      expect(r.failed).toEqual(["sh stub-tests.sh"]);
    },
  );

  it.concurrent(
    "runs a quarantined test the Check field names, and fails on its failure",
    async (context) => {
      const r = await on(context, 8, { STUB_FAILING: "src/q.test.mjs" });
      expect(r.status).toBe(1);
      expect(r.tested).toContain("src/q.test.mjs");
    },
  );

  it.concurrent(
    "leaves a Check file's quarantined test skipped, with a line, when the slice neither names its id nor changes it",
    async (context) => {
      const r = await on(context, 9, { STUB_FAILING: "src/q.test.mjs" });
      expect(r.status, r.err).toBe(0);
      expect(r.skipped).toContain("src/q.test.mjs");
      expect(r.tested).not.toContain("src/q.test.mjs");
      const told = r.out.split("\n").filter((l) => !/^(ran|skipped|test file):/.test(l));
      expect(told.filter((l) => named(l).includes("src/q.test.mjs") && l.includes("SAM-1"))).toHaveLength(1);
    },
  );

  it.concurrent(
    "runs a Check file's quarantined test when the slice changes that test file",
    async (context) => {
      const r = await on(context, 10, { STUB_FAILING: "src/q.test.mjs" });
      expect(r.status).toBe(1);
      expect(r.tested).toContain("src/q.test.mjs");
    },
  );

  it.concurrent("leaves a quarantined test the slice only moves skipped (RISA-3206)", async (context) => {
    const moved = "src/deep/q.test.mjs";
    const only = await on(context, 11, { STUB_FAILING: moved });
    expect(only.status, only.err).toBe(0);
    expect(only.skipped).toContain(moved);
  });

  it.concurrent("runs a quarantined test the slice moves and changes (RISA-3206)", async (context) => {
    const moved = "src/deep/q.test.mjs";
    const changed = await on(context, 12, { STUB_FAILING: moved });
    expect(changed.status).toBe(1);
    expect(changed.tested).toContain(moved);
  });

  it.concurrent(
    "runs a Check file's quarantined test, with a line, when the slice's Build can't be read",
    async (context) => {
      // The copy's slice-fields.ts fails --get build and passes the rest to the real one.
      const r = await on(context, 9, { STUB_FAILING: "src/q.test.mjs" }, (repo) => {
        const wrapper = join(repo, "loops/planning/slice-fields.ts");
        writeFileSync(join(repo, "loops/planning/slice-fields-real.ts"), readFileSync(wrapper, "utf8"));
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
      });
      expect(r.status).toBe(1);
      expect(r.tested).toContain("src/q.test.mjs");
      expect(r.out.split("\n").filter((l) => l.includes("--get build"))).toHaveLength(1);
    },
  );

  it.concurrent("leaves a quarantined test the Check field doesn't name skipped", async (context) => {
    const r = await on(context, 8, { STUB_FAILING: "src/p.test.mjs" });
    expect(r.status, r.err).toBe(0);
    expect(r.skipped).toEqual(["src/p.test.mjs"]);
    expect(r.tested).not.toContain("src/p.test.mjs");
  });

  it.concurrent(
    "runs only the Check file, its quarantined tests too, with affectedTests unset",
    async (context) => {
      const r = await on(context, 8, { STUB_FAILING: "src/q.test.mjs,src/p.test.mjs" }, (repo) => {
        const cfg = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
        const { affectedTests: _a, ...commands } = cfg.commands;
        writeFileSync(
          join(repo, "risa.json"),
          JSON.stringify({ ...cfg, commands: { ...commands, testFile: "sh stub-tests.sh" } }),
        );
      });
      expect(r.status).toBe(1);
      expect(r.tested).toEqual(["src/q.test.mjs"]);
      expect(r.skipped).toEqual([]);
      expect(r.failed).toEqual(["src/q.test.mjs"]);
    },
  );
});

// RISA-1856: with commands.affectedTests and no testFile, a check with no Check field
// (a slice's, or a prd branch's quick check) skipped every quarantined test, a fix's too.
describe("the quarantined tests of a check with no Check field, with no testFile (RISA-1856)", () => {
  const PLAN =
    "# T plan\n\n## Slice 1: rewrites q's test\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "**Build (SAM-10):** rewrite q's test.\n\n" +
    "## Slice 2: changes p\n\nStack: no · Reads: a · Tests: unit\n\n**Build (SAM-11):** change p.\n";
  const at = join(root, "affected-quarantine");
  const dir = join(at, "repo");
  let base;
  const git = (/** @type {string[]} */ ...a) => runShort("git", ["-C", dir, ...a], { encoding: "utf8" });
  /** FILE changed and committed in REPO, by its GIT. */
  const change = (
    /** @type {string} */ file,
    /** @type {string} */ repo = dir,
    /** @type {(...a: string[]) => unknown} */ run = git,
  ) => {
    writeFileSync(join(repo, file), "export const changed = 2;\n");
    run("commit", "-qam", `change ${file}`);
  };
  beforeAll(() => {
    const test = "// a test\n";
    makeTemplate(dir, {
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
    packRepo(dir);
  });
  const told = (/** @type {string} */ out) =>
    out.split("\n").filter((l) => !/^(ran|skipped):/.test(l) && named(l).includes("src/q.test.mjs"));

  it.concurrent(
    "runs a quarantined test file the slice changes, and says the slice is its fix",
    async (context) => {
      const r = await lane(context, at).on("part/t/1", ["slice", base, "0"]);
      expect(r.status, r.err).toBe(0);
      expect(r.tested).toEqual(["src/q.test.mjs"]);
      expect(r.skipped).toEqual([]);
      expect(told(r.out)).toHaveLength(1);
    },
  );

  it.concurrent("fails on the failure of a quarantined test file the slice changes", async (context) => {
    const r = await lane(context, at).on("part/t/1", ["slice", base, "0"], {
      STUB_FAILING: "src/q.test.mjs",
    });
    expect(r.status).toBe(1);
    expect(r.failed).toEqual(["sh stub-tests.sh"]);
  });

  it.concurrent(
    "keeps a changed module's quarantined test skipped when the slice neither changes nor names it",
    async (context) => {
      const r = await lane(context, at).on("part/t/2", ["slice", base, "0"], {
        STUB_FAILING: "src/p.test.mjs",
      });
      expect(r.status, r.err).toBe(0);
      expect(r.skipped).toEqual(["src/p.test.mjs"]);
      expect(r.tested).toEqual([]);
    },
  );

  it.concurrent(
    "on a prd branch's quick check, runs a quarantined test file changed since its last merge",
    async (context) => {
      const { repo, git: run, on } = lane(context, at);
      run("checkout", "-q", "-B", "topic/a", base);
      change("src/q.test.mjs", repo, run);
      const r = await on("topic/a", ["quick", base, "0"], { STUB_FAILING: "src/q.test.mjs" });
      expect(r.status).toBe(1);
      expect(r.tested).toEqual(["src/q.test.mjs"]);
    },
  );

  it.concurrent(
    "on a prd branch's quick check, keeps skipped a quarantined test file changed before its last merge, a module after it",
    async (context) => {
      const { repo, git: run, on } = lane(context, at);
      run("checkout", "-q", "-B", "topic/b", base);
      run("merge", "-q", "--no-ff", "-m", "merge part/t/1", "part/t/1");
      change("src/q.mjs", repo, run);
      const r = await on("topic/b", ["quick", base, "0"], { STUB_FAILING: "src/q.test.mjs" });
      expect(r.status, r.err).toBe(0);
      expect(r.skipped).toEqual(["src/q.test.mjs"]);
      expect(r.tested).toEqual([]);
    },
  );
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
  const at = join(root, "testless");
  const dir = join(at, "repo");
  beforeAll(() => {
    makeTemplate(dir, {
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
    packRepo(dir);
    rmSync(join(dir, "node_modules"), { recursive: true, force: true });
    symlinkSync(join(import.meta.dirname, "..", "node_modules"), join(dir, "node_modules"));
  });
  // Slice N's check with COMMANDS, in a lane of this group: CHANGE is the slice's own commit.
  const onSlice = (
    /** @type {ReturnType<typeof lane>} */ { repo, git, on },
    /** @type {number} */ n,
    /** @type {Record<string, string>} */ commands,
    /** @type {() => void} */ change = () => {},
  ) => {
    const cfg = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
    cfg.commands = { ...cfg.commands, staticCheck: "true", testFile, affectedTests: undefined, ...commands };
    writeFileSync(join(repo, "risa.json"), JSON.stringify(cfg));
    git("checkout", "-q", "-B", `part/t/${n}`);
    const base = git("rev-parse", "HEAD");
    change();
    return on(`part/t/${n}`, ["slice", base, "0"], { PATH: `${bin}:${process.env.PATH}` });
  };
  const PATHS = [
    ["testFile", {}],
    ["affectedTests", { affectedTests: "vitest related --run" }],
  ];

  it.concurrent.for(PATHS)(
    "through %s, fails naming the empty and the unincluded file, and runs none",
    async ([_, commands], context) => {
      const r = await onSlice(lane(context, at), 4, commands);
      expect(r.status).toBe(1);
      expect(named(r.err)).toEqual(["loops/dump.test.mjs", "other/stray.test.mjs"]);
      expect(r.failed).toEqual(["loops/dump.test.mjs", "other/stray.test.mjs"]);
      expect(r.ran).toEqual([]);
    },
  );

  it.concurrent.for(PATHS)(
    "through %s, passes a running test beside a file of skipped tests",
    async ([_, commands], context) => {
      const r = await onSlice(lane(context, at), 3, commands);
      expect(r.status, r.err).toBe(0);
      expect(r.ran).toEqual(["runs"]);
    },
  );

  it.concurrent("leaves a file that fails to load to the run", async (context) => {
    const l = lane(context, at);
    writeFileSync(join(l.repo, "loops/broken.test.mjs"), 'import "./nowhere.mjs";\n');
    l.git("add", "loops/broken.test.mjs");
    l.git("commit", "-qm", "broken");
    const r = await onSlice(l, 5, {});
    expect(r.status).toBe(1);
    expect(r.step).toBe("unit");
  });

  it.concurrent(
    "fails naming each Check file the commit doesn't hold, and runs none (RISA-3170, RISA-3582)",
    async (context) => {
      const l = lane(context, at);
      writeFileSync(join(l.repo, "loops/loose.test.mjs"), `${IT}it("loose", () => {});\n`);
      mkdirSync(join(l.repo, "build"), { recursive: true });
      writeFileSync(join(l.repo, "build/gen.test.mjs"), `${IT}it("gen", () => {});\n`);
      writeFileSync(join(l.repo, ".gitignore"), "build/\n");
      const r = await onSlice(l, 6, {});
      expect(r.status).toBe(1);
      const want = ["loops/loose.test.mjs", "build/gen.test.mjs", "loops/never.test.mjs"];
      expect(named(r.err)).toEqual(want);
      expect(r.failed).toEqual(want);
      expect(r.ran).toEqual([]);
    },
  );

  // A runner of its own (not Vitest, which no_test_run asks about the deleted file too).
  it.concurrent("passes a Check file the slice deletes beside a committed one", async (context) => {
    const l = lane(context, at);
    writeFileSync(join(l.repo, "loops/gone.test.mjs"), `${IT}it("gone", () => {});\n`);
    l.git("add", "loops/gone.test.mjs");
    l.git("commit", "-qm", "gone");
    const r = await onSlice(l, 7, { testFile: "true" }, () => {
      l.git("rm", "-q", "loops/gone.test.mjs");
      l.git("commit", "-qm", "drop gone");
    });
    expect(r.status, r.err).toBe(0);
    expect(r.failed).toEqual([]);
  });

  // RISA-4280: a config whose top-level await never settles makes Vitest exit 0, printing
  // nothing; the check had passed it with no test run.
  it.concurrent(
    "fails naming the Check file when the Vitest config never finishes loading",
    async (context) => {
      const l = lane(context, at);
      const r = await onSlice(l, 8, {}, () => {
        const config = join(l.repo, "vitest.config.mjs");
        writeFileSync(config, `await new Promise(() => {});\n${readFileSync(config, "utf8")}`);
        l.git("commit", "-qam", "hang");
      });
      expect(r.status).toBe(1);
      expect(r.failed).toEqual(["loops/runs.test.mjs"]);
      expect(r.ran).toEqual([]);
    },
  );
});

// RISA-3661: a fix that `git mv`s the Check test left the plan naming the old path, and
// the check ran a file that was gone. An absent entry the slice's diff renames is followed.
describe("a Check test the slice moved (RISA-3661)", () => {
  const PLAN =
    "# T plan\n\n## Slice 11: moves its test\n\nStack: no · Reads: a · Tests: unit · Check: old/a.test.mjs\n\n" +
    "## Slice 12: a test not yet written\n\nStack: no · Reads: a · Tests: unit · Check: old/never.test.mjs\n";
  const at = join(root, "moved");
  const dir = join(at, "repo");
  let base;
  const git = (/** @type {string[]} */ ...a) => runShort("git", ["-C", dir, ...a], { encoding: "utf8" });
  beforeAll(() => {
    makeTemplate(dir, {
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
    packRepo(dir);
  });

  it.concurrent("runs and counts the moved test at its new path, naming both", async (context) => {
    const { dir: box, on } = lane(context, at);
    const r = await on("part/t/11", ["slice", base, "0"]);
    expect(r.status, r.err).toBe(0);
    expect(r.testFile).toEqual(["new/a.test.mjs"]);
    expect(named(r.err)).toEqual(["old/a.test.mjs", "new/a.test.mjs"]);
    const listed = join(box, "files-list");
    const counted = await on("part/t/11", ["--files", "slice", base, "0"], { RISA_CHECK_FILES_LIST: listed });
    expect(counted.count).toBe(1);
    expect(readFileSync(listed, "utf8").trim()).toBe("new/a.test.mjs");
  });

  it.concurrent("counts an absent Check test the diff doesn't rename as the one named", async (context) => {
    const { dir: box, on } = lane(context, at);
    const listed = join(box, "files-list");
    const r = await on("part/t/12", ["--files", "slice", base, "0"], { RISA_CHECK_FILES_LIST: listed });
    expect(r.count).toBe(1);
    expect(readFileSync(listed, "utf8").trim()).toBe("old/never.test.mjs");
  });
});

describe("a test file only moved (checks/moved-only.ts)", () => {
  const was = { file: "src/q.test.mjs", text: 'import { q } from "./q.mjs";\nq("a");\n' };
  const now = (/** @type {string} */ text) => ({ file: "src/deep/q.test.mjs", text });
  /** @type {Map<string, string>} */
  const none = new Map();

  it("is one test when its paths reach the same files, one moved beside it included (RISA-3206)", () => {
    expect(sameTest(was, now(was.text.replace("./q.mjs", "../q.mjs")), none)).toBe(true);
    expect(sameTest(was, now(was.text), new Map([["src/q.mjs", "src/deep/q.mjs"]]))).toBe(true);
  });

  it("is another when a path reaches another file, the text changed, or it reads its own place", () => {
    expect(sameTest(was, now(was.text), none)).toBe(false);
    expect(sameTest(was, now(was.text.replace("./q.mjs", "../other/q.mjs")), none)).toBe(false);
    expect(sameTest(was, now('import { q } from "../q.mjs";\nq("b");\n'), none)).toBe(false);
    for (const own of [
      'const f = join(import.meta.dirname, "data");\n',
      'const f = join(dirname(fileURLToPath(import.meta.url)), "data");\n',
      'const f = new URL("data", import.meta.url);\n',
    ])
      expect(sameTest({ ...was, text: own }, now(own), none), own).toBe(false);
    const url = (/** @type {string} */ to) => `const f = new URL("${to}", import.meta.url);\n`;
    expect(sameTest({ ...was, text: url("./data") }, now(url("../data")), none)).toBe(true);
  });

  it("reads only the paths its folder resolves: any other string is text (RISA-5368)", () => {
    const run = (/** @type {string} */ to) => `run("node", ["${to}"]);\n`;
    expect(sameTest({ ...was, text: run("./tool.mjs") }, now(run("./tool.mjs")), none)).toBe(true);
    expect(sameTest({ ...was, text: run("./tool.mjs") }, now(run("../tool.mjs")), none)).toBe(false);
    for (const call of [
      "vi.mock(PATH)",
      "await import(PATH)",
      "require(PATH)",
      "require.resolve(PATH)",
      "import.meta.resolve(PATH)",
      "import PATH",
      "vi.importActual<typeof X>(PATH)",
    ]) {
      // prettier-ignore
      const text = (/** @type {string} */ to) => `${call.replace("PATH", `"${to}"`)};\n`;
      expect(sameTest({ ...was, text: text("./q.mjs") }, now(text("../q.mjs")), none), call).toBe(true);
    }
  });
});
