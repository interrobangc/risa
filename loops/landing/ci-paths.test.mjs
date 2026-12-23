// The files a review's carry reads apart from code (ci-paths.ts).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CI_LIST_KEYS } from "../config/config.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { ciListPaths } from "./ci-paths.ts";

describe("CI's lists", () => {
  // RISA-2717: a config that didn't load gave no lists, and so no carry, without a word.
  it("names a config that fails to load on stderr and gives no lists", () => {
    const dir = testTempDir("ci-lists-");
    const bad = join(dir, "risa.json");
    writeFileSync(bad, "{ not json\n");
    const said = [];
    const { RISA_CONFIG: was } = process.env;
    process.env.RISA_CONFIG = bad;
    try {
      expect(ciListPaths(undefined, (line) => said.push(line))).toEqual([]);
    } finally {
      if (was === undefined) delete process.env.RISA_CONFIG;
      else process.env.RISA_CONFIG = was;
    }
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(bad);
  });

  // RISA-2717: the keys had three copies (codex-review, arms-checkout's sync, lib.sh); dump's
  // hand-off of them to lib.sh is config.test.mjs's dump case.
  it("no copy of config.ts's CI list keys spells them all", () => {
    // A copy is a line naming every key (the old list's shape); a single key's read is fine.
    for (const file of ["ci-paths.ts", "../commands/arms-checkout.ts", "../shared/lib.sh"]) {
      const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      const copies = text.split("\n").filter((line) => CI_LIST_KEYS.every((key) => line.includes(key)));
      expect(copies, file).toEqual([]);
    }
  });
});
