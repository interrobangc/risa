// check-digest.ts (slice-waits): a failed check's output as at most 30 lines on
// fixture output (fictional files): a Vitest failure in two files while the state's
// failed list holds five (and once a command string), seven failed files, an ESLint
// list with an empty step, a static output with a lint and a Prettier error, a
// typecheck error, nothing recognised, over-long input; and the CLI on an output file.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LIMITS, digest, formatOnly } from "./check-digest.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const LOG = "/work/.loops/.check-last.log";
const TEST_FILE = "pnpm exec vitest run";
const FORMAT = "pnpm exec prettier --write --ignore-unknown";

// One Vitest failure block: its FAIL line, an error of `size` lines, a location.
const failBlock = (file, test, size = 9, n = 1, of = 2) => [
  ` FAIL  |tooling:unit| ${file} > ${test}`,
  `AssertionError: expected 'plum' to be 'pear' // ${file}`,
  "",
  ...Array.from({ length: size - 1 }, (_, i) => `- line ${i + 1} of ${file}`),
  "",
  ` ❯ ${file}:12:5`,
  "     12|   expect(fruit).toBe('pear');",
  "",
  `⎯⎯⎯⎯⎯⎯⎯⎯[${n}/${of}]⎯`,
  "",
];
const vitest = (files) =>
  [
    " RUN  v5.1.0 /work",
    "",
    `⎯⎯⎯⎯⎯⎯⎯ Failed Tests ${files.length} ⎯⎯⎯⎯⎯⎯⎯`,
    "",
    ...files.flatMap((f, i) => [
      ...failBlock(f, `orchard > picks ${i}`, 9, i + 1, files.length),
      // A second failing test in the same file: never shown, the first is.
      ...failBlock(f, `orchard > later ${i}`, 2, i + 1, files.length),
    ]),
    "",
    ` Test Files  ${files.length} failed | 3 passed (${files.length + 3})`,
    "      Tests  4 failed | 20 passed (24)",
  ].join("\n");

const TWO = ["loops/orchard.test.mjs", "loops/grove.test.mjs"];
const FIVE = [...TWO, "loops/hedge.test.mjs", "loops/meadow.test.mjs", "loops/copse.test.mjs"];

const shape = (lines, step, exit) => {
  expect(lines.length).toBeLessThanOrEqual(LIMITS.lines);
  expect(lines[0]).toBe(`${step} failed (exit ${exit})`);
  expect(lines.at(-1)).toBe(`full log: ${LOG}`);
};

const testsCase = (failed) => {
  const lines = digest({
    output: vitest(TWO),
    step: "unit",
    exit: 1,
    failed,
    testFile: TEST_FILE,
    logPath: LOG,
  });
  shape(lines, "unit", 1);
  const fails = lines.filter((l) => l.trim().startsWith("FAIL "));
  expect(fails).toEqual([
    "  FAIL loops/orchard.test.mjs > orchard > picks 0",
    "  FAIL loops/grove.test.mjs > orchard > picks 1",
  ]);
  for (const f of TWO) {
    expect(lines).toContain(`    rerun: ${TEST_FILE} ${f}`);
    expect(lines).toContain(`    AssertionError: expected 'plum' to be 'pear' // ${f}`);
    expect(lines.filter((l) => l.includes(` of ${f}`))).toHaveLength(LIMITS.assertion - 1);
  }
  expect(lines.join("\n")).not.toMatch(/hedge|meadow|copse|later/);
};

describe("tests", () => {
  it("names only Vitest's failed files, each with its first failing test, six error lines and its rerun", () => {
    testsCase(FIVE);
  });

  it("does the same when the failed list holds the affected-tests command", () => {
    testsCase(["pnpm exec vitest related --run loops/orchard.mjs loops/grove.mjs"]);
  });

  it("lists five of seven failed files and how many more", () => {
    const seven = [...FIVE, "loops/thicket.test.mjs", "loops/spinney.test.mjs"];
    const lines = digest({ output: vitest(seven), step: "unit", exit: 1, testFile: TEST_FILE, logPath: LOG });
    shape(lines, "unit", 1);
    expect(lines.filter((l) => l.trim().startsWith("FAIL "))).toHaveLength(5);
    for (const f of FIVE) expect(lines).toContain(`    rerun: ${TEST_FILE} ${f}`);
    expect(lines.join("\n")).not.toMatch(/thicket|spinney/);
    expect(lines).toContain("  and 2 more files");
  });

  it("falls back on the failed list when Vitest names no failed file", () => {
    const output = ["Error: worker exited unexpectedly", " Test Files  1 failed (1)"].join("\n");
    const lines = digest({
      output,
      step: "unit",
      exit: 1,
      failed: ["loops/orchard.test.mjs", "pnpm exec vitest related --run loops/a.mjs"],
      testFile: TEST_FILE,
      logPath: LOG,
    });
    expect(lines).toContain(`    rerun: ${TEST_FILE} loops/orchard.test.mjs`);
    expect(lines).toContain("    rerun: pnpm exec vitest related --run loops/a.mjs");
  });
});

