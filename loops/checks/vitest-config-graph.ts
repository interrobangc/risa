// loops/checks/vitest-config-graph.ts: no top-level await in the Vitest config's static import
// graph (RISA-4280). Vite bundles the config, and once it chunked loops/store/private-store-read.ts,
// whose top-level await then never settled, `vitest run <file>` printed nothing and exited 0,
// even on broken code (config → test-limits.mjs → … → landing/land-line.ts). The walk
// follows the config's relative static imports and re-exports (`.mjs`, `.js` and `.ts`; type-only
// imports and dynamic import() aren't followed) and returns, per module holding a top-level
// await, the shortest chain from the config to it. V8 parses each module, run nowhere: one
// `node --experimental-vm-modules` child reads them through vm.SourceTextModule, whose
// hasTopLevelAwait() and moduleRequests are the parser's own, TypeScript stripped first.
import { spawnSync } from "node:child_process";

/** The child: walks the graph from argv's root and entry; prints the chains as JSON. */
const CHILD = `
const vm = require("node:vm");
const { existsSync, readFileSync } = require("node:fs");
const { dirname, relative, resolve } = require("node:path");
const { stripTypeScriptTypes } = require("node:module");
const [root, entry] = process.argv.slice(1);
const MODULE = /\\.(mjs|js|ts)$/;
const start = resolve(root, entry);
const from = new Map([[start, null]]);
const queue = [start];
const chains = [];
for (const file of queue) {
  let text = readFileSync(file, "utf8");
  if (file.endsWith(".ts")) text = stripTypeScriptTypes(text, { mode: "transform" });
  const mod = new vm.SourceTextModule(text, { identifier: file });
  if (mod.hasTopLevelAwait()) {
    const chain = [];
    for (let f = file; f; f = from.get(f)) chain.unshift(relative(root, f));
    chains.push(chain);
  }
  for (const { specifier } of mod.moduleRequests) {
    if (!specifier.startsWith("./") && !specifier.startsWith("../")) continue;
    const next = resolve(dirname(file), specifier);
    if (!MODULE.test(next) || from.has(next) || !existsSync(next)) continue;
    from.set(next, file);
    queue.push(next);
  }
}
process.stdout.write(JSON.stringify(chains));
`;

/**
 * Each chain (paths relative to ROOT, the config first) from CONFIG to a module of its static
 * import graph holding a top-level await; none is `[]`. Throws when a module can't be parsed.
 */
export const configAwaits = (root: string, config = "vitest.config.mjs"): string[][] => {
  const r = spawnSync(
    process.execPath,
    ["--no-warnings", "--experimental-vm-modules", "-e", CHILD, root, config],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (r.status !== 0) throw new Error(`the walk of ${config}'s import graph failed: ${r.stderr || r.error}`);
  return JSON.parse(r.stdout) as string[][];
};
