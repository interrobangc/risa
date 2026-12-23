// check-hook.sh's bound on one changed file's importing tests (RISA_IMPORTER_BOUND).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { sampleData } from "./sample-project/repo.mjs";
import { hookBox, makeRepo, named } from "./test-support/check-hook-fixture.ts";
import { runShort } from "./test-support/test-temp.mjs";

const { hook, root } = hookBox("check-hook.sh");

describe("a slice check's importer bound, per file, through the hook (RISA-2640)", () => {
  // The slice changes src/wide.mjs, whose own test and four others reach it (w4 through
  // src/wmid.mjs), past a bound of 2, and src/narrow.mjs, which n1 imports and n2 reaches
  // through src/nmid.mjs, within it; slice 2 also moves src/solo.mjs, slice 3 src/mod.mjs,
  // which its own test and 20 others import. The repo's loops/importer-tests.ts runs the
  // real module, made to fail on $STUB_FAIL's read: `moves` hands it a ref git can't read,
  // `bound` a cap it refuses.
  const MOVED = Array.from({ length: 20 }, (_, i) => `src/m${String(i).padStart(2, "0")}.test.mjs`);
  const MOD_TESTS = ["src/mod.test.mjs", ...MOVED];
  const PLAN =
    "# T plan\n\n## Slice 1: two modules\n\nStack: no · Reads: a · Tests: unit\n\n" +
    "## Slice 2: two modules and a move\n\nStack: no · Reads: a · Tests: unit\n";
  const WRAPPER = [
    'export * from "./importer-tests.real.ts";',
    'import { spawnSync } from "node:child_process";',
    'import { readFileSync } from "node:fs";',
    'import { isMain } from "./shared/is-main.mjs";',
    "if (isMain(import.meta.url)) {",
    "  const args = process.argv.slice(2);",
    "  const fail = process.env.STUB_FAIL;",
    '  const mode = args.includes("--moves") ? "moves" : args.includes("--bound") ? "bound" : "";',
    "  if (fail && fail === mode) {",
    '    const at = args.indexOf(mode === "bound" ? "--cap" : "--moves");',
    '    args[at + 1] = mode === "bound" ? "x" : "no-such-ref";',
    "  }",
    '  const real = new URL("./importer-tests.real.ts", import.meta.url).pathname;',
    '  const r = spawnSync(process.execPath, [real, ...args], { input: readFileSync(0), stdio: ["pipe", "inherit", "inherit"] });',
    "  process.exit(r.status ?? 1);",
    "}",
    "",
  ].join("\n");
  const LIST = [
    "src/n1.test.mjs",
    "src/n2.test.mjs",
    "src/w1.test.mjs",
    "src/w2.test.mjs",
    "src/w3.test.mjs",
    "src/w4.test.mjs",
    "src/wide.test.mjs",
  ];
  // Guard tests (check-plan.mjs GUARD_TESTS) that slice 4's prompt words select by their
  // reads: three of them, past the bound of 2 (RISA-2131).
  const GUARDS = [
    "loops/roles/prompt.test.mjs",
    "loops/checks/duplicate-rules.test.mjs",
    "loops/shared/prompt-text.test.mjs",
  ];
  let dir, base;
  const git = (...a) => runShort("git", ["-C", dir, ...a], { encoding: "utf8" });
  beforeAll(() => {
    dir = join(root, "bound");
    makeRepo(dir, {
      files: {
        ...sampleData(),
        "work/plans/t-plan.md": PLAN,
        "related.sh": [
          "#!/bin/sh",
          'if [ "$2" = list ]; then echo "$STUB_LIST" | tr , "\\n" | sed "s/^/[tools:unit] /"; exit 0; fi',
          "shift 3",
          'echo "affected: $*"',
          "",
        ].join("\n"),
        "src/wide.mjs": "export const wide = 1;\n",
        "src/wmid.mjs": 'export { wide } from "./wide.mjs";\n',
        "src/narrow.mjs": "export const narrow = 1;\n",
        "src/nmid.mjs": 'export { narrow } from "./narrow.mjs";\n',
        "src/solo.mjs": "export const solo = 1;\n",
        "src/wide.test.mjs": 'import { wide } from "./wide.mjs";\n',
        "src/w1.test.mjs": 'import { wide } from "./wide.mjs";\n',
        "src/w2.test.mjs": 'import { wide } from "./wide.mjs";\n',
        "src/w3.test.mjs": 'import { wide } from "./wide.mjs";\n',
        "src/w4.test.mjs": 'import { wide } from "./wmid.mjs";\n',
        "src/n1.test.mjs": 'import { narrow } from "./narrow.mjs";\n',
        "src/n2.test.mjs": 'import { narrow } from "./nmid.mjs";\n',
        "src/mod.mjs": "export const mod = 1;\n",
        ...Object.fromEntries(MOD_TESTS.map((t) => [t, 'import { mod } from "./mod.mjs";\n'])),
        ...Object.fromEntries(GUARDS.map((g) => [g, "// a guard\n"])),
      },
    });
    const cfg = JSON.parse(readFileSync(join(dir, "risa.json"), "utf8"));
    Object.assign(cfg.commands, {
      staticCheck: "true",
      testFile: "echo test file:",
      affectedTests: "sh related.sh vitest related --run",
    });
    writeFileSync(join(dir, "risa.json"), JSON.stringify(cfg));
    const real = join(dir, "loops/importer-tests.ts");
    writeFileSync(join(dir, "loops/importer-tests.real.ts"), readFileSync(real, "utf8"));
    writeFileSync(real, WRAPPER);
    git("add", "-A");
    git("commit", "-qm", "config");
    base = git("rev-parse", "HEAD").stdout.trim();
    git("checkout", "-q", "-B", "part/t/1");
    writeFileSync(join(dir, "src/wide.mjs"), "export const wide = 2;\n");
    writeFileSync(join(dir, "src/narrow.mjs"), "export const narrow = 2;\n");
    git("commit", "-qam", "the slice");
    git("checkout", "-q", "-B", "part/t/2");
    mkdirSync(join(dir, "src/lib"));
    git("mv", "src/solo.mjs", "src/lib/solo.mjs");
    git("commit", "-qm", "a move");
    git("checkout", "-q", "-B", "part/t/3", base);
    mkdirSync(join(dir, "src/lib"));
    git("mv", "src/mod.mjs", "src/lib/mod.mjs");
    for (const t of MOD_TESTS) writeFileSync(join(dir, t), 'import { mod } from "./lib/mod.mjs";\n');
    git("commit", "-qam", "a widely imported move");
    git("checkout", "-q", "-B", "part/t/4", "part/t/1");
    writeFileSync(join(dir, "loops/roles/words/fixture-guarded.md"), "A prompt's words.\n");
    git("add", "-A");
    git("commit", "-qm", "prompt words the guards read");
  });
  const on = (branch, args, extra = {}) => {
    git("checkout", "-q", branch);
    return hook(args, { STUB_LIST: LIST.join(","), RISA_IMPORTER_BOUND: "2", ...extra }, dir, dir);
  };
  const PAST = ["src/w2.test.mjs", "src/w3.test.mjs", "src/w4.test.mjs"];
  // narrow's transitive n2 stays; wide keeps its own test and the first of the rest.
  const NARROWED = ["src/n1.test.mjs", "src/n2.test.mjs", "src/w1.test.mjs", "src/wide.test.mjs"];
  const FULL = ["src/lib/solo.mjs", "src/narrow.mjs", "src/wide.mjs"];
  // The tests the hook's own lines name (the stub's affected line left out): those it
  // leaves to CI.
  const left = (/** @type {string} */ out) =>
    named(
      out
        .split("\n")
        .filter((l) => !l.startsWith("affected:"))
        .join("\n"),
    )
      .filter((f) => f.includes(".test."))
      .sort();
  // The hook's stderr lines naming importer-tests.ts: its word on a failed read.
  const why = (/** @type {string} */ err) =>
    err.split("\n").filter((l) => named(l).includes("importer-tests.ts"));

  // A case runs the hook once, a run being 2 s and more on a busy machine (RISA-3773).
  it.each([
    ["two modules' change", "part/t/1"],
    ["the change and a move", "part/t/2"],
  ])(
    "within the cap, keeps the file under the bound whole and names every test it drops: %s",
    (_what, branch) => {
      const r = on(branch, ["slice", base, "0"]);
      expect(r.status, r.err).toBe(0);
      expect(r.affected).toEqual(NARROWED);
      expect(left(r.out)).toEqual(PAST);
    },
  );

  // Slice 2 holds slice 1's change, so its count proves both.
  it.each([
    ["the files kept within the bound, a move beside them", "part/t/2", LIST, 4],
    ["a widely imported move's own test and followers (RISA-3535)", "part/t/3", MOD_TESTS, 3],
  ])("--files counts %s", (_what, branch, list, count) => {
    const r = on(branch, ["--files", "slice", base, "0"], { STUB_LIST: list.join(",") });
    expect(r.count).toBe(count);
  });

  it("keeps the guard tests a change selects though `named` passes the bound (RISA-2131)", () => {
    const r = on("part/t/4", ["slice", base, "0"]);
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toEqual(expect.arrayContaining(GUARDS));
  });

  it("runs a widely imported move's own test and at most the bound of its 20 test followers, naming the rest (RISA-3535)", () => {
    const extra = { STUB_LIST: MOD_TESTS.join(",") };
    const r = on("part/t/3", ["slice", base, "0"], extra);
    expect(r.status, r.err).toBe(0);
    expect(r.affected).toContain("src/mod.test.mjs");
    expect(r.affected).toHaveLength(3);
    expect([...(r.affected ?? []), ...left(r.out)].sort()).toEqual([...MOD_TESTS].sort());
  });

  it("falls back to the full list when the moves read fails, saying why once", () => {
    const r = on("part/t/2", ["slice", base, "0"], { STUB_FAIL: "moves", RISA_IMPORTER_BOUND: "40" });
    expect(r.status, r.err).toBe(0);
    expect(why(r.err)).toHaveLength(1);
    expect(r.affected).toEqual(FULL);
  });

  it("falls back to the full list when the bound fails, saying why", () => {
    const r = on("part/t/1", ["slice", base, "0"], { STUB_FAIL: "bound" });
    expect(r.status, r.err).toBe(0);
    expect(why(r.err)).not.toEqual([]);
    expect(left(r.out)).toEqual([]);
    expect(r.affected).toEqual(["src/narrow.mjs", "src/wide.mjs"]);
  });
});
