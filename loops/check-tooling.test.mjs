// check-tooling.ts's toolingStep under load (RISA-1088), and the tests a diff reaches (diffTests, RISA-1515): the Vitest limits its run
// and its rerun get, by a stub vitest that works them out as vitest.config.mjs does
// (test-limits.mjs's testLimits of testLoad) and fails a file once. The load is a
// stand-in file (RISA_LOAD_FILE) and an injected reading, never the machine's.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CONFIG_CAP,
  cappedLine,
  diffHunks,
  diffTests,
  helpCommands,
  repoDiffTests,
  toolingRun,
  toolingStep,
  usageChange,
} from "./check-tooling.ts";
import { GUARD_TESTS, capScriptTests, scriptTests } from "./check-plan.ts";
import { cappedImporters, movesOf } from "./importer-tests.ts";
import { removeTemp, runGroup, runShort, spawnGroup, tempDir } from "./test-support/test-temp.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";
import { LEASE_SH } from "./checks/lease.ts";
import { lineWith } from "./test-support/line-with.ts";

const LIMITS = new URL("./test-support/test-limits.mjs", import.meta.url).href;

// Logs "<first|rerun> <testTimeout> <hookTimeout>"; a.test.mjs fails the first run.
const STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const rerun = args.includes("--no-file-parallelism");
const out = args.find((a) => a.startsWith("--outputFile.json=")).split("=")[1];
import(${JSON.stringify(LIMITS)}).then(({ testLimits, testLoad }) => {
  const l = testLimits({ load: testLoad() });
  fs.appendFileSync(process.env.STUB_CALLS, (rerun ? "rerun" : "first") + " " + l.testTimeout + " " + l.hookTimeout + "\\n");
  const failed = rerun ? [] : ["a.test.mjs"];
  fs.writeFileSync(out, JSON.stringify({ testResults: failed.map((f) => ({ name: process.cwd() + "/" + f, status: "failed" })) }));
  process.exit(failed.length ? 1 : 0);
});
`;

let root, calls, loadFile;
const saved = {};
const VARS = [
  "STUB_CALLS",
  "RISA_LOAD_FILE",
  "RISA_TEST_LOAD",
  "RISA_TOOLING_DONE_GRACE",
  "STUB_LATE",
  "STUB_LEASE_DIR",
  "STUB_LEASED",
];

beforeAll(() => {
  root = realpathSync(tempDir("check-tooling-"));
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  writeFileSync(join(root, "node_modules/.bin/vitest"), STUB);
  chmodSync(join(root, "node_modules/.bin/vitest"), 0o755);
  calls = join(root, "calls");
  loadFile = join(root, "loadavg");
  for (const v of VARS) saved[v] = process.env[v];
});
afterEach(() => {
  for (const v of VARS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
});
afterAll(() => removeTemp(root));

/** The step at the machine load LOADAVG ("1m 5m 15m"), its own readings READINGS in turn. */
const step = async (loadavg, readings) => {
  writeFileSync(calls, "");
  writeFileSync(loadFile, loadavg);
  process.env.STUB_CALLS = calls;
  process.env.RISA_LOAD_FILE = loadFile;
  delete process.env.RISA_TEST_LOAD;
  const queue = [...readings];
  const code = await toolingStep({ root, projects: ["t:unit"], load: () => queue.shift() ?? null });
  const lines = readFileSync(calls, "utf8").trim().split("\n");
  return { code, runs: Object.fromEntries(lines.map((l) => l.split(" ")).map(([k, t, h]) => [k, [+t, +h]])) };
};

describe("toolingStep's limits under load", () => {
  it("gives the run and its rerun well over 20 s at a 1-minute load of 50 the 5-minute hasn't caught", async () => {
    // Two full checks overlapping on 16 cores: the 1-minute load at 50, the 5-minute still low.
    const { code, runs } = await step("50.00 14.00 8.00", [50, 18]);
    expect(code).toBe(0);
    expect(runs.first).toEqual([100_000, 300_000]);
    // The load eased by the rerun: it keeps the first run's limits, never lower.
    expect(runs.rerun).toEqual([100_000, 300_000]);
  });

  it("raises the rerun's limits when the load rose after the first run", async () => {
    const { runs } = await step("12.00 10.00 8.00", [12, 45]);
    expect(runs.first).toEqual([20_000, 60_000]);
    expect(runs.rerun).toEqual([100_000, 300_000]);
  });

  it("keeps the 20 s and 60 s limits at an idle load, and an unread reading changes nothing", async () => {
    expect((await step("2.00 3.00 3.00", [3, 2])).runs).toEqual({
      first: [20_000, 60_000],
      rerun: [20_000, 60_000],
    });
    expect((await step("2.00 3.00 3.00", [null, null])).runs).toEqual({
      first: [20_000, 60_000],
      rerun: [20_000, 60_000],
    });
  });
});

// RISA-1369: with --ran, the slice's unit step already ran every --file, so once
// Vitest's list answers, no Vitest run starts. A stub vitest whose list holds the
// files of $STUB_LIST (its exit $STUB_LIST_EXIT) and whose runs it counts in $STUB_RUNS.
const LIST_STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "list") {
  if (process.env.STUB_LIST_EXIT) process.exit(+process.env.STUB_LIST_EXIT);
  const held = process.env.STUB_LIST.split(",").filter((f) => f && args.includes(f));
  const json = args.find((a) => a.startsWith("--json=")).split("=")[1];
  fs.writeFileSync(json, JSON.stringify(held.map((f) => ({ file: process.cwd() + "/" + f, projectName: "t:unit" }))));
  process.exit(0);
}
fs.appendFileSync(process.env.STUB_RUNS, args.filter((a) => !a.startsWith("--reporter=") && !a.startsWith("--outputFile.json=")).join(" ") + "\\n");
const out = args.find((a) => a.startsWith("--outputFile.json=")).split("=")[1];
fs.writeFileSync(out, JSON.stringify({ testResults: [] }));
`;

