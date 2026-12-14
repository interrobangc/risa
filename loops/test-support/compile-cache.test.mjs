// A root may be linked twice: land-fixture.mjs links its cases' roots, and a test file on it
// may call useCompileCache too.
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { useCompileCache } from "./compile-cache.ts";
import { runGroup, testTempDir } from "./test-temp.mjs";

const fixtureCache = useCompileCache();
const fileCache = useCompileCache();

it("a root linked twice keeps one cache, which a node start fills", () => {
  const root = testTempDir("compile-cache-test-");
  const first = fixtureCache(root);
  const second = fileCache(root);
  expect(second).toEqual(first);
  writeFileSync(join(root, "dep.mjs"), "export const x = 1;\n");
  writeFileSync(join(root, "main.mjs"), 'import "./dep.mjs";\n');
  const r = runGroup(process.execPath, [join(root, "main.mjs")], { env: { ...process.env, ...second } });
  expect(r.status).toBe(0);
  expect(readdirSync(second.NODE_COMPILE_CACHE)).not.toEqual([]);
});
