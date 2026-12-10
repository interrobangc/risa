// Every literal path a loops/commands/*.sh script starts or sources from its own folder
// names a file or folder that exists (many such starts hide their error behind 2>/dev/null).
// Tests the scripts of this folder, e.g. ./recover.sh (the paths they start).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const DIR = dirname(fileURLToPath(import.meta.url));

// `$(dirname "$0")/x`, `$(dirname "${BASH_SOURCE[0]}")/x`, `$bin/x`; the path ends at a quote or space.
const DIRECT = /(?:\$\(dirname "\$(?:0|\{BASH_SOURCE\[0\]\})"\)|\$bin)\/([^\s"'$]*)(?=$|[\s"')])/g;
// `$(cd "$bin/.." && pwd)/x`: the folder `cd` names, then the path.
const VIA_CD = /\$\(cd "\$bin([^"$]*)" && pwd\)\/([^\s"'$]*)(?=$|[\s"')])/g;

/** @param {string} script */
function pathsIn(script) {
  const code = readFileSync(join(DIR, script), "utf8")
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
  const direct = [...code.matchAll(DIRECT)].map((m) => m[1]);
  const viaCd = [...code.matchAll(VIA_CD)].map((m) => join(`.${m[1]}`, m[2]));
  return [...new Set([...direct, ...viaCd])];
}

const cases = readdirSync(DIR)
  .filter((f) => f.endsWith(".sh"))
  .flatMap((script) => pathsIn(script).map((path) => ({ script, path })));

describe("the paths loops/commands/*.sh start or source", () => {
  it.each(cases)("$script names $path", ({ script, path }) => {
    expect(existsSync(resolve(DIR, path)), `${script} names ${path}, which does not exist`).toBe(true);
  });
});