const eslint = (count) =>
  [
    "",
    "/work/loops/orchard.mjs",
    ...Array.from(
      { length: count },
      (_, i) => `  ${i + 3}:7  error  'pear${i}' is assigned a value but never used  no-unused-vars`,
    ),
    "  40:1  error  Parsing error: Unexpected token }",
    "",
    `✖ ${count + 1} problems (${count + 1} errors, 0 warnings)`,
    "",
  ].join("\n");
const prettier = [
  "Checking formatting...",
  "[warn] loops/grove.mjs",
  "[warn] plans/orchard-plan.md",
  "[warn] Code style issues found in 2 files. Run Prettier with --write to fix.",
].join("\n");

describe("static", () => {
  it("gives an ESLint list as file:line rule message lines, at most ten, with an empty step", () => {
    const lines = digest({ output: eslint(12), step: "", exit: 1, logPath: LOG });
    shape(lines, "check", 1);
    expect(lines[1]).toBe("lint:");
    expect(lines[2]).toBe(
      "  /work/loops/orchard.mjs:3 no-unused-vars 'pear0' is assigned a value but never used",
    );
    expect(lines.filter((l) => l.startsWith("  /work/"))).toHaveLength(LIMITS.lint);
    expect(lines).toContain("  and 3 more problems");
  });

  it("gives a parse error with no rule", () => {
    const lines = digest({ output: eslint(1), step: "static", exit: 1, logPath: LOG });
    expect(lines).toContain("  /work/loops/orchard.mjs:40 Parsing error: Unexpected token }");
  });

  it("gives a Prettier list's files and the format command with them", () => {
    const lines = digest({ output: prettier, step: "static", exit: 2, formatCmd: FORMAT, logPath: LOG });
    shape(lines, "static", 2);
    expect(lines.slice(1, -1)).toEqual([
      "format:",
      "  loops/grove.mjs",
      "  plans/orchard-plan.md",
      `  run: ${FORMAT} loops/grove.mjs plans/orchard-plan.md`,
    ]);
  });

  it("gives both sections from a static output with a lint and a Prettier error", () => {
    const lines = digest({
      output: `${prettier}\n${eslint(1)}`,
      step: "static",
      exit: 1,
      formatCmd: FORMAT,
      logPath: LOG,
    });
    shape(lines, "static", 1);
    expect(lines).toContain("lint:");
    expect(lines).toContain(
      "  /work/loops/orchard.mjs:3 no-unused-vars 'pear0' is assigned a value but never used",
    );
    expect(lines).toContain("format:");
    expect(lines).toContain(`  run: ${FORMAT} loops/grove.mjs plans/orchard-plan.md`);
  });

  it("gives a typecheck failure's first five error lines", () => {
    const output = [
      "> tsc --noEmit",
      "",
      ...Array.from(
        { length: 7 },
        (_, i) =>
          `src/orchard.ts(${i + 1},5): error TS2322: Type 'string' is not assignable to type 'Pear${i}'.`,
      ),
      "Found 7 errors in 1 file.",
    ].join("\n");
    const lines = digest({ output, step: "static", exit: 2, logPath: LOG });
    shape(lines, "static", 2);
    expect(lines[1]).toBe("typecheck:");
    expect(lines.slice(2, 7)).toEqual(
      Array.from(
        { length: 5 },
        (_, i) =>
          `  src/orchard.ts(${i + 1},5): error TS2322: Type 'string' is not assignable to type 'Pear${i}'.`,
      ),
    );
    expect(lines.join("\n")).not.toMatch(/Pear5/);
  });
});

