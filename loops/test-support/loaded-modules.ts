// What loading a module loads: the graph of relative imports, read from the sources, for a test of what
// a door or a program reaches. A type import loads nothing.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const AS_IT_LOADS = /^(?:import|export)\s+(?!type\b)[^"';]*?from\s+"(\.[^"]+)"|^import\s+"(\.[^"]+)"/gm;
const ON_CALL = /(?<!typeof )\b(?:import|require)\("(\.[^"]+)"\)/g;

/** FILE and every module it loads as it loads; one in the folder ONCALLIN counts with those it loads on a call. */
export function loadedModules(file: string, onCallIn?: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const text = readFileSync(file, "utf8");
  const calls = dirname(file) === onCallIn ? text.matchAll(ON_CALL) : [];
  for (const [, named, bare] of [...text.matchAll(AS_IT_LOADS), ...calls])
    loadedModules(resolve(dirname(file), named ?? bare), onCallIn, seen);
  return seen;
}