describe("toolingStep with --ran (RISA-1369)", () => {
  let dir, vitest, runs;
  const LIST_VARS = ["STUB_LIST", "STUB_LIST_EXIT", "STUB_RUNS"];
  const kept = {};
  beforeAll(() => {
    dir = realpathSync(tempDir("check-tooling-ran-"));
    vitest = join(dir, "vitest");
    writeFileSync(vitest, LIST_STUB);
    chmodSync(vitest, 0o755);
    runs = join(dir, "runs");
    for (const v of LIST_VARS) kept[v] = process.env[v];
  });
  afterEach(() => {
    for (const v of LIST_VARS) {
      if (kept[v] === undefined) delete process.env[v];
      else process.env[v] = kept[v];
    }
  });
  afterAll(() => removeTemp(dir));

  /**
   * The step on FILES with --ran, the list holding LIST (null: the list fails), and the unit
   * step's record UNIT (absolute paths) when given: its code, its runs and its lines.
   */
  const ranStep = async (files, list, unit) => {
    writeFileSync(runs, "");
    process.env.STUB_RUNS = runs;
    process.env.STUB_LIST = (list ?? []).join(",");
    if (list) delete process.env.STUB_LIST_EXIT;
    else process.env.STUB_LIST_EXIT = "1";
    const lines = [];
    const log = console.log;
    console.log = (/** @type {string} */ l) => lines.push(l);
    try {
      const code = await toolingStep({
        root: dir,
        projects: ["t:unit"],
        files,
        ran: true,
        unitRan: unit ? writeRecord(unit) : "",
        vitest,
        load: () => null,
      });
      return { code, runs: readFileSync(runs, "utf8").split("\n").filter(Boolean), lines };
    } finally {
      console.log = log;
    }
  };

  it("starts no Vitest when the projects hold every file the unit step ran, and passes in one line", async () => {
    const r = await ranStep(
      ["loops/a.test.mjs", "loops/b.test.mjs"],
      ["loops/a.test.mjs", "loops/b.test.mjs"],
    );
    expect(r.code).toBe(0);
    expect(r.runs).toEqual([]);
    expect(r.lines).toEqual([
      lineWith(/^tooling: /, "passed", "loops/a.test.mjs", "loops/b.test.mjs", "no Vitest"),
    ]);
  });

  it("starts no Vitest for a file the projects don't hold: a run would find no test file", async () => {
    const r = await ranStep(["loops/commands/browser.test.mjs"], []);
    expect(r.code).toBe(0);
    expect(r.runs).toEqual([]);
    expect(r.lines).toHaveLength(1);
  });

  it("runs a file the list can't say the unit step covered, as before", async () => {
    const r = await ranStep(["loops/a.test.mjs"], null);
    expect(r.code).toBe(0);
    expect(r.runs).toEqual(["run --project t:unit --passWithNoTests loops/a.test.mjs"]);
    expect(r.lines).toEqual([]);
  });

  const writeRecord = (paths) => {
    const file = join(dir, "unit-ran");
    writeFileSync(file, paths.map((p) => `${join(dir, p)}\n`).join(""));
    return file;
  };

  it("runs no file the unit step's record names, though Vitest's list fails under load (RISA-4471)", async () => {
    const r = await ranStep(["loops/sessions/rotate.test.mjs"], null, ["loops/sessions/rotate.test.mjs"]);
    expect(r.code).toBe(0);
    expect(r.runs).toEqual([]);
    expect(r.lines).toEqual([lineWith(/^tooling: /, "passed", "loops/sessions/rotate.test.mjs")]);
  });

  it("runs only the files the unit step's record doesn't name, asking no list", async () => {
    const r = await ranStep(
      ["loops/a.test.mjs", "loops/b.test.mjs"],
      ["loops/a.test.mjs", "loops/b.test.mjs"],
      ["loops/a.test.mjs", "loops/other.test.mjs"],
    );
    expect(r.code).toBe(0);
    expect(r.runs).toEqual(["run --project t:unit --passWithNoTests loops/b.test.mjs"]);
  });

  it("runs the files as before without --ran", async () => {
    writeFileSync(runs, "");
    process.env.STUB_RUNS = runs;
    process.env.STUB_LIST = "loops/a.test.mjs";
    const code = await toolingStep({
      root: dir,
      projects: ["t:unit"],
      files: ["loops/a.test.mjs"],
      vitest,
      load: () => null,
    });
    expect(code).toBe(0);
    expect(readFileSync(runs, "utf8")).toBe("run --project t:unit --passWithNoTests loops/a.test.mjs\n");
  });
});

// RISA-1515: after a Check field that is a command, the tooling step runs only the
// tests the slice's diff reaches (diffTests), not the whole tooling suite. A handful of
// test files, some starting commands by the front door (loops/commands/cli.ts).
const READER = `
    db reader [--rotate]      the read-only role
                              its URL, never the terminal`;

const TESTS = [
  {
    file: "loops/prd-help.test.mjs",
    text: `spawnSync(process.execPath, [FRONT, "help"]);\nconst FRONT = new URL("./commands/cli.ts", import.meta.url).pathname;`,
  },
  {
    file: "loops/stack.test.mjs",
    text: `spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), "stack", "up"]);`,
  },
  {
    file: "loops/queue.test.mjs",
    text: `spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), "queue", "t"]);`,
  },
  { file: "loops/db-reader.test.mjs", text: `run(["db", "reader", "--dry-run"]);` },
  {
    file: "loops/hub-read.test.mjs",
    text: `// the hub's read-only URL\nimport { x } from "./hub.mjs";`,
  },
  { file: "loops/exports.test.mjs", text: `import { BUDGETS } from "./docs-budget.mjs";` },
  { file: "loops/budget-cli.test.mjs", text: `import { check } from "./docs-budget.mjs";` },
  { file: "loops/drain.test.mjs", text: `import { drain } from "./drain.mjs";` },
  { file: "loops/shared/is-main-guards.test.mjs", text: `// every module's main guard` },
];
const GUARDS = [{ test: "loops/shared/is-main-guards.test.mjs", reads: /^loops\/[^/]+(?<!\.test)\.mjs$/ }];
const hunksOf = (before, after) => {
  const dir = realpathSync(tempDir("check-tooling-hunks-"));
  try {
    writeFileSync(join(dir, "a"), before);
    writeFileSync(join(dir, "b"), after);
    const r = runGroup("git", ["diff", "--no-index", "-U0", join(dir, "a"), join(dir, "b")], {
      encoding: "utf8",
      limit: 60,
    });
    return diffHunks(r.stdout);
  } finally {
    removeTemp(dir);
  }
};

