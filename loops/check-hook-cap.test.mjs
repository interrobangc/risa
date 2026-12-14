// check-hook.sh's cap on the affected tests (RISA_AFFECTED_CAP): what a check past it keeps,
// fills and names as left to CI.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sampleData } from "./sample-project/repo.mjs";
import { hookBox, makeRepo, named } from "./test-support/check-hook-fixture.ts";
import { runShort } from "./test-support/test-temp.mjs";

const { hook, root, state } = hookBox("check-hook.sh");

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
  let cap, base;
  const git = (...a) => runShort("git", ["-C", cap, ...a], { encoding: "utf8" });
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
  });
  const on = (branch, args, extra = {}) => {
    git("checkout", "-q", branch);
    return hook(args, { STUB_LIST: LIST, ...extra }, cap, cap);
  };
  // One hook run of BRANCH at CAP (the default, 40, with none): the files it gives the affected
  // tests and the capped mark `check` records as `--capped`, which land won't read (RISA-2174).
  // A case runs the hook once, a run being 2 s and more on a busy machine (RISA-3773); which
  // importers and which nearest tests a check keeps are importer-tests.ts's and
  // checks/fill-tests.ts's rules, tested beside them.
  const capped = (/** @type {string} */ branch, /** @type {string | undefined} */ max = undefined) => {
    const mark = join(root, "capped");
    rmSync(mark, { force: true });
    const r = on(branch, ["slice", base, "0"], {
      RISA_CHECK_CAPPED: mark,
      ...(max ? { RISA_AFFECTED_CAP: max } : {}),
    });
    expect(r.status, r.err).toBe(0);
    return { affected: r.affected, capped: existsSync(mark) };
  };
  const FULL = ["src/hub.mjs", "src/new.test.mjs"];

  it("runs only the changed tests and the direct importers' tests over the cap, and marks the run capped", () => {
    const files = ["src/new.test.mjs", "src/hub.test.mjs", "src/user.test.mjs"];
    expect(capped("part/t/4", "3")).toEqual({ affected: files, capped: true });
  });

  it("runs the full list at the cap, and leaves no mark", () => {
    expect(capped("part/t/4", "5")).toEqual({ affected: FULL, capped: false });
  });

  it("drops the direct importers' tests when they alone pass the cap, the Check files staying (RISA-1576)", () => {
    const files = ["src/c.test.mjs", "src/new.test.mjs"];
    expect(capped("part/t/3", "1")).toEqual({ affected: files, capped: true });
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
  it.each([
    ["fills the place left under the cap", "2", "12"],
    ["fills no place past the importer bound", "3", "2"],
  ])("%s, and names every test left out (RISA-3746)", (_what, max, bound) => {
    const r = on("part/t/9", ["slice", base, "0"], near(max, bound));
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toEqual([DIRECT, CHEAP]);
    expect(leaves(r.out, NEAR)).toEqual([ABLE, DEEP, Z]);
  });

  describe("the tests left out of a widely imported module's change (RISA-3746)", () => {
    const MANY = Array.from({ length: 30 }, (_, i) => `src/far${i}.test.mjs`).join(",");
    const LOOPS = () => join(cap, ".loops");
    const file = () => join(LOOPS(), ".check-left-out.txt");
    const run = (/** @type {string} */ STUB_LIST) => {
      const r = on("part/t/10", ["slice", base, "0"], { STUB_LIST, RISA_AFFECTED_CAP: "1" });
      expect(r.status, r.err).toBe(0);
      // What a passing slice check shows of the hook's output (check-run.sh).
      return { ...r, noted: leaves(readFileSync(join(state, "notes"), "utf8"), STUB_LIST).length };
    };
    beforeEach(() => rmSync(LOOPS(), { recursive: true, force: true }));
    afterAll(() => rmSync(LOOPS(), { recursive: true, force: true }));

    it("names 20 of a long list, the whole list in a file under .loops/", () => {
      expect(run(MANY).noted).toBe(20);
      expect(readFileSync(file(), "utf8").trim().split("\n").sort()).toEqual(MANY.split(",").sort());
    });

    it("passes and names 20 when no folder can be made at .loops", () => {
      writeFileSync(LOOPS(), "");
      expect(run(MANY).noted).toBe(20);
    });

    it("names a short list whole, drops an earlier run's file, and fills no place from the module's other tests (RISA-1576)", () => {
      mkdirSync(LOOPS());
      writeFileSync(file(), "src/earlier.test.mjs\n");
      const r = run(LIST);
      expect(r.noted).toBe(5);
      expect(existsSync(file())).toBe(false);
      // A place is left, and none of a widely imported module's other tests fills it.
      expect(r.affected).toBeNull();
      expect(leaves(r.out, LIST)).toEqual(LIST.split(","));
    });
  });

  describe("the picked tests fitted to the load (RISA-3535)", () => {
    // Passing slice runs of ten files in 100 s at a load of 10, and a hard limit of 80 s: the six
    // picked fit at that load, and four of them at twice it.
    const PICKED = `src/c.test.mjs,${LIST}`;
    const loaded = (/** @type {{ load: string, samples?: number }} */ { load, samples = 5 }) => {
      const log = join(root, "check-log");
      const line =
        "2026-11-01T10:00:00Z\twt\tpart/x/1\tslice\t\t100\t10\t10\t0\t10\t\t\t\t\t\t\tok\tstatic:40,unit:60\n";
      writeFileSync(log, line.repeat(samples));
      return {
        STUB_LIST: PICKED,
        RISA_CHECK_LOG: log,
        RISA_CHECK_LIMIT: "80",
        RISA_CHECK_BUDGET_LOAD: load,
        RISA_CHECK_CAPPED: join(root, "capped"),
      };
    };
    const run = (/** @type {Record<string, string>} */ extra) => {
      rmSync(join(root, "capped"), { force: true });
      const r = on("part/t/3", ["slice", base, "0"], extra);
      expect(r.status, r.err).toBe(0);
      return { ...r, capped: existsSync(join(root, "capped")) };
    };

    it("keeps the Check file, the changed test and the nearest at a high load, naming the rest as left to CI", () => {
      const counts = join(root, "counts");
      const r = run({ ...loaded({ load: "20" }), RISA_CHECK_FILES: "6", RISA_CHECK_COUNTS: counts });
      expect(r.affected).toEqual([
        "src/c.test.mjs",
        "src/new.test.mjs",
        "src/hub.test.mjs",
        "src/user.test.mjs",
      ]);
      expect(r.capped).toBe(true);
      expect(leaves(readFileSync(join(state, "notes"), "utf8"), PICKED)).toEqual([
        "src/far.test.mjs",
        "src/z.test.mjs",
      ]);
      // --files counted six at a quieter load: the log gets what ran.
      expect(readFileSync(counts, "utf8")).toBe("4\n");
    });

    it("runs the Check file whatever the load, the changed test left to CI when it can't fit", () => {
      const r = run({ ...loaded({ load: "30" }), RISA_CHECK_LIMIT: "10" });
      expect(r.affected).toEqual(["src/c.test.mjs"]);
      expect(r.capped).toBe(true);
    });

    // 80 s: c 20, able 36 and direct 20 fit. able has the one real change and is the slowest;
    // deep, 4 s, would fit in its place were the cheapest first.
    it("runs a test with a real change before those changed in an import's path, naming the rest", () => {
      rmSync(join(root, "capped"), { force: true });
      rmSync(join(state, "notes"), { force: true });
      const list = ["c", "able", "direct", "cheap", "deep", "hub", "z"]
        .map((n) => `src/${n}.test.mjs`)
        .join();
      const r = on("part/t/13", ["slice", base, "0"], { ...loaded({ load: "20" }), STUB_LIST: list });
      expect(r.status, r.err).toBe(0);
      expect(r.affected).toEqual(["src/c.test.mjs", "src/able.test.mjs", "src/direct.test.mjs"]);
      expect(existsSync(join(root, "capped"))).toBe(true);
      expect(leaves(readFileSync(join(state, "notes"), "utf8"), list)).toEqual([
        "src/cheap.test.mjs",
        "src/deep.test.mjs",
        "src/hub.test.mjs",
        "src/z.test.mjs",
      ]);
    });

    it.each([
      ["at a quiet load", { load: "10" }],
      ["with too few samples", { load: "20", samples: 4 }],
    ])("runs the full list as now %s", (_what, at) => {
      const r = run(loaded(at));
      expect(r.affected).toEqual(["src/c.test.mjs", ...FULL]);
      expect(r.capped).toBe(false);
    });

    // Codex's case: 80 s, 12 s of must files, then z at 100 s before hub at 1 s. The unranked
    // prefix fits the must files alone; ranked nearest-first, hub fits too.
    it("ranks nearest-first when the unranked prefix fits only the must files (RISA-3856)", () => {
      rmSync(join(root, "capped"), { force: true });
      rmSync(join(state, "notes"), { force: true });
      const list = "src/z.test.mjs,src/hub.test.mjs,src/user.test.mjs,src/far.test.mjs,src/new.test.mjs";
      const r = on("part/t/12", ["slice", base, "0"], {
        ...loaded({ load: "10" }),
        STUB_LIST: `src/c.test.mjs,${list}`,
      });
      expect(r.status, r.err).toBe(0);
      expect(r.affected).toEqual(["src/c.test.mjs", "src/new.test.mjs", "src/hub.test.mjs"]);
      expect(existsSync(join(root, "capped"))).toBe(true);
      expect(leaves(readFileSync(join(state, "notes"), "utf8"), list).sort()).toEqual([
        "src/far.test.mjs",
        "src/user.test.mjs",
        "src/z.test.mjs",
      ]);
    });

    it("--files counts the tests that fit", () => {
      expect(on("part/t/3", ["--files", "slice", base, "0"], loaded({ load: "20" })).count).toBe(4);
    });
  });

  describe("the picked tests fitted to the time gate's cutoff (RISA-3835)", () => {
    // Passing slice runs of ten files in 600 s at a load of 10 and a hard limit of 1200 s: all
    // ten affected tests of a change to the shared module fit the hard limit, six the cutoff (360 s).
    const PICKED = ["src/c.test.mjs", "src/new.test.mjs", ...SHARED];
    const run = (/** @type {number} */ samples) => {
      const log = join(root, "check-log");
      const line =
        "2026-11-01T10:00:00Z\twt\tpart/x/1\tslice\t\t600\t10\t10\t0\t10\t\t\t\t\t\t\tok\tstatic:40,unit:560\n";
      writeFileSync(log, line.repeat(samples));
      rmSync(join(root, "capped"), { force: true });
      rmSync(join(state, "notes"), { force: true });
      const r = on("part/t/11", ["slice", base, "0"], {
        STUB_LIST: PICKED.join(","),
        RISA_CHECK_LOG: log,
        RISA_CHECK_LIMIT: "1200",
        RISA_CHECK_BUDGET_LOAD: "10",
        RISA_CHECK_CAPPED: join(root, "capped"),
      });
      expect(r.status, r.err).toBe(0);
      return { ...r, capped: existsSync(join(root, "capped")) };
    };

    it("runs the Check file, the changed test and the nearest that fit, naming the rest as left to CI", () => {
      const r = run(5);
      const [must, near] = [r.affected?.slice(0, 2), r.affected?.slice(2) ?? []];
      expect(must).toEqual(["src/c.test.mjs", "src/new.test.mjs"]);
      expect(near).toHaveLength(4);
      expect(r.capped).toBe(true);
      const left = leaves(readFileSync(join(state, "notes"), "utf8"), PICKED.join(","));
      expect([...near, ...left].sort()).toEqual([...SHARED].sort());
    });

    it("runs every affected test as now with too few samples", () => {
      const r = run(4);
      expect(r.affected).toEqual(["src/c.test.mjs", "loops/test-support/shared.mjs", "src/new.test.mjs"]);
      expect(r.capped).toBe(false);
    });
  });

  it("adds the Check files over the cap", () => {
    const files = ["src/c.test.mjs", "src/new.test.mjs", "src/hub.test.mjs", "src/user.test.mjs"];
    expect(capped("part/t/3", "3")).toEqual({ affected: files, capped: true });
  });

  it("names every test starting a command by the front door for a change to the route table (RISA-1940)", () => {
    expect(capped("part/t/6", "2").affected).toEqual([
      "loops/sample-run.test.mjs",
      "loops/stack-run.test.mjs",
    ]);
  });

  it("drops the tests naming a changed script when they alone pass the cap (RISA-1689)", () => {
    const files = ["src/c.test.mjs", "src/new.test.mjs"];
    expect(capped("part/t/7", "1")).toEqual({ affected: files, capped: true });
  });

  it("runs the tests naming a changed script, fewer than the cap, beside the Check file and the new test", () => {
    expect(capped("part/t/7", "2").affected).toEqual([
      "src/c.test.mjs",
      "loops/sample-run.test.mjs",
      "loops/stack-run.test.mjs",
      "src/new.test.mjs",
    ]);
  });

  it("runs no test with those naming a changed script dropped, no Check field and no changed test", () => {
    expect(capped("part/t/6", "1").affected).toBeNull();
  });

  it("runs the full list as now under the default cap, 40", () => {
    expect(capped("part/t/4").affected).toEqual(FULL);
  });

  it("runs the Check files with the full list under the default cap", () => {
    expect(capped("part/t/3").affected).toEqual(["src/c.test.mjs", ...FULL]);
  });

  // --files' count is what the check runs: the full list at the cap, and over it the kept files,
  // the places filled, the Check files, and no test naming a script once those pass the cap.
  it.each([
    ["the full list at the cap", "part/t/4", { RISA_AFFECTED_CAP: "5" }, 5],
    ["the changed tests alone, their importers dropped", "part/t/4", { RISA_AFFECTED_CAP: "1" }, 1],
    ["the places filled over the cap", "part/t/9", near("3", "12"), 3],
    ["the Check files over the cap", "part/t/3", { RISA_AFFECTED_CAP: "3" }, 4],
    ["no dropped test naming a script", "part/t/7", { RISA_AFFECTED_CAP: "1" }, 2],
  ])("--files counts %s", (_what, branch, extra, count) => {
    expect(on(branch, ["--files", "slice", base, "0"], extra).count).toBe(count);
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
