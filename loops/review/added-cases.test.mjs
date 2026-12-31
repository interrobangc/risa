// Which cases a diff adds (added-cases.ts), on diffs git makes of two versions of a made-up file.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { runShort, tempDir } from "../test-support/test-temp.mjs";
import { addedCases } from "./added-cases.ts";

let tmp;
beforeAll(() => {
  tmp = tempDir("added-cases-");
});

const WHOLE = 10_000;
/** What git's diff of the files WAS and NOW (path → lines) adds, CONTEXT lines shown round a change. */
const added = (was, now, context = WHOLE) => {
  const root = mkdtempSync(join(tmp, "d-"));
  for (const [side, files] of [
    ["a", was],
    ["b", now],
  ])
    for (const [path, lines] of Object.entries(files)) {
      mkdirSync(dirname(join(root, side, path)), { recursive: true });
      writeFileSync(join(root, side, path), `${lines.join("\n")}\n`);
    }
  const args = ["diff", "--no-index", "--no-prefix", `--unified=${context}`, "a", "b"];
  const r = runShort("git", ["-C", root, ...args], { encoding: "utf8" });
  if (r.status !== 0 && r.status !== 1) throw new Error(r.stderr);
  return addedCases(r.stdout);
};
const T = "x.test.mjs";
/** The titles, rows in brackets, of what one file's change from WAS to NOW adds; a maybe ends in "?". */
const told = (was, now, context) =>
  added({ [T]: was }, { [T]: now }, context).map(
    (c) => `${c.title}${c.row ? `[${c.row}]` : ""}${c.maybe ? "?" : ""}`,
  );

const suite = (name, ...body) => [`describe("${name}", () => {`, ...body.map((l) => `  ${l}`), "});"];
const one = (title) => [`it("${title}", () => {`, "  expect(1).toBe(1);", "});"];

it("lists a new case however it is written, and none of a changed body, a helper or a file that is no test", () => {
  const was = suite("s", ...one("old"));
  const now = [
    "const helper = (it) => it;",
    ...suite(
      "s",
      'it("old", () => {',
      "  expect(2).toBe(2);",
      "  for (const x of [1, 2]) {",
      "    expect(x).toBeTruthy();",
      "  }",
      "});",
      'it.skipIf(process.env.A === ")")("skips", () => {});',
      "it(",
      '  "on the next line",',
      "  () => {},",
      ");",
      "test.each([",
      '  ["a", 1],',
      '  ["b", 2],',
      '])("each %s", () => {});',
      "for (const n of [1, 2]) it(`loop ${n}`, () => {});",
      "it(name, () => {});",
      'if (/re/.test("x")) test.describe("no case", () => {});',
    ),
  ];
  expect(added({ [T]: was, "x.mjs": [] }, { [T]: now, "x.mjs": one("not a test file") })).toEqual(
    ["skips", "on the next line", "each %s", "loop ${n}", "name"].map((title) => ({
      file: T,
      suite: "s",
      title,
    })),
  );
});

it("a case moved in its file and suite isn't new; retitled, copied, or moved to another suite or file it is", () => {
  const both = [...suite("s", ...one("a"), ...one("b")), ...suite("t", ...one("c"))];
  const moved = [...suite("s", ...one("b"), ...one("a")), ...suite("t", ...one("c"))];
  expect(told(both, moved)).toEqual([]);
  expect(told(both, [...suite("s", ...one("a2"), ...one("b")), ...suite("t", ...one("c"))])).toEqual(["a2"]);
  expect(
    told(both, [...suite("s", ...one("b"), ...one("a"), ...one("a")), ...suite("t", ...one("c"))]),
  ).toEqual(["a"]);
  expect(
    added({ [T]: both }, { [T]: [...suite("s", ...one("b")), ...suite("t", ...one("c"), ...one("a"))] }),
  ).toEqual([{ file: T, suite: "t", title: "a" }]);
  const other = "y.test.mjs";
  const files = added(
    { [T]: suite("s", ...one("a"), ...one("b")), [other]: suite("s", ...one("c")) },
    { [T]: suite("s", ...one("b")), [other]: suite("s", ...one("c"), ...one("a")) },
  );
  expect(files).toEqual([{ file: other, suite: "s", title: "a" }]);
});