describe("the rest", () => {
  it("gives the last 20 lines when nothing is recognised", () => {
    const output = `${Array.from({ length: 50 }, (_, i) => `step ${i} of the orchard hook`).join("\n")}\n\n`;
    const lines = digest({ output, step: "check", exit: 3, logPath: LOG });
    shape(lines, "check", 3);
    expect(lines.length).toBe(LIMITS.tail + 2);
    expect(lines.at(-2)).toBe("step 49 of the orchard hook");
    expect(lines).not.toContain("step 30 of the orchard hook");
  });

  it("keeps any input to 30 lines, the first the step and code, the last the log", () => {
    const seven = [...FIVE, "loops/thicket.test.mjs", "loops/spinney.test.mjs"];
    const typeErrors = Array.from({ length: 9 }, (_, i) => `src/a.ts(${i},1): error TS1005: ';' expected.`);
    const output = [typeErrors.join("\n"), eslint(30), prettier, vitest(seven), "x".repeat(5000)].join("\n");
    const lines = digest({
      output,
      step: "static",
      exit: 1,
      testFile: TEST_FILE,
      formatCmd: FORMAT,
      logPath: LOG,
    });
    shape(lines, "static", 1);
    expect(lines).toHaveLength(LIMITS.lines);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(LIMITS.width + 4);
  });
});

describe("formatOnly (RISA-3204)", () => {
  it("holds for a Prettier list alone, not beside a lint problem or a Vitest FAIL line; the CLI exits by it", () => {
    expect(formatOnly(prettier)).toBe(true);
    expect(formatOnly([eslint(1), prettier].join("\n"))).toBe(false);
    expect(formatOnly([prettier, vitest(TWO)].join("\n"))).toBe(false);
    const dir = testTempDir("check-digest-format-");
    const exit = (output) => {
      writeFileSync(join(dir, "out"), output);
      const args = [join(HERE, "check-digest.ts"), "--format-only", "--out", join(dir, "out")];
      return runGroup(process.execPath, args, { encoding: "utf8" }).status;
    };
    expect([exit(prettier), exit([eslint(1), prettier].join("\n"))]).toEqual([0, 1]);
  });
});

// static-all.ts's output (RISA-3851): a section per script, the failed ones marked,
// and a last line naming every failed script.
const staticAll = (sections) =>
  [
    ...sections.flatMap(([script, out, code]) => [
      `── static: ${script} ──`,
      ...(out ? [out] : []),
      ...(code ? [`── static: ${script} failed (exit ${code}) ──`] : []),
    ]),
    `static failed: ${sections
      .filter(([, , code]) => code)
      .map(([script]) => script)
      .join(", ")}`,
  ].join("\n");
const HEADINGS = "loops/docs/orchard.md: heading 'Picking' is gone; add it to CHANGELOG.md's Unreleased";

describe("static-all's output (RISA-3851)", () => {
  it("gives format and a later failed script's own section, and is not format-only", () => {
    const output = staticAll([
      ["format:check", prettier, 1],
      ["lint", "", 0],
      ["docs:headings", HEADINGS, 1],
      ["contexts", "contexts: 9 crossing imports", 0],
    ]);
    const lines = digest({ output, step: "static", exit: 1, formatCmd: FORMAT, logPath: LOG });
    shape(lines, "static", 1);
    expect(lines).toContain("format:");
    expect(lines).toContain("docs:headings:");
    expect(lines).toContain(`  ${HEADINGS}`);
    expect(lines.join("\n")).not.toMatch(/crossing imports/);
    expect(formatOnly(output)).toBe(false);
  });

  it("is format-only when format:check is the one failed script", () => {
    const output = staticAll([
      ["format:check", prettier, 1],
      ["docs:headings", "", 0],
    ]);
    expect(formatOnly(output)).toBe(true);
    expect(digest({ output, exit: 1, logPath: LOG })).not.toContain("format:check:");
  });
});

describe("the CLI", () => {
  it("prints the same lines from an output file", () => {
    const dir = testTempDir("check-digest-");
    const out = join(dir, "out");
    writeFileSync(out, vitest(TWO));
    const r = runGroup(
      process.execPath,
      [
        join(HERE, "check-digest.ts"),
        ...["--out", out, "--step", "unit", "--exit", "1", "--failed", FIVE.join(",")],
        ...["--test-file", TEST_FILE, "--format", FORMAT, "--log", LOG],
      ],
      { encoding: "utf8" },
    );
    expect(r.status).toBe(0);
    const want = digest({
      output: vitest(TWO),
      step: "unit",
      exit: "1",
      failed: FIVE,
      testFile: TEST_FILE,
      formatCmd: FORMAT,
      logPath: LOG,
    });
    expect(r.stdout).toBe(`${want.join("\n")}\n`);
  });
});