describe("diffTests: the tooling tests a slice's diff reaches (RISA-1515)", () => {
  it("reads help lines alone in the help-text module as the commands they belong to, and any other change as none", () => {
    expect(helpCommands(USAGE(), USAGE(READER), hunksOf(USAGE(), USAGE(READER)))).toEqual(["db reader"]);
    const kept = USAGE().replace("newest 7", "newest 8").replace("every worktree", "each worktree");
    expect(helpCommands(USAGE(), kept, hunksOf(USAGE(), kept))).toEqual(["db dump", "status"]);
    const code = USAGE("", "\n  // one line a command");
    expect(helpCommands(USAGE(), code, hunksOf(USAGE(), code))).toBeNull();
  });

  it("selects for docs, CHANGELOG.md and the help-text module's help lines only the tests reading its help or naming those commands", () => {
    const help = helpCommands(USAGE(), USAGE(READER), hunksOf(USAGE(), USAGE(READER)));
    const r = diffTests(["CHANGELOG.md", "loops/docs/hub.md", "loops/commands/usage.ts"], TESTS, {
      usage: { help },
      guards: GUARDS,
    });
    expect(r).toEqual({ mode: "narrow", tests: ["loops/db-reader.test.mjs", "loops/prd-help.test.mjs"] });
  });

  it("selects every test starting a command for the help-text module changed outside its text, not the whole suite", () => {
    const r = diffTests(["loops/commands/usage.ts"], TESTS, { usage: null, guards: GUARDS });
    expect(r).toEqual({
      mode: "narrow",
      tests: ["loops/prd-help.test.mjs", "loops/queue.test.mjs", "loops/stack.test.mjs"],
    });
  });

  it("selects every test starting a command by the front door for the route table or its lookup, a fixture spawning loops/commands/cli.ts among them", () => {
    const runs = ["loops/prd-help.test.mjs", "loops/queue.test.mjs", "loops/stack.test.mjs"];
    for (const f of ["loops/commands/routes.ts", "loops/commands/route.ts"]) {
      expect(diffTests([f], TESTS, { guards: GUARDS })).toEqual({ mode: "narrow", tests: runs });
      expect(scriptTests([f], TESTS, GUARDS).tests).toEqual(runs);
    }
    expect(scriptTests(["loops/widget.ts"], TESTS, GUARDS).tests).toEqual([]);
  });

  it("selects a changed module's importers' tests, and the guard tests listing its folder", () => {
    const r = diffTests(["loops/docs-budget.mjs", "loops/docs/hub.md"], TESTS, { guards: GUARDS });
    expect(r).toEqual({
      mode: "narrow",
      tests: ["loops/budget-cli.test.mjs", "loops/exports.test.mjs", "loops/shared/is-main-guards.test.mjs"],
    });
  });

  it("selects a changed test itself, and nothing for Markdown alone", () => {
    expect(diffTests(["loops/drain.test.mjs"], TESTS, { guards: GUARDS })).toEqual({
      mode: "narrow",
      tests: ["loops/drain.test.mjs"],
    });
    expect(
      diffTests(["CHANGELOG.md", "loops/docs/hub.md", "plans/x-plan.md"], TESTS, { guards: GUARDS }),
    ).toEqual({
      mode: "narrow",
      tests: [],
    });
  });

  it("selects for one changed test file only itself and the guard tests, not its neighbours or a test naming it (RISA-4547)", () => {
    const changed = "loops/sessions/session.test.mjs";
    const guards = GUARD_TESTS.filter((g) => g.always || g.reads.test(changed)).map((g) => g.test);
    const tests = [
      ...TESTS.filter((t) => !GUARD_TESTS.some((g) => g.test === t.file)),
      { file: changed, text: `import { start } from "./session-start.ts";` },
      { file: "loops/sessions/session-start.test.mjs", text: `import { start } from "./session-start.ts";` },
      { file: "loops/names-it.test.mjs", text: `read("${changed}");` },
      ...[...new Set(GUARD_TESTS.map((g) => g.test))].map((file) => ({ file, text: "" })),
    ];
    expect(diffTests([changed], tests)).toEqual({ mode: "narrow", tests: [changed, ...guards].sort() });
  });

  it("selects for a prompt's words the guard tests that read them and the whole-repo ones, not the whole suite (RISA-2659, RISA-3592)", () => {
    const guards = [
      "loops/build/topic-prompt.test.mjs",
      "loops/build/slice-prompt.test.mjs",
      "loops/roles/prompt.test.mjs",
      "loops/commands/prompt-front.test.mjs",
      "loops/checks/duplicate-rules.test.mjs",
      "loops/roles/doc-sections.test.mjs",
      "loops/shared/prompt-text.test.mjs",
      ...GUARD_TESTS.filter((g) => g.always).map((g) => g.test),
    ].sort();
    const tests = [...TESTS, ...GUARD_TESTS.map((g) => ({ file: g.test, text: "" }))];
    expect(diffTests(["loops/roles/words/tidy.md"], tests)).toEqual({ mode: "narrow", tests: guards });
  });

  it("selects a lint-rules change's importer, a data file's tests through the module naming it (RISA-2405), and none for the context map (RISA-2444)", () => {
    const tests = [
      ...TESTS,
      { file: "loops/lint-rules.test.mjs", text: `import { plugin } from "./lint-rules.mjs";` },
      { file: "loops/context-map.test.mjs", text: `import { MAP_PATH } from "./context-map.mjs";` },
    ];
    const modules = [
      { file: "loops/context-map.mjs", text: `export const MAP_PATH = "docs/context-map.json";` },
    ];
    expect(diffTests(["loops/lint-rules.mjs"], tests, { guards: GUARDS, cap: 2 }).tests).toEqual([
      "loops/lint-rules.test.mjs",
      "loops/shared/is-main-guards.test.mjs",
    ]);
    // test-purge-2's slice 1: a module's map entry beside the lint change ran every test.
    // RISA-2444: the context map is docs, pulling in no tests (the static step's context check reads it).
    expect(
      diffTests(["loops/lint-rules.mjs", "docs/context-map.json"], tests, {
        guards: GUARDS,
        modules,
        cap: 2,
      }).tests,
    ).toEqual(["loops/lint-rules.test.mjs", "loops/shared/is-main-guards.test.mjs"]);
    expect(diffTests(["docs/context-map.json"], tests, { guards: GUARDS, modules })).toEqual({
      mode: "narrow",
      tests: [],
    });
    const data = [{ file: "loops/data.mjs", text: `read("docs/other-data.json")` }];
    const dataTest = { file: "loops/data.test.mjs", text: `import { x } from "./data.mjs";` };
    expect(
      diffTests(["docs/other-data.json"], [...tests, dataTest], { guards: GUARDS, modules: data }),
    ).toEqual({ mode: "narrow", tests: ["loops/data.test.mjs"] });
  });

  // RISA-2396: a one-line tsconfig.json change ran the whole tooling suite (536 files) and
  // stopped the slice check at its budget. A fictional suite of 40 tests, each timed.
  it("selects for a root config or lint-rule change its readers and the cheapest tests up to the cap, naming the rest left to CI", () => {
    const filler = Array.from({ length: 40 }, (_, i) => ({
      file: `loops/f${String(i).padStart(2, "0")}.test.mjs`,
      text: `import { f } from "./f${i}.mjs";`,
    }));
    const tests = [
      ...filler,
      { file: "loops/typecheck.test.mjs", text: `readFileSync("tsconfig.json")` },
      { file: "loops/skip.test.mjs", text: `import { skip } from "./skip-list.mjs";` },
      { file: "loops/checks/lint-rules.test.mjs", text: `import { plugin } from "./lint-rules.ts";` },
    ];
    const modules = [{ file: "loops/skip-list.mjs", text: `read("tsconfig.json")` }];
    /** @type {Record<string, number>} */
    const seconds = Object.fromEntries(tests.map((t, i) => [t.file, 100 - i]));
    const all = tests.map((t) => t.file);
    const config = (/** @type {string} */ f, /** @type {string[]} */ readers) => {
      const r = diffTests([f], tests, { guards: [], modules, seconds });
      if (r.mode !== "narrow") throw new Error(`${f} went ${r.mode}`);
      expect(r.tests.length).toBe(CONFIG_CAP);
      expect(r.tests).toEqual(expect.arrayContaining(readers));
      // The sample: the cheapest of the rest by the durations table.
      expect(r.tests).toContain("loops/f39.test.mjs");
      expect(r.tests).not.toContain("loops/f00.test.mjs");
      expect([...r.tests, ...(r.left ?? [])].sort()).toEqual([...all].sort());
      expect(r.left?.some((t) => r.tests.includes(t))).toBe(false);
    };
    config("tsconfig.json", ["loops/typecheck.test.mjs", "loops/skip.test.mjs"]);
    config("loops/checks/lint-rules.ts", ["loops/checks/lint-rules.test.mjs"]);
    // A tooling module itself selects as before: its importers, nothing left unnamed.
    expect(diffTests(["loops/f3.mjs"], tests, { guards: [], modules, seconds })).toEqual({
      mode: "narrow",
      tests: ["loops/f03.test.mjs"],
    });
  });

  it("keeps a config's readers when other changes fill the cap, and names a reader past it (RISA-3121)", () => {
    const others = Array.from({ length: CONFIG_CAP }, (_, i) => ({ file: `loops/o${i}.test.mjs`, text: "" }));
    const readers = Array.from({ length: CONFIG_CAP + 1 }, (_, i) => ({
      file: `loops/r${String(i).padStart(2, "0")}.test.mjs`,
      text: `readFileSync("tsconfig.json")`,
    }));
    const spare = { file: "loops/spare.test.mjs", text: "" };
    const seconds = Object.fromEntries(readers.map((t, i) => [t.file, i + 1]));
    const changed = ["tsconfig.json", ...others.map((t) => t.file)];
    const r = diffTests(changed, [...others, ...readers, spare], { guards: [], seconds });
    if (r.mode !== "narrow") throw new Error(`went ${r.mode}`);
    const kept = [...others, ...readers.slice(0, CONFIG_CAP)].map((t) => t.file);
    expect(r.tests).toEqual(kept.sort());
    expect(cappedLine(r.left ?? [], r.unread)).toContain("(loops/r12.test.mjs) and 1 other(s)");
  });

  it("picks a bounded set for a vitest.config.mjs change, its fixed sample among them, not every test (RISA-4520)", () => {
    const sample = GUARD_TESTS.filter((g) => g.always || g.reads.test("vitest.config.mjs")).map(
      (g) => g.test,
    );
    const tests = [
      ...Array.from({ length: 100 }, (_, i) => ({
        file: `loops/f${i}.test.mjs`,
        text: i < 50 ? 'join(dir, "vitest.config.mjs")' : "",
      })),
      ...GUARD_TESTS.map((g) => ({ file: g.test, text: "" })),
    ];
    const r = diffTests(["vitest.config.mjs"], tests);
    if (r.mode !== "narrow") throw new Error(`went ${r.mode}`);
    expect(sample).toContain("loops/test-support/test-limits.test.mjs");
    expect(r.tests).toEqual(expect.arrayContaining(sample));
    expect(r.tests.length).toBeLessThanOrEqual(sample.length + CONFIG_CAP);
    expect(r.tests.length + (r.left?.length ?? 0)).toBe(tests.length);
  });

  it("places a JSON file under loops/ by the tests reading it by a relative name, not by one naming its path", () => {
    const tests = [
      ...TESTS,
      { file: "loops/fixture.test.mjs", text: `const config = join(HERE, "fixture-project/risa.json");` },
      { file: "loops/mentions.test.mjs", text: `// see loops/fixture-project/risa.json` },
    ];
    const modules = [{ file: "loops/config.mjs", text: `read("loops/fixture-project/risa.json")` }];
    const r = diffTests(["loops/fixture-project/risa.json"], tests, { guards: GUARDS, modules });
    expect(r.mode === "narrow" && r.tests).toContain("loops/fixture.test.mjs");
  });

  it("still selects everything for a change it can't place: other files, a module no test imports, a script no test runs", () => {
    expect(diffTests(["package.json", "loops/docs/hub.md"], TESTS, { guards: GUARDS })).toEqual({
      mode: "full",
      unplaced: ["package.json"],
    });
    expect(diffTests(["loops/orphan.mjs"], TESTS, { guards: GUARDS })).toEqual({
      mode: "full",
      unplaced: ["loops/orphan.mjs"],
    });
    expect(diffTests(["loops/nobody.sh", "loops/drain.mjs"], TESTS, { guards: GUARDS })).toEqual({
      mode: "full",
      unplaced: ["loops/nobody.sh"],
    });
  });

  it("reads a repo's diff against its base: help lines and a doc select only the help tests; a bad base, null", () => {
    const dir = realpathSync(tempDir("check-tooling-diff-"));
    try {
      const git = (...a) => runShort("git", ["-C", dir, ...a], { encoding: "utf8", limit: 60 });
      git("init", "-q", "-b", "main");
      mkdirSync(join(dir, "loops/docs"), { recursive: true });
      mkdirSync(join(dir, "loops/shared"));
      mkdirSync(join(dir, "loops/commands"));
      writeFileSync(join(dir, "loops/commands/usage.ts"), USAGE());
      writeFileSync(join(dir, "loops/docs/hub.md"), "# Hub\n");
      for (const t of TESTS) writeFileSync(join(dir, t.file), t.text);
      git("add", "-A");
      git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "base");
      writeFileSync(join(dir, "loops/commands/usage.ts"), USAGE(READER));
      writeFileSync(join(dir, "loops/docs/hub.md"), "# Hub\n\nReading the hub.\n");
      writeFileSync(join(dir, "CHANGELOG.md"), "# Changelog\n");
      git("add", "-A");
      git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "help");
      expect(repoDiffTests(dir, "HEAD~1")).toEqual({
        mode: "narrow",
        tests: [
          "loops/db-reader.test.mjs",
          "loops/prd-help.test.mjs",
          "loops/shared/is-main-guards.test.mjs",
        ],
      });
      expect(repoDiffTests(dir, "no-such-base")).toBeNull();
    } finally {
      removeTemp(dir);
    }
  });

  it("keeps deleted paths: a deleted module selects its importer's test, a deleted test nothing (RISA-1574)", () => {
    const dir = realpathSync(tempDir("check-tooling-gone-"));
    try {
      const git = (...a) => runShort("git", ["-C", dir, ...a], { encoding: "utf8", limit: 60 });
      const commit = (m) => git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", m);
      git("init", "-q", "-b", "main");
      mkdirSync(join(dir, "loops"), { recursive: true });
      writeFileSync(join(dir, "loops/drain.mjs"), "export const drain = 1;\n");
      writeFileSync(join(dir, "loops/drain.test.mjs"), `import { drain } from "./drain.mjs";\n`);
      writeFileSync(join(dir, "loops/queue.test.mjs"), "// the queue\n");
      git("add", "-A");
      commit("base");
      git("rm", "-q", "loops/drain.mjs");
      commit("the module goes");
      expect(repoDiffTests(dir, "main~1")).toEqual({ mode: "narrow", tests: ["loops/drain.test.mjs"] });
      git("checkout", "-q", "-b", "slice", "main~1");
      git("rm", "-q", "loops/queue.test.mjs");
      commit("the test goes");
      expect(repoDiffTests(dir, "main~1")).toEqual({ mode: "narrow", tests: [] });
    } finally {
      removeTemp(dir);
    }
  });

  // ddd-command-router-1-2: the help text moves into a module (loops/commands/usage.ts), the
  // setup into a front door (loops/commands/cli.ts), and prd.sh loses its heredoc.
  const USAGE = (extra = "", code = "") =>
    [
      "// usage.ts: the help text",
      'import type { Names } from "./names.ts";',
      "",
      "export function usage(n: Names): string {",
      "  return `${n.prd} <command>",
      "    status                    every worktree",
      "    db dump                   pg_dump the hub",
      `                              the newest 7 kept${extra}`,
      "    widget make <name>        a \\`widget\\`",
      "`;",
      "}",
      "",
      "export function commandUsage(n: Names, command: string): string {",
      `  return usage(n).split("\\n").filter((l) => l.includes(command)).join("\\n");${code}`,
      "}",
      "",
    ].join("\n");
  const RUNS = ["loops/prd-help.test.mjs", "loops/queue.test.mjs", "loops/stack.test.mjs"];
  // RUNS and the main-guard test a changed .ts file under loops/ now picks (check-plan's GUARD_TESTS).
  const GUARDED = [...RUNS.slice(0, 2), "loops/shared/is-main-guards.test.mjs", ...RUNS.slice(2)];
  /** A repo committing BEFORE (path to text) then AFTER over it: repoDiffTests against the first commit. */
  const repoDiff = (before, after) => {
    const dir = realpathSync(tempDir("check-tooling-usage-"));
    try {
      const git = (...a) => runShort("git", ["-C", dir, ...a], { encoding: "utf8", limit: 60 });
      const commit = (files, m) => {
        for (const [f, text] of Object.entries(files)) {
          mkdirSync(join(dir, f, ".."), { recursive: true });
          writeFileSync(join(dir, f), text);
        }
        git("add", "-A");
        git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", m);
      };
      git("init", "-q", "-b", "main");
      commit({ ...Object.fromEntries(TESTS.map((t) => [t.file, t.text])), ...before }, "base");
      commit(after, "change");
      return repoDiffTests(dir, "HEAD~1");
    } finally {
      removeTemp(dir);
    }
  };

  it("selects for one command's lines in the help-text module the tests reading help or naming it, no other command test", () => {
    expect(usageChange(USAGE(), USAGE(READER), hunksOf(USAGE(), USAGE(READER)))).toEqual({
      help: ["db reader"],
    });
    expect(
      repoDiff({ "loops/commands/usage.ts": USAGE() }, { "loops/commands/usage.ts": USAGE(READER) }),
    ).toEqual({
      mode: "narrow",
      tests: ["loops/db-reader.test.mjs", "loops/prd-help.test.mjs", "loops/shared/is-main-guards.test.mjs"],
    });
  });

  it("selects every test starting a command for the help-text module changed outside its text, or loops/commands/cli.ts", () => {
    const code = USAGE("", "\n  // one line a command");
    expect(usageChange(USAGE(), code, hunksOf(USAGE(), code))).toBeNull();
    expect(repoDiff({ "loops/commands/usage.ts": USAGE() }, { "loops/commands/usage.ts": code })).toEqual({
      mode: "narrow",
      tests: GUARDED,
    });
    expect(repoDiff({}, { "loops/commands/cli.ts": "export {};\n" })).toEqual({
      mode: "narrow",
      tests: GUARDED,
    });
    expect(scriptTests(["loops/commands/cli.ts"], TESTS, GUARDS).tests).toEqual(RUNS);
    expect(scriptTests(["loops/commands/usage.ts"], TESTS, GUARDS, [], null).tests).toEqual(RUNS);
  });

  it("selects every test starting a command for the converted commands' module, loops/commands/arms.ts (ddd-command-router-1-3)", () => {
    expect(repoDiff({}, { "loops/commands/arms.ts": "export {};\n" })).toEqual({
      mode: "narrow",
      tests: GUARDED,
    });
    expect(scriptTests(["loops/commands/arms.ts"], TESTS, GUARDS).tests).toEqual(RUNS);
  });
});