it("lists a row added to an old case's table, inline, named, wrapped, nested or on one line, and not one moved", () => {
  const each = (...rows) => ["it.each([", ...rows.map((r) => `  ${r},`), '])("case %s", () => {});'];
  expect(told(each('["a", 1]', '["b", 2]'), each('["b", 2]', '["a", 1]', '["c", 3]'))).toEqual([
    'case %s[["c", 3]]',
  ]);
  const named = (open, close, ...rows) => [
    `const ROWS = ${open}`,
    ...rows.map((r) => `  ${r},`),
    close,
    ...suite("s", "it.each(ROWS)(", '  "case %s",', "  () => {},", ");"),
  ];
  expect(told(named("[", "];", '"a"'), named("[", "];", '"a"', "{ b: 1 }"))).toEqual(["case %s[{ b: 1 }]"]);
  expect(
    told(
      named("/** @type {string[]} */ ([", "]);", '"a"'),
      named("/** @type {string[]} */ ([", "]);", '"a"', '"b"'),
    ),
  ).toEqual(['case %s["b"]']);
  const suites = (...rows) => [
    "describe.each([",
    ...rows.map((r) => `  ${r},`),
    '])("in %s", () => {',
    '  it("case", () => {});',
    "});",
  ];
  expect(told(suites('"a"'), suites('"a"', '"b"'))).toEqual(['["b"]']);
  expect(told(['it.each(["a"])("t %s", () => {});'], ['it.each(["a", "b"])("t %s", () => {});'])).toEqual([
    't %s["b"]',
  ]);
});

it("lists a row added to a loop that makes cases, and none to data no case is made of", () => {
  const loop = (...rows) => [
    "for (const [how, n] of [",
    ...rows.map((r) => `  ${r},`),
    "]) {",
    "  it(`ends ${how}`, () => {});",
    "}",
    "const FILES = [",
    ...rows.map((r) => `  ${r},`),
    "];",
    'it("reads the files", () => {',
    "  expect(FILES).toHaveLength(1);",
    "  const local = [",
    ...rows.map((r) => `    ${r},`),
    "  ];",
    "});",
  ];
  expect(told(loop('["a", 1]'), loop('["a", 1]', '["b", 2]'))).toEqual(['ends ${how}[["b", 2]]']);
  const byName = (...rows) => [
    "const STEPS = {",
    ...rows.map((r) => `  ${r}: ["x"],`),
    "};",
    "for (const step of Object.keys(STEPS)) {",
    "  it(`resumes from ${step}`, () => {});",
    "}",
  ];
  expect(told(byName("a"), byName("a", "b"))).toEqual(['resumes from ${step}[b: ["x"]]']);
});

it("names every case a table feeds, and a loop's on one line that grew", () => {
  const fed = (...rows) => [
    `const PROGRAMS = [${rows.join(", ")}];`,
    'it.each(PROGRAMS)("starts %s", () => {});',
    'it.each(PROGRAMS)("ends %s", () => {});',
    "for (const p of PROGRAMS) {",
    "  it(`reads ${p}`, () => {});",
    "  it(`writes ${p}`, () => {});",
    "}",
  ];
  const row = '["b"]';
  expect(told(fed('"a"'), fed('"a"', '"b"'))).toEqual(
    ["starts %s", "ends %s", "reads ${p}", "writes ${p}"].map((t) => t + row),
  );
  const line = (list, body = "") => [
    `for (const n of ${list}) it(\`loop \${n}\`, () => {${body}});`,
    `${list}.forEach((n) => it(\`each \${n}\`, () => {${body}}));`,
  ];
  expect(told(line("[1, 2]"), line("[1, 2, 3, 4]"))).toEqual([
    "loop ${n}[3]",
    "loop ${n}[4]",
    "each ${n}[3]",
    "each ${n}[4]",
  ]);
  expect(told(line("[1, 2]"), line("[1, 2]", " run(); "))).toEqual([]);
});

it("a row moved to another case's table is new there; one laid out otherwise is not", () => {
  const two = (first, second) => [
    ...suite("s", "it.each([", ...first.map((r) => `  ${r},`), '])("one %s", () => {});'),
    ...suite("s", "it.each([", ...second.map((r) => `  ${r},`), '])("two %s", () => {});'),
  ];
  expect(told(two(['"a"', '"no hub"'], ['"b"']), two(['"a"'], ['"b"', '"no hub"']))).toEqual([
    'two %s["no hub"]',
  ]);
  const laid = (...lines) => ["it.each([", ...lines.map((l) => `  ${l}`), '])("t %s", () => {});'];
  expect(told(laid('["a", 1],'), laid("[", '  "a",', "  1, // one", "],"))).toEqual([]);
  expect(told(laid('["a", 1],'), ['it.each([["a", 1]])("t %s", () => {});'])).toEqual([]);
  // Space in a string is no layout.
  expect(told(laid('["a", ""],'), laid('["a", " "],'))).toEqual(['t %s[["a", " "]]']);
});

