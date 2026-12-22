// vitest-config-graph.ts: the Vitest config's static import graph holds no top-level await
// (RISA-4280: one that never settled made `vitest run` pass empty). The fixtures are fictional
// modules in a temp dir.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { configAwaits } from "./vitest-config-graph.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** A folder holding FILES (path to text). */
const treeOf = (/** @type {Record<string, string>} */ files) => {
  const dir = testTempDir("config-graph-");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
};

// The modules with a top-level await this checkout's config reaches today, each an awaited
// import() or a main, which load: which await hangs turns on how Vite chunks the bundle, so a
// new one fails, naming its chain, and the list only shrinks. With skeptics.ts importing
// a hub-reading module statically, loops/store/private-store-read.ts and loops/store/hub-ops.ts joined
// them, and Vitest ran nothing (RISA-4280).
const KNOWN = [
  "ci/test-times.mjs",
  "ci/tier-data.mjs",
  "loops/asks/skeptics.ts",
  "loops/check-times.ts",
  "loops/cost/metrics.ts",
  "loops/importer-tests.ts",
];

describe("configAwaits", () => {
  it("reaches no top-level await from this checkout's vitest.config.mjs but the known ones, each still there", () => {
    const chains = configAwaits(ROOT);
    expect(chains.filter((c) => !KNOWN.includes(c.at(-1) ?? ""))).toEqual([]);
    expect(KNOWN.filter((f) => !chains.some((c) => c.at(-1) === f))).toEqual([]);
  });

  it("names the chain to a statically reached top-level await, and follows no dynamic or type-only import", () => {
    const dir = treeOf({
      "vitest.config.mjs":
        'import { defineConfig } from "vitest/config";\nimport { limits } from "./support/limits.mjs";\nexport default defineConfig({ test: { testTimeout: limits() } });\n',
      "support/limits.mjs": 'export { limits } from "../lib/budget.ts";\n',
      "lib/budget.ts":
        'import type { Store } from "./typed.ts";\nimport { rows } from "./store.ts";\nexport const limits = (): number => rows.length;\nexport const later = async () => (await import("./lazy.mjs")).x;\nexport type { Store };\n',
      "lib/store.ts": "const read = async (): Promise<number[]> => [1];\nexport const rows = await read();\n",
      "lib/typed.ts": "export type Store = { n: number };\nexport const t = await Promise.resolve(1);\n",
      "lib/lazy.mjs": "export const x = await Promise.resolve(1);\n",
    });
    expect(configAwaits(dir)).toEqual([
      ["vitest.config.mjs", "support/limits.mjs", "lib/budget.ts", "lib/store.ts"],
    ]);
  });
});