// RISA-2416: direct-messaging-1 changed loops/hub-ops.mjs (35 importers), loops/commands/usage.ts
// and loops/db-cli.mjs: 46 direct importers together, past the cap of 40, so the slice
// check dropped them all, store/db-cutover-messages.test.mjs among them.
describe("the slice check's direct importers past its cap (RISA-2416)", () => {
  const TESTS = [
    { file: "loops/store/db-cutover-messages.test.mjs", text: 'import { OPS } from "../hub-ops.mjs";\n' },
    { file: "loops/hub-messages.test.mjs", text: 'import { OPS } from "./hub-ops.mjs";\n' },
    { file: "loops/help.test.mjs", text: 'import { USAGE } from "./commands/usage.ts";\n' },
    ...["a", "b", "c"].map((n) => ({
      file: `loops/${n}.test.mjs`,
      text: 'import { tempDir } from "./test-support/test-temp.mjs";\n',
    })),
    { file: "loops/other.test.mjs", text: 'import { o } from "./other.mjs";\n' },
  ];
  const changed = ["loops/hub-ops.mjs", "loops/commands/usage.ts", "loops/test-support/test-temp.mjs"];

  it("keeps a subfolder test of a module under the cap when the sum passes it, dropping only a widely imported one's", () => {
    expect(diffTests(["loops/hub-ops.mjs"], TESTS, { guards: [] }).tests).toContain(
      "loops/store/db-cutover-messages.test.mjs",
    );
    expect(cappedImporters(changed, TESTS, 2)).toEqual({
      tests: [
        "loops/help.test.mjs",
        "loops/hub-messages.test.mjs",
        "loops/store/db-cutover-messages.test.mjs",
      ],
      dropped: 3,
      skipped: [],
    });
  });
});