it("finds a row in a suite whose callback stands on a line of its own, and none in a helper's table there", () => {
  const file = (...names) => [
    "describe(",
    '  "a suite with a long title",',
    "  () => {",
    '    it.each([["a"]' + names.map((n) => `, ["${n}"]`).join("") + '])("t %s", () => {});',
    "    const made = () => {",
    "      const parts = [",
    ...names.map((n) => `        "${n}",`),
    "      ];",
    "      return parts;",
    "    };",
    "  },",
    ");",
  ];
  expect(told(file(), file("b"))).toEqual(['t %s[["b"]]']);
});

it("finds the rows of a suite's table over several lines, and of a list joined to a table", () => {
  const suites = (...names) => [
    "describe.each([",
    '  ["x", 1],',
    "])(",
    '  "a suite of %s",',
    "  (x, y) => {",
    '    it.each([["a"]' + names.map((n) => `, ["${n}"]`).join("") + '])("t %s", () => {});',
    "  },",
    ");",
  ];
  expect(told(suites(), suites("b"))).toEqual(['t %s[["b"]]']);
  const joined = (more) => [`it.each(["a", "b"]${more})("t %s", () => {});`];
  expect(told(joined(""), joined('.concat(["c", "d"])'))).toEqual(['t %s["c"]', 't %s["d"]']);
});

it("lists no row of a list in a function declared in a suite's body", () => {
  const helper = (...names) => [
    'describe("s", () => {',
    "  function made() {",
    "    const ROWS = [",
    ...names.map((n) => `      "${n}",`),
    "    ];",
    "    return ROWS;",
    "  }",
    '  it.each(ROWS)("t %s", () => {});',
    "});",
  ];
  expect(told(helper("a"), helper("a", "b"))).toEqual([]);
});

it("tells the tables of two functions apart, though both go by one name", () => {
  const file = (made, data) => [
    'describe("s", () => {',
    "  function register() {",
    `    const ROWS = [${made}];`,
    '    it.each(ROWS)("row %s", () => {});',
    "  }",
    "  function suites() {",
    `    const ROWS = [${made}];`,
    '    describe.each(ROWS)("a suite of %s", () => {});',
    "  }",
    "  function data() {",
    `    const ROWS = [${data}];`,
    "    return ROWS;",
    "  }",
    "});",
  ];
  expect(told(file('"a"', '"x"'), file('"a"', '"x", "y"'))).toEqual([]);
  expect(told(file('"a"', '"x"'), file('"a", "b"', '"x"'))).toHaveLength(2);
});

it("tells two functions of one name apart, each in a suite of its own", () => {
  const file = (made, data) => [
    'describe("s", () => {',
    "  function register() {",
    `    const ROWS = [${made}];`,
    '    it.each(ROWS)("row %s", () => {});',
    "  }",
    "});",
    'describe("t", () => {',
    "  function register() {",
    `    const ROWS = [${data}];`,
    "    return ROWS;",
    "  }",
    "});",
  ];
  expect(told(file('"a"', '"x"'), file('"a"', '"x", "y"'))).toEqual([]);
  expect(told(file('"a"', '"x"'), file('"a", "b"', '"x"'))).toHaveLength(1);
});

it("finds the row of a table in a function that makes the cases itself, whatever its form", () => {
  const list = (names) => names.map((n) => `"${n}"`).join(", ");
  const forms = {
    call: (...names) => [`    it.each([${list(names)}])("row %s", () => {});`],
    lines: (...names) => [
      "    it.each([",
      ...names.map((n) => `      "${n}",`),
      '    ])("row %s", () => {});',
    ],
    named: (...names) => [`    const ROWS = [${list(names)}];`, '    it.each(ROWS)("row %s", () => {});'],
    loop: (...names) => [`    for (const n of [${list(names)}])`, "      it(`row %s`, () => {});"],
  };
  for (const [form, body] of Object.entries(forms))
    for (const open of ["  function register() {", "  const register = () => {"]) {
      const file = (...names) => [
        'describe("s", () => {',
        open,
        ...body(...names),
        "  }",
        "  register();",
        "});",
      ];
      expect(told(file("a"), file("a", "b")), form + open).toEqual(['row %s["b"]']);
    }
});

