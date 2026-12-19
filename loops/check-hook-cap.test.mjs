// check-hook.sh's cap on the affected tests (RISA_AFFECTED_CAP): what a check past it keeps,
// fills and names as left to CI. The cases run concurrently, each on its own copy of the sample
// repo built once (RISA-3954): a case is one hook run, about 11 node and 27 git starts, 12 s
// alone at a load of 15 on 8 cores and up to twice that beside the file's others (RISA-4604).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { sampleData } from "./sample-project/repo.mjs";
import { hookAt, makeTemplate, named, packRepo, useHookCases } from "./test-support/check-hook-fixture.ts";
import { removeTemp, runShort, tempDir } from "./test-support/test-temp.mjs";

const { root, lane: copyOf, warm } = useHookCases("check-hook.sh");

/** @typedef {{ onTestFinished: (fn: () => void) => void }} Context */

describe.concurrent("a slice check narrows affected tests past the cap (RISA-1464)", () => {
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
    "## Slice 10: a widely imported module\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 11: a shared test-support module\n\nStack: no · Reads: a · Tests: unit · Check: src/c.test.mjs\n\n" +
    "## Slice 12: a Check file, the durations moved\n\nStack: no · Reads: a · Tests: unit · Check: src/c.test.mjs\n\n" +
    "## Slice 13: many changed tests\n\nStack: no · Reads: a · Tests: unit · Check: src/c.test.mjs\n";
  const STUB_RELATED = [
    "#!/bin/sh",
    'if [ "$2" = list ] && [ "$4" != --changed ]; then shift 2; for f; do echo "[tools:unit] $f > a test"; done; exit 0; fi',
    'if [ "$2" = list ]; then echo "$STUB_LIST" | tr , "\\n" | sed "s/^/[tools:unit] /"; exit 0; fi',
    "shift 3",
    'echo "affected: $*"',
    "",
  ].join("\n");
  const LIST = "src/hub.test.mjs,src/user.test.mjs,src/far.test.mjs,src/new.test.mjs,src/z.test.mjs";
  const SHARED = Array.from({ length: 8 }, (_, i) => `src/s${i}.test.mjs`);
  // The template the cases copy; `cap` in each case is its own copy's.
  let cap, base;
  const git = (...a) => runShort("git", ["-C", cap, ...a], { encoding: "utf8" });
  beforeAll(() => {
    cap = join(root, "cap");
    makeTemplate(cap, {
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
        // RISA-3835: eight tests import a shared test-support module.
        "loops/test-support/shared.mjs": "export const shared = 1;\n",
        ...Object.fromEntries(
          SHARED.map((f) => [f, 'import { shared } from "../loops/test-support/shared.mjs";\n']),
        ),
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
    // RISA-3835: slice 11 changes the shared test-support module and adds a test.
    git("checkout", "-q", "-B", "part/t/11", base);
    writeFileSync(join(cap, "loops/test-support/shared.mjs"), "export const shared = 2;\n");
    writeFileSync(join(cap, "src/new.test.mjs"), "// a new test\n");
    git("add", "-A");
    git("commit", "-qm", "part/t/11");
    // RISA-3856: slice 12 is slice 3 with durations putting z (far from the change) at 100 s
    // and hub (a direct importer) at 1 s, the rest at the median.
    git("checkout", "-q", "-B", "part/t/12", "part/t/3");
    const six = ["c", "new", "able", "cheap", "deep", "direct"].map((n) => [`src/${n}.test.mjs`, 6]);
    writeFileSync(
      join(cap, "ci/test-times.json"),
      JSON.stringify({
        files: {
          ...Object.fromEntries(six),
          "src/z.test.mjs": 100,
          "src/user.test.mjs": 100,
          "src/far.test.mjs": 100,
          "src/hub.test.mjs": 1,
        },
      }),
    );
    git("commit", "-qam", "part/t/12");
    // RISA-3535: slice 13 changes five tests, four only in an import's path.
    git("checkout", "-q", "-B", "part/t/13", base);
    for (const n of ["hub", "cheap", "deep", "direct", "able"]) {
      const file = join(cap, `src/${n}.test.mjs`);
      const moved = readFileSync(file, "utf8").replace("./", "../src/");
      writeFileSync(file, n === "able" ? `${moved}export const more = core;\n` : moved);
    }
    git("commit", "-qam", "part/t/13");
    packRepo(cap);
    // Slice 9 places a near test under the cap, so the run starts every helper the cases do.
    warm(root, ["slice", base, "0"], { name: "cap", branch: "part/t/9", env: near("2", "12") });
  });
  // A case's own copy of the template (`dir`, its repo at `cap`, the hook's `state`), removed when
  // it ends, and `on`, which runs the hook in it on BRANCH.
  const lane = (/** @type {Context} */ context) => {
    const { dir, repo, state, hookAsync } = copyOf(context, root, "cap");
    const on = (
      /** @type {string} */ branch,
      /** @type {string[]} */ args,
      /** @type {Record<string, string>} */ extra = {},
    ) => {
      runShort("git", ["-C", repo, "checkout", "-q", branch]);
      return hookAsync(args, { STUB_LIST: LIST, ...extra }, repo, repo, context.onTestFinished);
    };
    return { dir, cap: repo, state, on };
  };
  // One hook run of BRANCH at CAP (the default, 40, with none): the files it gives the affected
  // tests and the capped mark `check` records as `--capped`, which land won't read (RISA-2174).
  // A case runs the hook once, a run being 2 s and more on a busy machine (RISA-3773); which
  // importers and which nearest tests a check keeps are importer-tests.ts's and
  // checks/fill-tests.ts's rules, tested beside them.
  const capped = async (
    /** @type {Context} */ context,
    /** @type {string} */ branch,
    /** @type {string | undefined} */ max = undefined,
  ) => {
    const { dir, on } = lane(context);
    const mark = join(dir, "capped");
    const r = await on(branch, ["slice", base, "0"], {
      RISA_CHECK_CAPPED: mark,
      ...(max ? { RISA_AFFECTED_CAP: max } : {}),
    });
    expect(r.status, r.err).toBe(0);
    return { affected: r.affected, capped: existsSync(mark) };
  };
  const FULL = ["src/hub.mjs", "src/new.test.mjs"];

  it("runs only the changed tests and the direct importers' tests over the cap, and marks the run capped", async (context) => {
    const files = ["src/new.test.mjs", "src/hub.test.mjs", "src/user.test.mjs"];
    expect(await capped(context, "part/t/4", "3")).toEqual({ affected: files, capped: true });
  });

  it("runs the full list at the cap, and leaves no mark", async (context) => {
    expect(await capped(context, "part/t/4", "5")).toEqual({ affected: FULL, capped: false });
  });

  it("drops the direct importers' tests when they alone pass the cap, the Check files staying (RISA-1576)", async (context) => {
    const files = ["src/c.test.mjs", "src/new.test.mjs"];
    expect(await capped(context, "part/t/3", "1")).toEqual({ affected: files, capped: true });
  });

  it("keeps the importers of a less imported module, dropping a widely imported one's (RISA-2433)", async (context) => {
    expect((await capped(context, "part/t/8", "1")).affected).toEqual([
      "src/new.test.mjs",
      "src/far.test.mjs",
    ]);
  });

  // The affected tests a run names as left to CI: those of `list` its own lines hold.
  const leaves = (/** @type {string} */ out, /** @type {string} */ list) => {
    const lines = out.split("\n").filter((l) => !l.startsWith("affected:"));
    const told = named(lines.join("\n"));
    return list.split(",").filter((f) => told.includes(f));
  };
  // The tests a passing slice check shows as left to CI (check-run.sh prints the state's notes).
  const noted = (/** @type {string} */ state, /** @type {string} */ list) =>
    leaves(readFileSync(join(state, "notes"), "utf8"), list);

  // Slice 9's affected tests, and its environment at the cap MAX and the importer bound BOUND.
  const [ABLE, CHEAP, DEEP, DIRECT, Z] = ["able", "cheap", "deep", "direct", "z"].map(
    (n) => `src/${n}.test.mjs`,
  );
  const NEAR = [ABLE, CHEAP, DEEP, DIRECT, Z].join(",");
  const near = (/** @type {string} */ max, /** @type {string} */ bound) => ({
    STUB_LIST: NEAR,
    RISA_AFFECTED_CAP: max,
    RISA_IMPORTER_BOUND: bound,
  });

  // A place is left under the cap in each: the first fills it and no more, and the second leaves
  // it, the bound holding core.mjs to its importer and one more.
  it.for([
    ["fills the place left under the cap", "2", "12"],
    ["fills no place past the importer bound", "3", "2"],
  ])("%s, and names every test left out (RISA-3746)", async ([_what, max, bound], context) => {
    const r = await lane(context).on("part/t/9", ["slice", base, "0"], near(max, bound));
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toEqual([DIRECT, CHEAP]);
    expect(leaves(r.out, NEAR)).toEqual([ABLE, DEEP, Z]);
  });

  describe("the tests left out of a widely imported module's change (RISA-3746)", () => {
    const MANY = Array.from({ length: 30 }, (_, i) => `src/far${i}.test.mjs`).join(",");
    // The case's lane, its .loops folder, the left-out file in it, and `run`, which runs slice 10
    // there and counts the tests a passing slice check shows as left to CI.
    const at = (/** @type {Context} */ context) => {
      const l = lane(context);
      const loops = join(l.cap, ".loops");
      const run = async (/** @type {string} */ STUB_LIST) => {
        const r = await l.on("part/t/10", ["slice", base, "0"], { STUB_LIST, RISA_AFFECTED_CAP: "1" });
        expect(r.status, r.err).toBe(0);
        return { ...r, noted: noted(l.state, STUB_LIST).length };
      };
      return { loops, file: join(loops, ".check-left-out.txt"), run };
    };

    it("names 20 of a long list, the whole list in a file under .loops/", async (context) => {
      const { file, run } = at(context);
      expect((await run(MANY)).noted).toBe(20);
      expect(readFileSync(file, "utf8").trim().split("\n").sort()).toEqual(MANY.split(",").sort());
    });

    it("passes and names 20 when no folder can be made at .loops", async (context) => {
      const { loops, run } = at(context);
      writeFileSync(loops, "");
      expect((await run(MANY)).noted).toBe(20);
    });

    it("names a short list whole, drops an earlier run's file, and fills no place from the module's other tests (RISA-1576)", async (context) => {
      const { loops, file, run } = at(context);
      mkdirSync(loops);
      writeFileSync(file, "src/earlier.test.mjs\n");
      const r = await run(LIST);
      expect(r.noted).toBe(5);
      expect(existsSync(file)).toBe(false);
      // A place is left, and none of a widely imported module's other tests fills it.
      expect(r.affected).toBeNull();
      expect(leaves(r.out, LIST)).toEqual(LIST.split(","));
    });
  });

  describe("the picked tests fitted to the load (RISA-3535)", () => {
    // Passing slice runs of ten files in 100 s at a load of 10, and a hard limit of 80 s: the six
    // picked fit at that load, and four of them at twice it.
    const PICKED = `src/c.test.mjs,${LIST}`;
    const loaded = (
      /** @type {string} */ dir,
      /** @type {{ load: string, samples?: number }} */ { load, samples = 5 },
    ) => {
      const log = join(dir, "check-log");
      const line =
        "2026-11-01T10:00:00Z\twt\tpart/x/1\tslice\t\t100\t10\t10\t0\t10\t\t\t\t\t\t\tok\tstatic:0,unit:100\n";
      writeFileSync(log, line.repeat(samples));
      return {
        STUB_LIST: PICKED,
        RISA_CHECK_LOG: log,
        RISA_CHECK_LIMIT: "80",
        RISA_CHECK_BUDGET_LOAD: load,
        RISA_CHECK_CAPPED: join(dir, "capped"),
      };
    };
    // Slice 3 in the case's lane, at LOAD with EXTRA's env for the lane's folder.
    const run = async (
      /** @type {Context} */ context,
      /** @type {{ load: string, samples?: number }} */ load,
      /** @type {(dir: string) => Record<string, string>} */ extra = () => ({}),
    ) => {
      const { dir, state, on } = lane(context);
      const r = await on("part/t/3", ["slice", base, "0"], { ...loaded(dir, load), ...extra(dir) });
      expect(r.status, r.err).toBe(0);
      return { ...r, dir, state, capped: existsSync(join(dir, "capped")) };
    };

    it("keeps the Check file, the changed test and the nearest at a high load, naming the rest as left to CI", async (context) => {
      const r = await run(context, { load: "20" }, (dir) => ({
        RISA_CHECK_FILES: "6",
        RISA_CHECK_COUNTS: join(dir, "counts"),
      }));
      expect(r.affected).toEqual([
        "src/c.test.mjs",
        "src/new.test.mjs",
        "src/hub.test.mjs",
        "src/user.test.mjs",
      ]);
      expect(r.capped).toBe(true);
      expect(noted(r.state, PICKED)).toEqual(["src/far.test.mjs", "src/z.test.mjs"]);
      // --files counted six at a quieter load: the log gets what ran.
      expect(readFileSync(join(r.dir, "counts"), "utf8")).toBe("4\n");
    });

    // 30 s a file at that load against a hard limit of 10 s; then 300 s a file, the two past the
    // time gate's cutoff (360 s) and within a hard limit of 1200 s.
    it.for([
      ["the Check file alone past the hard limit (RISA-4640)", "10", "100", ["src/c.test.mjs"]],
      ["the changed test too past only the cutoff", "1200", "1000", ["src/c.test.mjs", "src/new.test.mjs"]],
    ])("runs %s, whatever the load (RISA-3932)", async ([_what, limit, secs, files], context) => {
      const r = await run(context, { load: "30" }, (dir) => {
        const log = join(dir, "check-log");
        writeFileSync(log, readFileSync(log, "utf8").replaceAll("100", String(secs)));
        return { RISA_CHECK_LIMIT: String(limit) };
      });
      expect(r.affected).toEqual(files);
      expect(r.capped).toBe(true);
    });

    // 80 s: c 20, deep 4, cheap and direct 20 each fit it; hub at 20 and able at 36 don't (RISA-4640).
    it("runs the changed tests that fit the hard limit, the cheapest first, naming the rest", async (context) => {
      const { dir, state, on } = lane(context);
      const list = ["c", "able", "direct", "cheap", "deep", "hub", "z"]
        .map((n) => `src/${n}.test.mjs`)
        .join();
      const r = await on("part/t/13", ["slice", base, "0"], {
        ...loaded(dir, { load: "20" }),
        STUB_LIST: list,
      });
      expect(r.status, r.err).toBe(0);
      expect(r.affected?.[0]).toBe("src/c.test.mjs");
      expect(r.affected?.slice(1).sort()).toEqual(
        ["cheap", "deep", "direct"].map((n) => `src/${n}.test.mjs`),
      );
      expect(existsSync(join(dir, "capped"))).toBe(true);
      expect(noted(state, list)).toEqual(["able", "hub", "z"].map((n) => `src/${n}.test.mjs`));
    });

    it.for([
      ["at a quiet load", { load: "10" }],
      ["with too few samples", { load: "20", samples: 4 }],
    ])("runs the full list as now %s", async ([_what, at], context) => {
      const r = await run(context, at);
      expect(r.affected).toEqual(["src/c.test.mjs", ...FULL]);
      expect(r.capped).toBe(false);
    });

    // Codex's case: 80 s, 12 s of must files, then z at 100 s before hub at 1 s. The unranked
    // prefix fits the must files alone; ranked nearest-first, hub fits too.
    it("ranks nearest-first when the unranked prefix fits only the must files (RISA-3856)", async (context) => {
      const { dir, state, on } = lane(context);
      const list = "src/z.test.mjs,src/hub.test.mjs,src/user.test.mjs,src/far.test.mjs,src/new.test.mjs";
      const r = await on("part/t/12", ["slice", base, "0"], {
        ...loaded(dir, { load: "10" }),
        STUB_LIST: `src/c.test.mjs,${list}`,
      });
      expect(r.status, r.err).toBe(0);
      expect(r.affected).toEqual(["src/c.test.mjs", "src/new.test.mjs", "src/hub.test.mjs"]);
      expect(existsSync(join(dir, "capped"))).toBe(true);
      expect(noted(state, list).sort()).toEqual(["src/far.test.mjs", "src/user.test.mjs", "src/z.test.mjs"]);
    });

    it("--files counts the tests that fit", async (context) => {
      const { dir, on } = lane(context);
      expect((await on("part/t/3", ["--files", "slice", base, "0"], loaded(dir, { load: "20" }))).count).toBe(
        4,
      );
    });
  });

  describe("the picked tests fitted to the time gate's cutoff (RISA-3835)", () => {
    // Passing slice runs of ten files in 600 s at a load of 10 and a hard limit of 1200 s: all
    // ten affected tests of a change to the shared module fit the hard limit, six the cutoff (360 s).
    const PICKED = ["src/c.test.mjs", "src/new.test.mjs", ...SHARED];
    const run = async (/** @type {Context} */ context, /** @type {number} */ samples) => {
      const { dir, state, on } = lane(context);
      const log = join(dir, "check-log");
      const line =
        "2026-11-01T10:00:00Z\twt\tpart/x/1\tslice\t\t600\t10\t10\t0\t10\t\t\t\t\t\t\tok\tstatic:0,unit:600\n";
      writeFileSync(log, line.repeat(samples));
      const r = await on("part/t/11", ["slice", base, "0"], {
        STUB_LIST: PICKED.join(","),
        RISA_CHECK_LOG: log,
        RISA_CHECK_LIMIT: "1200",
        RISA_CHECK_BUDGET_LOAD: "10",
        RISA_CHECK_CAPPED: join(dir, "capped"),
      });
      expect(r.status, r.err).toBe(0);
      return { ...r, state, capped: existsSync(join(dir, "capped")) };
    };

    it("runs the Check file, the changed test and the nearest that fit, naming the rest as left to CI", async (context) => {
      const r = await run(context, 5);
      const [must, near] = [r.affected?.slice(0, 2), r.affected?.slice(2) ?? []];
      expect(must).toEqual(["src/c.test.mjs", "src/new.test.mjs"]);
      expect(near).toHaveLength(4);
      expect(r.capped).toBe(true);
      const left = noted(r.state, PICKED.join(","));
      expect([...near, ...left].sort()).toEqual([...SHARED].sort());
    });

    it("runs every affected test as now with too few samples", async (context) => {
      const r = await run(context, 4);
      expect(r.affected).toEqual(["src/c.test.mjs", "loops/test-support/shared.mjs", "src/new.test.mjs"]);
      expect(r.capped).toBe(false);
    });
  });

  it("adds the Check files over the cap", async (context) => {
    const files = ["src/c.test.mjs", "src/new.test.mjs", "src/hub.test.mjs", "src/user.test.mjs"];
    expect(await capped(context, "part/t/3", "3")).toEqual({ affected: files, capped: true });
  });

  it("names every test starting a command by the front door for a change to the route table (RISA-1940)", async (context) => {
    expect((await capped(context, "part/t/6", "2")).affected).toEqual([
      "loops/sample-run.test.mjs",
      "loops/stack-run.test.mjs",
    ]);
  });

  it("drops the tests naming a changed script when they alone pass the cap (RISA-1689)", async (context) => {
    const files = ["src/c.test.mjs", "src/new.test.mjs"];
    expect(await capped(context, "part/t/7", "1")).toEqual({ affected: files, capped: true });
  });

  it("runs the tests naming a changed script, fewer than the cap, beside the Check file and the new test", async (context) => {
    expect((await capped(context, "part/t/7", "2")).affected).toEqual([
      "src/c.test.mjs",
      "loops/sample-run.test.mjs",
      "loops/stack-run.test.mjs",
      "src/new.test.mjs",
    ]);
  });

  it("runs no test with those naming a changed script dropped, no Check field and no changed test", async (context) => {
    expect((await capped(context, "part/t/6", "1")).affected).toBeNull();
  });

  it("runs the full list as now under the default cap, 40", async (context) => {
    expect((await capped(context, "part/t/4")).affected).toEqual(FULL);
  });

  it("runs the Check files with the full list under the default cap", async (context) => {
    expect((await capped(context, "part/t/3")).affected).toEqual(["src/c.test.mjs", ...FULL]);
  });

  // --files' count is what the check runs: the full list at the cap, and over it the kept files,
  // the places filled, the Check files, and no test naming a script once those pass the cap.
  it.for([
    ["the full list at the cap", "part/t/4", { RISA_AFFECTED_CAP: "5" }, 5],
    ["the changed tests alone, their importers dropped", "part/t/4", { RISA_AFFECTED_CAP: "1" }, 1],
    ["the places filled over the cap", "part/t/9", near("3", "12"), 3],
    ["the Check files over the cap", "part/t/3", { RISA_AFFECTED_CAP: "3" }, 4],
    ["no dropped test naming a script", "part/t/7", { RISA_AFFECTED_CAP: "1" }, 2],
  ])("--files counts %s", async ([_what, branch, extra, count], context) => {
    expect((await lane(context).on(branch, ["--files", "slice", base, "0"], extra)).count).toBe(count);
  });

  it("runs an affectedTests that isn't vitest related as now, whatever the cap", async (context) => {
    const { cap: repo, on } = lane(context);
    const cfg = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
    const other = { ...cfg, commands: { ...cfg.commands, affectedTests: "echo affected:" } };
    writeFileSync(join(repo, "risa.json"), JSON.stringify(other));
    const r = await on("part/t/4", ["slice", base, "0"], { RISA_AFFECTED_CAP: "0" });
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toEqual(["src/hub.mjs", "src/new.test.mjs"]);
  });
});

describe("hookAsync's run outliving its case (RISA-4241)", () => {
  // A hook (loops/h.sh in AT) run in ROOT, a folder its case removes; the case's end is ours to call.
  const run = (/** @type {string} */ body) => {
    const at = tempDir("check-hook-at-");
    const root = tempDir("check-hook-gone-");
    mkdirSync(join(at, "loops"));
    writeFileSync(join(at, "loops/h.sh"), `#!/bin/bash\n${body}\n`);
    /** @type {(() => void)[]} */
    const ends = [];
    const done = hookAt("h.sh", root).hookAsync([], { ROOT: root }, at, at, (fn) => ends.push(fn));
    const end = () => {
      for (const fn of ends) fn();
      removeTemp(root);
    };
    return { done, end, at };
  };

  it("settles quietly when the hook exits after its case has ended and its folder is gone", async () => {
    const { done, end, at } = run("sleep 30");
    end();
    const r = await done;
    removeTemp(at);
    expect(r.ran).toEqual([]);
  });

  it("still fails the case when the hook's folder goes while the case runs", async () => {
    const { done, end, at } = run('rm -rf "$ROOT"; exit 1');
    await expect(done).rejects.toThrow(/ENOENT/);
    end();
    removeTemp(at);
  });
});