// RISA-1802: a slice whose Check field names its files ran, for one loops/landing/land.sh
// change, its Check file and the 34 tests running landing/land.sh: 6 to 8 minutes of unit step
// against the quick check's 6-minute cutoff. Past the script cap those wait for CI.
describe("capScriptTests: a slice quick check's script tests under its cap (RISA-1802)", () => {
  const LAND = [
    ...Array.from({ length: 5 }, (_, i) => ({
      file: `loops/land-part${i}.test.mjs`,
      text: `// land's part ${i}`,
    })),
    { file: "loops/drain-land.test.mjs", text: `spawnSync("bash", [join(here, "land.sh"), "t"]);` },
  ];
  const OTHER = [
    {
      file: "loops/stack.test.mjs",
      text: `spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), "stack"]);`,
    },
    { file: "loops/drain.test.mjs", text: `import { drain } from "./drain.mjs";` },
  ];
  const PLATFORM = [{ test: "loops/platform.test.mjs", reads: /^loops\/[^/]+\.sh$/ }];
  const GUARD = { file: "loops/platform.test.mjs", text: "// every loops/*.sh" };
  const ALL = [...LAND, ...OTHER, GUARD];
  const RUN_LAND = [...LAND.map((t) => t.file), GUARD.file].sort();

  it("selects for loops/land.sh the tests running it and the guard, none of the rest", () => {
    const found = scriptTests(["loops/land.sh"], ALL, PLATFORM);
    expect(found.tests).toEqual(RUN_LAND);
    expect(capScriptTests(found, 12, PLATFORM)).toEqual({ ...found, capped: 0 });
  });

  it("past the cap keeps only the guard tests, saying how many runners it dropped", () => {
    const found = scriptTests(["loops/land.sh", "loops/land-queue-land.test.mjs"], ALL, PLATFORM);
    expect(capScriptTests(found, 5, PLATFORM)).toEqual({
      ...found,
      tests: ["loops/platform.test.mjs"],
      capped: 6,
    });
    expect(capScriptTests(found, 6, PLATFORM).tests).toEqual(RUN_LAND);
  });

  // RISA-3697: arms-check.test.mjs, testing ./arms-checkout.ts through bin/risa, was capped
  // with the tests that only start `check`, and the slice changing that file never ran it.
  it("past the cap keeps a front-door test naming the changed command file's basename", () => {
    const file = "loops/commands/arms-checkout.ts";
    const bin = (/** @type {string} */ extra) =>
      `${extra}spawnSync(join(ROOT, "bin", "risa"), ["check", "--quick"]);\n`;
    const tests = [
      {
        file: "loops/commands/arms-check.test.mjs",
        text: bin("// Tests ./arms-checkout.ts through bin/risa\n"),
      },
      // a longer name holding the basename is not it
      { file: "loops/arms-x.test.mjs", text: bin("// arms-checkout-plan's case\n") },
      ...Array.from({ length: 13 }, (_, i) => ({ file: `loops/word${i}.test.mjs`, text: bin("") })),
    ];
    const found = scriptTests([file], tests, [], [], null, [], () => true, new Map([[file, ["check"]]]));
    expect(found.tests).toHaveLength(15);
    const capped = capScriptTests(found, 12, []);
    expect(capped.tests).toEqual(["loops/commands/arms-check.test.mjs"]);
    expect(capped.capped).toBe(14);
  });

  it("selects none for a file no tooling test names", () => {
    const found = scriptTests(["loops/notes.txt"], ALL, PLATFORM);
    expect(capScriptTests(found, 12, PLATFORM).tests).toEqual([]);
  });

  it("leaves the CI selection, diffTests and the uncapped scriptTests, as it was", () => {
    expect(diffTests(["loops/land.sh"], ALL, { guards: PLATFORM })).toEqual({
      mode: "narrow",
      tests: RUN_LAND,
    });
    expect(scriptTests(["loops/land.sh"], ALL, PLATFORM).tests).toEqual(RUN_LAND);
    expect(GUARD_TESTS.some((g) => g.test === "loops/platform.test.mjs")).toBe(true);
  });

  it("the CLI adds the count it dropped only with --script-cap", () => {
    const dir = realpathSync(tempDir("check-tooling-cap-"));
    try {
      mkdirSync(join(dir, "loops"));
      writeFileSync(join(dir, "loops/land.sh"), "echo land\n");
      for (const t of LAND) writeFileSync(join(dir, t.file), t.text);
      runGroup("git", ["-C", dir, "init", "-q"], { limit: 60 });
      runGroup("git", ["-C", dir, "add", "."], { limit: 60 });
      const cli = new URL("./check-plan.mjs", import.meta.url).pathname;
      const run = (...a) =>
        runGroup("node", [cli, "--script-tests", "--repo", dir, ...a], {
          input: "loops/land.sh\n",
          encoding: "utf8",
          limit: 60,
        }).stdout;
      expect(run()).toBe(
        `narrow\n${LAND.map((t) => t.file)
          .sort()
          .join(" ")}\n\n`,
      );
      expect(run("--script-cap", "3")).toBe("narrow\n\n\n6\n");
      expect(run("--script-cap", "6").split("\n")[3]).toBe("0");
    } finally {
      removeTemp(dir);
    }
  });
});