it("reads past a regex, a comment or a division with a quote or a bracket in it", () => {
  const rows = (...more) => [
    "it.each([",
    ...more.map((r) => `  ${r},`),
    '  ["old", /couldn\'t be [(] fetched/],',
    "  // it's [ no row",
    '  ["half", 4 / 2, "/"],',
    '])("drops %s", () => {});',
  ];
  expect(told(rows(), rows('["new", /isn\'t/]'))).toEqual(['drops %s[["new", /isn\'t/]]']);
});

it("tells a row over several lines whole, though git keeps its brackets", () => {
  const rows = (...names) => [
    "it.each([",
    ...names.flatMap((n) => ["  [", `    "${n}",`, `    ["--${n}"],`, "  ],"]),
    '])("t %s", () => {});',
  ];
  expect(told(rows("a", "b"), rows("a", "c"))).toEqual(['t %s[[ "c", ["--c"], ]]']);
  expect(told(rows("a", "b"), rows("a", "c", "b"))).toEqual(['t %s[[ "c", ["--c"], ]]']);
  expect(told(rows("a", "b"), rows("b", "a"))).toEqual([]);
  const keyed = (...names) => [
    "const STEPS = {",
    "  first: [",
    ...names.map((n) => `    ["${n}"],`),
    "  ],",
    "};",
    'it.each(STEPS.first)("t %s", () => {});',
  ];
  expect(told(keyed("a"), keyed("a", "b"))).toEqual(['t %s[["b"]]']);
});

it("says maybe of a row whose table the diff doesn't show", () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => `  ["row ${i}", ${i}],`);
  const file = (n) => [
    "it.each([",
    ...rows(12),
    ...(n ? ['  ["new", 1],'] : []),
    ...rows(12),
    '])("t", () => {});',
  ];
  expect(told(file(false), file(true), 1)).toEqual(['[["new", 1]]?']);
  expect(told(file(false), file(true))).toEqual(['t[["new", 1]]']);
});

it("lists a row added to a case's or a suite's tagged table, and not its heading, a row laid out anew or text", () => {
  const table = (name, heading, ...rows) => [
    `${name}.each\``,
    ...[heading, ...rows].map((r) => `  ${r}`),
    '`("adds $a", ({ a }) => {',
    ...(name === "it" ? ["  expect(a).toBe(1);"] : one("inner").map((l) => `  ${l}`)),
    "});",
  ];
  const first = "${1} | ${2}";
  for (const [name, title] of [
    ["it", "adds $a"],
    ["describe", ""],
  ]) {
    const was = table(name, "a    | b", first);
    expect(told(was, table(name, "a    | b", first, "${3} | ${4}")), name).toEqual([
      `${title}[\${3} | \${4}]`,
    ]);
    expect(told(was, table(name, "a      | c", "${1}   | ${2}")), name).toEqual([]);
    const long = ["${{", "  n: 3,", "}} | ${4}"];
    expect(told(was, table(name, "a    | b", first, ...long)), name).toEqual([
      `${title}[\${{ n: 3, }} | \${4}]`,
    ]);
  }
  const text = (...lines) => ["const TEXT = `", ...lines.map((l) => `  ${l}`), "`;", ...one("t")];
  expect(told(text("${1}"), text("${1}", "${2}"))).toEqual([]);
});

it("says maybe of a tagged table's row whose table the diff doesn't show", () => {
  const rows = Array.from({ length: 12 }, (_, i) => `  \${${i}} | \${"x"}`);
  const file = (...more) => ["it.each`", "  a | b", ...rows, ...more, ...rows, '`("t $a", () => {});'];
  expect(told(file(), file("  ${77} | ${78}"), 1)).toEqual(["[${77} | ${78}]?"]);
});

it("finds a row of a table inside a callback that makes cases over a list", () => {
  for (const [open, close] of [
    ["[1].forEach((n) => {", "});"],
    ["for (const n of [1]) {", "}"],
  ]) {
    const inline = (rows) => [open, `  it.each([${rows}])("t %s", () => {});`, close];
    expect(told(inline('["a"]'), inline('["a"], ["b"]')), open).toEqual(['t %s[["b"]]']);
    const lines = (...rows) => [
      ...[open, "  const ROWS = [", ...rows.map((r) => `    ${r},`), "  ];"],
      ...['  it.each(ROWS)("t %s", () => {});', close],
    ];
    expect(told(lines('["a"]'), lines('["a"]', '["b"]')), open).toEqual(['t %s[["b"]]']);
  }
});
