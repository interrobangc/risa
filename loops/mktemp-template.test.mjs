// Every mktemp in the shell scripts (loops/**/*.sh, bin/risa) names a template under
// ${TMPDIR:-/tmp} or $TMPDIR (RISA-1307): on macOS a bare mktemp takes
// _CS_DARWIN_USER_TEMP_DIR before TMPDIR, so under tests its files would skip the
// test temp root and land in the indexed temp folder. Reads the scripts only.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = new URL("..", import.meta.url).pathname;
const SCRIPTS = [
  ...readdirSync(join(ROOT, "loops"), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".sh"))
    .map((f) => `loops/${f}`),
  "bin/risa",
];
// mktemp, its options, then a quoted or bare template that starts in TMPDIR.
const TEMPLATED = /\bmktemp(?:\s+-[a-zA-Z]+)*\s+"?\$(?:\{TMPDIR:-\/tmp\}|\{TMPDIR\}|TMPDIR)\/[^\s"]*X{3,}/;

/** The lines of a script's text that call mktemp without a TMPDIR template. */
function untemplated(text) {
  return text
    .split("\n")
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => !/^\s*#/.test(line))
    .flatMap(({ line, n }) => {
      const calls = line.split(/(?=\bmktemp\b)/).filter((part) => /^mktemp\b/.test(part));
      return calls.filter((call) => !TEMPLATED.test(call)).map(() => ({ n, line: line.trim() }));
    });
}

describe("mktemp templates", () => {
  it("finds the scripts", () => {
    expect(SCRIPTS).toContain("loops/shared/lib.sh");
    expect(SCRIPTS.length).toBeGreaterThan(5);
  });

  it("every mktemp in loops/*.sh and bin/risa has a template under TMPDIR", () => {
    const bare = SCRIPTS.flatMap((file) =>
      untemplated(readFileSync(join(ROOT, file), "utf8")).map(({ n, line }) => `${file}:${n}: ${line}`),
    );
    expect(bare).toEqual([]);
  });

  it("fails on a bare mktemp or a template outside TMPDIR", () => {
    expect(untemplated("a=$(mktemp)\nb=$(mktemp -d)\nc=$(mktemp /var/x.XXXXXX)")).toHaveLength(3);
    expect(untemplated('x=$(mktemp); y=$(mktemp "${TMPDIR:-/tmp}/y.XXXXXX")')).toHaveLength(1);
  });

  it("passes a TMPDIR template and skips comments", () => {
    const ok = [
      'a=$(mktemp "${TMPDIR:-/tmp}/risa-a.XXXXXX")',
      'b=$(mktemp -d "${TMPDIR:-/tmp}/risa-b.XXXXXX")',
      'c=$(mktemp "$TMPDIR/risa-c.XXXXXX")',
      "# a bare mktemp in a comment",
    ].join("\n");
    expect(untemplated(ok)).toEqual([]);
  });
});