// RISA-2393: a flag added to loops/job.mjs without its help line passed the slice check
// (prd-help.test.mjs reads job.mjs's USAGE by its path: no import or run reaches it) and
// failed at the landing's gate. A change to a command file's options or usage lines now
// selects the help tests naming it; a helper's change, or the command's logic alone, doesn't.
describe("the help tests of a command's changed options (RISA-2393)", () => {
  const JOB = (flag = "", body = "1") =>
    [
      `const USAGE = "usage: risa job list [--json${flag}]";`,
      "export function list(args) {",
      '  for (const a of args) if (a === "--json") continue;',
      ...(flag ? [`  for (const a of args) if (a === "${flag.trim()}") continue;`] : []),
      `  return ${body};`,
      "}",
      "",
    ].join("\n");
  // Split so this file's own text doesn't read as a help test importing usage.ts.
  const READS_USAGE = "import { usage } from " + '"./commands/usage.ts";\n';
  const BASE = {
    "loops/commands/routes.ts": [
      "export const routes = [",
      '  front("job", "dispatch", "loops/job.mjs", { help: "lines" }),',
      '  ts("wait", "checks", "loops/commands/arms.ts"),',
      "];",
      "",
    ].join("\n"),
    "loops/commands/usage.ts": "export const usage = () => '';\n",
    "loops/job.mjs": JOB(),
    "loops/fmt.mjs": 'export const fmt = (a) => (a === "--json" ? 1 : 0);\n',
    "loops/job.test.mjs": 'import { list } from "./job.mjs";\n',
    "loops/fmt.test.mjs": 'import { fmt } from "./fmt.mjs";\n',
    "loops/prd-help.test.mjs": READS_USAGE + 'usageIn("loops/job.mjs");\n',
    "loops/help-other.test.mjs": READS_USAGE + 'usageIn("loops/report.mjs");\n',
  };
  /** BASE committed, then AFTER over it: repoDiffTests and check-plan's --script-tests against BASE. */
  const picked = (after) => {
    const dir = realpathSync(tempDir("check-tooling-help-"));
    try {
      const git = (...a) => runShort("git", ["-C", dir, ...a], { encoding: "utf8", limit: 60 });
      const commit = (files, m) => {
        for (const [f, text] of Object.entries(files)) {
          mkdirSync(join(dir, f, ".."), { recursive: true });
          writeFileSync(join(dir, f), text);
        }
        git("add", "-A");
        git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", m);
      };
      git("init", "-q", "-b", "main");
      commit(BASE, "base");
      commit(after, "change");
      const tooling = repoDiffTests(dir, "HEAD~1");
      const cli = new URL("./check-plan.mjs", import.meta.url).pathname;
      const script = runGroup("node", [cli, "--script-tests", "--repo", dir, "--base", "HEAD~1"], {
        input: Object.keys(after).join("\n") + "\n",
        encoding: "utf8",
        limit: 60,
      });
      return {
        tooling: tooling?.mode === "narrow" ? tooling.tests : tooling,
        script: script.stdout.split("\n")[1],
      };
    } finally {
      removeTemp(dir);
    }
  };

  it("selects loops/prd-help.test.mjs for a flag added to loops/job.mjs, not for a helper's or the logic's change", () => {
    const flag = picked({ "loops/job.mjs": JOB(" --tail") });
    expect(flag.tooling).toContain("loops/prd-help.test.mjs");
    expect(flag.tooling).not.toContain("loops/help-other.test.mjs");
    expect(flag.script).toContain("loops/prd-help.test.mjs");
    // Both in one change: neither selects it.
    const other = picked({
      "loops/fmt.mjs": 'export const fmt = (a) => (a === "--tail" ? 1 : 0);\n',
      "loops/job.mjs": JOB("", "2"),
    });
    expect(other.tooling).toContain("loops/job.test.mjs");
    expect(other.tooling).not.toContain("loops/prd-help.test.mjs");
    expect(other.script).not.toContain("loops/prd-help.test.mjs");
  });
});

