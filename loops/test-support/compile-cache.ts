// Node's compile cache for the scripts a test file spawns: a landing is about twenty node
// starts, most of each one's CPU spent compiling the same modules (RISA-3869). The cache keys
// a module by its path relative to the cache folder (NODE_COMPILE_CACHE_PORTABLE), so each
// case's root holds a link, `compile-cache`, to one folder the whole file shares: a module at
// the same place in every copy is compiled once. An entry also carries the source's hash, so a
// case that rewrites a script never runs another's code. Where the run gives its tests one cache
// (CI's NODE_COMPILE_CACHE, test-env.mjs), every file's links lead to one folder in it: that cache
// alone keys by the whole path, so a copy in a temp root of its own would never read it.
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterAll } from "vitest";
import { removeTemp, tempDir } from "./test-temp.mjs";

/**
 * Call once at the top of a test file; the returned function links a case's ROOT to the
 * file's cache (the run's, where it has one) and gives the env its node starts need. A ROOT linked already (a fixture
 * calls this for its cases, and so may the file) keeps its link.
 */
export function useCompileCache(): (root: string) => {
  NODE_COMPILE_CACHE: string;
  NODE_COMPILE_CACHE_PORTABLE: string;
} {
  const run = process.env.NODE_COMPILE_CACHE;
  const shared = run ? join(run, "copies") : tempDir("compile-cache-");
  if (run) mkdirSync(shared, { recursive: true });
  else afterAll(() => removeTemp(shared));
  return (root) => {
    const link = join(root, "compile-cache");
    if (!existsSync(link)) symlinkSync(shared, link);
    return { NODE_COMPILE_CACHE: link, NODE_COMPILE_CACHE_PORTABLE: "1" };
  };
}
