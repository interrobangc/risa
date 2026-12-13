// check-hook.sh's cap on the affected tests (RISA_AFFECTED_CAP): what a check past it keeps,
// fills and names as left to CI.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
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

  it("names 20 of a long list of tests left out, the whole list in a file under .loops/, and fills no place from a widely imported module's other tests (RISA-3746, RISA-1576)", () => {
    const many = Array.from({ length: 30 }, (_, i) => `src/far${i}.test.mjs`).join(",");
    const list = join(cap, ".loops/.check-left-out.txt");
    const run = (/** @type {string} */ STUB_LIST) => {
      const r = on("part/t/10", ["slice", base, "0"], { STUB_LIST, RISA_AFFECTED_CAP: "1" });
      expect(r.status, r.err).toBe(0);
      // What a passing slice check shows of the hook's output (check-run.sh).
      return { ...r, noted: leaves(readFileSync(join(state, "notes"), "utf8"), STUB_LIST).length };
    };
    // No folder can be made at .loops: the check still passes.
    rmSync(join(cap, ".loops"), { recursive: true, force: true });
    writeFileSync(join(cap, ".loops"), "");
    expect(run(many).noted).toBe(20);
    rmSync(join(cap, ".loops"));
    expect(run(many).noted).toBe(20);
    expect(readFileSync(list, "utf8").trim().split("\n").sort()).toEqual(many.split(",").sort());
    // A short list prints whole, and an earlier run's file goes.
    const short = run(LIST);
    expect(short.noted).toBe(5);
    expect(existsSync(list)).toBe(false);
    // A place is left, and none of a widely imported module's other tests fills it (RISA-1576).
    expect(short.affected).toBeNull();
    expect(leaves(short.out, LIST)).toEqual(LIST.split(","));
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