// RISA-2572: a move of a module ran every test reaching the files that only point at its
// new path (ddd-landing-context-3-2-1: 38 files, 780 s); a move reaches the moved
// file's own tests and its importers'.
describe("a move's tooling tests (RISA-2572)", () => {
  const BASE = {
    "loops/x.mjs": "export const x = 1;\n",
    // Lines enough for git to pair the move (at least half the file unchanged).
    "loops/a.mjs":
      'import { x } from "./x.mjs";\nexport const a = x;\nexport const a1 = 1;\nexport const a2 = 2;\n',
    "loops/b.mjs": 'import { a } from "./a.mjs";\nexport const b = a;\n',
    "loops/x.test.mjs": 'import { x } from "./x.mjs";\n',
    "loops/a.test.mjs": 'import { a } from "./a.mjs";\n',
    "loops/b.test.mjs": 'import { b } from "./b.mjs";\n',
  };
  /** loops/a.mjs moved to loops/sub/a.mjs, its importers following; EXTRA over that. */
  const MOVE = {
    "loops/a.mjs": null,
    "loops/sub/a.mjs": BASE["loops/a.mjs"].replace("./x.mjs", "../x.mjs"),
    "loops/b.mjs": BASE["loops/b.mjs"].replace("./a.mjs", "./sub/a.mjs"),
    "loops/a.test.mjs": BASE["loops/a.test.mjs"].replace("./a.mjs", "./sub/a.mjs"),
  };
  /** BASE committed, then AFTER over it (null: deleted): repoDiffTests against BASE. */
  const picked = (after) => {
    const dir = realpathSync(tempDir("check-tooling-move-"));
    try {
      const git = (...a) => runShort("git", ["-C", dir, ...a], { encoding: "utf8", limit: 60 });
      const commit = (files, m) => {
        for (const [f, text] of Object.entries(files)) {
          if (text === null) git("rm", "-q", f);
          else {
            mkdirSync(join(dir, f, ".."), { recursive: true });
            writeFileSync(join(dir, f), text);
          }
        }
        git("add", "-A");
        git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", m);
      };
      git("init", "-q", "-b", "main");
      commit(BASE, "base");
      commit(after, "change");
      return repoDiffTests(dir, "HEAD~1");
    } finally {
      removeTemp(dir);
    }
  };

  it("selects for a pure move only the moved module's own tests and its importers'", () => {
    expect(picked(MOVE)).toEqual({ mode: "narrow", tests: ["loops/a.test.mjs"] });
  });

  it("selects for a content change to a tooling module, moved or not, the tests it did before", () => {
    expect(picked({ "loops/b.mjs": BASE["loops/b.mjs"] + "export const c = 2;\n" })).toEqual({
      mode: "narrow",
      tests: ["loops/b.test.mjs"],
    });
    // The importer following the move changes more than the path: its importers' tests run.
    expect(picked({ ...MOVE, "loops/b.mjs": MOVE["loops/b.mjs"] + "export const c = 2;\n" })).toEqual({
      mode: "narrow",
      tests: ["loops/a.test.mjs", "loops/b.test.mjs"],
    });
    // The moved module changes beyond its paths: its old path, imported by none, runs them all.
    expect(picked({ ...MOVE, "loops/sub/a.mjs": MOVE["loops/sub/a.mjs"] + "export const d = 3;\n" })).toEqual(
      {
        mode: "full",
        unplaced: ["loops/a.mjs"],
      },
    );
  });

  it("counts a dotted call named like a moved module as code, not a path that follows the move", () => {
    const file = (from, to, removed, added) => ({
      from,
      to,
      similarity: from === to ? null : 100,
      removed,
      added,
      binary: false,
      created: false,
      deleted: false,
    });
    const moved = file("loops/config.mjs", "loops/cfg/config.mjs", [], []);
    expect(
      movesOf([moved, file("loops/a.mjs", "loops/a.mjs", ['config.get("x");'], ['config.delete("x");'])]),
    ).toEqual({ moved: [{ from: "loops/config.mjs", to: "loops/cfg/config.mjs" }], followers: [] });
    expect(
      movesOf([
        moved,
        file("loops/a.mjs", "loops/a.mjs", ['import "./config.mjs";'], ['import "./cfg/config.mjs";']),
      ]).followers,
    ).toEqual(["loops/a.mjs"]);
  });

  it("leaves a non-tooling change beside a move as it was: it runs them all", () => {
    expect(picked({ ...MOVE, "site/page.html": "<p>hi</p>\n" })).toEqual({
      mode: "full",
      unplaced: ["site/page.html"],
    });
  });
});

// RISA-2407: a Vitest whose progress line says every file is done, then stays quiet
// and writes its JSON report late (under load), or never.
describe("toolingStep's done-grace waits for a late report (RISA-2407)", () => {
  const LATE = `#!/bin/sh
for a; do case $a in --outputFile.json=*) out=\${a#--outputFile.json=};; esac; done
echo "Vitest: 2 of 2 test files done after 0m01s."
if [ -n "$STUB_LATE" ]; then
  sleep "$STUB_LATE"
  echo '{"success":true,"testResults":[]}' > "$out.tmp" && mv "$out.tmp" "$out"
fi
exec sleep 300
`;
  /** The step on a run reporting after AFTER seconds, or never, the grace GRACE seconds. */
  const late = async (after, grace) => {
    const vitest = join(root, "vitest-late");
    writeFileSync(vitest, LATE, { mode: 0o755 });
    process.env.RISA_TOOLING_DONE_GRACE = grace;
    if (after) process.env.STUB_LATE = after;
    else delete process.env.STUB_LATE;
    return toolingStep({ root, projects: ["t:unit"], vitest, load: () => null });
  };

  it(
    "passes a run whose report lands after the grace but within the longer bound",
    async () => {
      expect(await late("2", "1")).toBe(0);
    },
    scaledWait(30_000),
  );

  it(
    "fails a run that never writes its report",
    async () => {
      expect(await late("", "0.1")).toBe(1);
    },
    scaledWait(30_000),
  );
});

