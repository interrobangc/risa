// Every literal path a loops/commands/*.sh script starts or sources from its own folder
// names a file or folder that exists (many such starts hide their error behind 2>/dev/null).
// Tests the scripts of this folder, e.g. ./recover.sh (the paths they start).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const DIR = dirname(fileURLToPath(import.meta.url));

// The folder variable, `$bin` or `${bin}`.
const BIN = String.raw`\$(?:bin|\{bin\})`;
// A literal path's characters, and what may end it: end of file, a space, a quote, `)`, or
// a shell operator (`;`, `|`, `>`, `<`, `&`). A path running into `$` or another character is
// computed, not literal, and left out.
const PATH = String.raw`([^\s"'$;|<>&()]*)(?=$|[\s"');|<>&])`;
// `$(dirname "$0")/x`, `$(dirname "${BASH_SOURCE[0]}")/x`, `$bin/x`, `${bin}/x`.
const DIRECT = new RegExp(String.raw`(?:\$\(dirname "\$(?:0|\{BASH_SOURCE\[0\]\})"\)|${BIN})\/${PATH}`, "g");
// `$(cd "$bin/.." && pwd)/x`: the folder `cd` names, then the path.
const VIA_CD = new RegExp(String.raw`\$\(cd "${BIN}([^"$]*)" && pwd\)\/${PATH}`, "g");

/** The literal paths a script's code starts or sources, comment lines left out. @param {string} text */
function pathsIn(text) {
  const code = text
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
  const direct = [...code.matchAll(DIRECT)].map((m) => m[1]);
  const viaCd = [...code.matchAll(VIA_CD)].map((m) => join(`.${m[1]}`, m[2]));
  return [...new Set([...direct, ...viaCd])];
}

const cases = readdirSync(DIR)
  .filter((f) => f.endsWith(".sh"))
  .flatMap((script) => pathsIn(readFileSync(join(DIR, script), "utf8")).map((path) => ({ script, path })));

describe("the paths loops/commands/*.sh start or source", () => {
  it("finds at least one path (RISA-3309)", () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases)("$script names $path", ({ script, path }) => {
    expect(existsSync(resolve(DIR, path)), `${script} names ${path}, which does not exist`).toBe(true);
  });
});

describe("pathsIn (RISA-3309)", () => {
  it("ends an unquoted path at each shell operator and reads ${bin}/", () => {
    const fixture = [
      "$bin/semi.sh; echo",
      "$bin/pipe.sh| cat",
      "$bin/out.sh> log",
      "$bin/and.sh&& next",
      "${bin}/braced.sh arg",
      'x=$(cd "${bin}/.." && pwd)/up.mjs;',
      "# $bin/comment.sh",
      "$bin/computed-$name.sh",
    ].join("\n");
    expect(pathsIn(fixture)).toEqual([
      "semi.sh",
      "pipe.sh",
      "out.sh",
      "and.sh",
      "braced.sh",
      "..",
      "../up.mjs",
    ]);
  });

  it("finds nothing in a script naming no path", () => {
    expect(pathsIn('echo "$HOME/x"; ls | cat\n')).toEqual([]);
  });
});
