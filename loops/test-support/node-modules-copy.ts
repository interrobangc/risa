// loops/test-support/node-modules-copy.ts: Risa as a project's node_modules holds it, for a
// door's test (mjs-to-ts): under a node_modules folder Node strips no types, so a door that
// doesn't load the ts hook fails there and nowhere else.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { ROOT, reachable } from "./test-backlog-files.mjs";
import { testTempDir } from "./test-temp.mjs";

/**
 * A copy of package.json, the ts hook and every file ENTRIES (paths from the repo root) reach by
 * relative import, in <a test's temp dir>/node_modules/risa/; returns that folder.
 */
export function nodeModulesCopy(entries: string[]): string {
  const copy = join(testTempDir("risa-node-modules-"), "node_modules", "risa");
  for (const file of reachable(["package.json", "loops/commands/ts-hook.mjs", ...entries])) {
    const to = join(copy, relative(ROOT, file));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(file, to);
  }
  return copy;
}