// A slice check whose selection is the whole tooling tests (RISA-3664): its own tests run
// here and CI's unit tier the rest, through a stub vitest and a stub risa on the PATH.
describe("a whole-suite selection goes to CI's unit tier (RISA-3664)", () => {
  const VITEST = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const out = args.find((a) => a.startsWith("--outputFile.json=")).split("=")[1];
fs.appendFileSync(process.env.STUB_CALLS, args.filter((a) => !a.startsWith("--") && a.endsWith(".mjs")).join(" ") + "\\n");
// The check leases held while this run runs, when asked (RISA-3674).
const dir = process.env.STUB_LEASE_DIR;
if (dir) {
  const held = fs.readdirSync(dir).filter((n) => /^\\d+$/.test(n) && fs.existsSync(dir + "/" + n + "/name"));
  fs.appendFileSync(process.env.STUB_LEASED, held.length + "\\n");
}
fs.writeFileSync(out, JSON.stringify({ testResults: [] }));
`;
  // CI's stub; with STUB_LEASE_SH, a second check take while it waits, and whether the check's record stays.
  const RISA = `#!/bin/sh
echo "$*" >> "$STUB_RISA_CALLS"
if [ -n "$STUB_LEASE_SH" ]; then
  if bash "$STUB_LEASE_SH" take check --wait 2 --pid $$ > /dev/null 2>&1; then echo took >> "$STUB_RISA_CALLS"; else echo queued >> "$STUB_RISA_CALLS"; fi
  [ ! -f "$STUB_RECORD" ] || echo recorded >> "$STUB_RISA_CALLS"
fi
exit "\${STUB_RISA_EXIT:-0}"
`;
  let dir, vitest, bin, risaCalls;
  const git = (...a) => runShort("git", ["-C", dir, ...a], { encoding: "utf8", limit: 60 });
  const commit = (m) => git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", m);

  beforeAll(() => {
    dir = realpathSync(tempDir("check-tooling-wide-"));
    git("init", "-q", "-b", "main");
    git("remote", "add", "origin", join(dir, "no-such-origin"));
    mkdirSync(join(dir, "loops"));
    writeFileSync(join(dir, "loops/nobody.sh"), "echo hi\n");
    writeFileSync(join(dir, "loops/a.test.mjs"), "// a\n");
    writeFileSync(join(dir, "loops/b.mjs"), "export const b = 1;\n");
    writeFileSync(join(dir, "loops/b.test.mjs"), `import { b } from "./b.mjs";\n`);
    git("add", "-A");
    commit("base");
    git("checkout", "-qb", "slice/t/1");
    writeFileSync(join(dir, "loops/nobody.sh"), "echo bye\n");
    writeFileSync(join(dir, "loops/a.test.mjs"), "// a, changed\n");
    commit("wide");
    git("checkout", "-qb", "slice/t/2", "main");
    writeFileSync(join(dir, "loops/b.mjs"), "export const b = 2;\n");
    commit("narrow");
    vitest = join(dir, "vitest-stub");
    writeFileSync(vitest, VITEST, { mode: 0o755 });
    bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "risa"), RISA, { mode: 0o755 });
    calls = join(dir, "calls");
    risaCalls = join(dir, "risa-calls");
  });
  afterAll(() => removeTemp(dir));

  /** toolingRun on BRANCH's diff against main, CI answering EXIT. */
  const run = async (branch, exit = "0", opts = {}) => {
    git("checkout", "-q", branch);
    writeFileSync(calls, "");
    writeFileSync(risaCalls, "");
    process.env.STUB_CALLS = calls;
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      STUB_RISA_CALLS: risaCalls,
      STUB_RISA_EXIT: exit,
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = await toolingRun({
        root: dir,
        projects: ["t:unit"],
        base: "main",
        ciRef: branch,
        vitest,
        env,
        ...opts,
      });
      const lines = (f) => readFileSync(f, "utf8").split("\n").slice(0, -1);
      return {
        code,
        runs: lines(calls),
        ci: lines(risaCalls),
        said: log.mock.calls.map((c) => String(c[0])),
      };
    } finally {
      log.mockRestore();
    }
  };

  it("runs only the diff's own tests here and takes CI's verdict for the rest", async () => {
    const r = await run("slice/t/1");
    expect(r.code).toBe(0);
    expect(r.runs).toEqual(["loops/a.test.mjs"]);
    expect(r.ci).toEqual(["ci run unit --ref slice/t/1 --wait 30"]);
    expect((await run("slice/t/1", "2")).code).toBe(2);
  });

  it("asks no CI run for a narrow selection", async () => {
    const r = await run("slice/t/2");
    expect(r.code).toBe(0);
    expect(r.runs).toEqual(["loops/b.test.mjs"]);
    expect(r.ci).toEqual([]);
  });

  it("runs the whole tooling tests here, saying why, when CI gives no verdict", async () => {
    const r = await run("slice/t/1", "5");
    expect(r.code).toBe(0);
    expect(r.runs).toEqual(["loops/a.test.mjs", ""]);
    expect(r.said.some((l) => l.includes("exited 5"))).toBe(true);
  });

  it("beats the check's lease-wait file while CI runs, so the wait is neither silence nor budget", async () => {
    const state = join(dir, "state");
    mkdirSync(state, { recursive: true });
    await run("slice/t/1", "0", { state });
    expect(readFileSync(join(state, "lease-wait"), "utf8")).toMatch(new RegExp(`^${process.pid} ci \\d+\n$`));
  });

  describe("the check's lease during CI's wait (RISA-3674)", () => {
    // The variable naming the lease root lease.sh reads, named once.
    const ROOT_VAR = "RISA_LEASE_ROOT";
    /** A check holding the one check lease as `lease.sh run` does: its env, root and RISA_LEASE_HELD. */
    const holding = async () => {
      const leases = realpathSync(tempDir("check-tooling-leases-"));
      const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        [ROOT_VAR]: leases,
        RISA_CHECK_SLOTS: "1",
        RISA_CHECK_SLOTS_MAX: "1",
        RISA_CHECK_SHORT_SLOTS: "0",
        RISA_LEASE_POLL: "0.1",
        RISA_CHECK_LOG: join(leases, "check-times.log"),
        RISA_RUN_LOG: join(leases, "run-log.jsonl"),
        RISA_MACHINE_CONFIG: "",
      };
      for (const k of [
        "RISA_LEASES",
        "RISA_LEASE_HELD",
        "RISA_CHECK_STATE",
        "RISA_LEASE_PRIORITY",
        "RISA_LEASE_EXPECT",
      ])
        delete env[k];
      const out = join(leases, "held");
      spawnGroup(
        "bash",
        [
          LEASE_SH,
          "run",
          "check",
          "--",
          "sh",
          "-c",
          'echo "$RISA_LEASE_HELD" > "$0.tmp"; mv "$0.tmp" "$0"; exec sleep 60',
          out,
        ],
        {
          env,
          stdio: "ignore",
          limit: 60,
        },
      );
      for (let i = 0; i < 200 && !existsSync(out); i++) await new Promise((r) => setTimeout(r, 50));
      const held = readFileSync(out, "utf8").trim();
      return { env, leases, held, pid: held.split(" ")[2] };
    };
    afterEach(() => {
      delete process.env.STUB_LEASE_DIR;
      delete process.env.STUB_LEASED;
    });

    it("gives the lease back for the wait, so a second take succeeds, and keeps CI's failures as the verdict", async () => {
      const h = await holding();
      expect(h.held).toMatch(/^check 1 \d+$/);
      const env = {
        ...h.env,
        STUB_LEASE_SH: LEASE_SH,
        STUB_RECORD: join(h.leases, "check/.unleased", h.pid, "name"),
      };
      const r = await run("slice/t/1", "2", {
        env: { ...env, STUB_RISA_CALLS: risaCalls, STUB_RISA_EXIT: "2" },
        lease: h.held,
      });
      expect(r.code).toBe(2);
      expect(r.ci).toEqual(["ci run unit --ref slice/t/1 --wait 30", "took", "recorded"]);
      removeTemp(h.leases);
    });

    it("takes a lease again when CI gives no verdict, so the whole tooling tests run under one", async () => {
      const h = await holding();
      process.env.STUB_LEASE_DIR = join(h.leases, "check");
      process.env.STUB_LEASED = join(h.leases, "leased");
      const r = await run("slice/t/1", "5", {
        env: { ...h.env, STUB_RISA_CALLS: risaCalls, STUB_RISA_EXIT: "5" },
        lease: h.held,
      });
      expect(r.code).toBe(0);
      expect(r.runs).toEqual(["loops/a.test.mjs", ""]);
      // The check's own lease for its own tests; then, given back, one taken again for the rest.
      expect(readFileSync(process.env.STUB_LEASED, "utf8")).toBe("1\n1\n");
      expect(existsSync(join(h.leases, "check/1/name")) || existsSync(join(h.leases, "check/2/name"))).toBe(
        false,
      );
      removeTemp(h.leases);
    });
  });

  it("keeps the whole tooling tests here when the check runs the browser harness", async () => {
    const r = await run("slice/t/1", "0", { harness: true });
    expect(r.ci).toEqual([]);
    expect(r.runs).toEqual([""]);
  });
});
