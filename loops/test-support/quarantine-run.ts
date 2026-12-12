// quarantine-run.ts: this checkout's quarantine list, and which of its files a local run
// that names files runs whole (RISA-3609). A plain `vitest run <file>` outside CI and outside
// a check would otherwise skip the file's quarantined cases silently, so a fix slice's own
// repeat runs never reached the case it fixes. vitest.config.mjs reads its argv here, sets
// RISA_QUARANTINE_RUN to the files it names and says so once; the quarantine setup
// (test-quarantine.mjs) then skips none of their tests. CI, a check (check-run.sh exports
// RISA_CHECK_STATE, check-hook.sh picks the files a slice fixes), a nested run and an
// explicit RISA_QUARANTINE_RUN (an empty one keeps them all skipped) choose for themselves.
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { type QuarantineEntry, parseQuarantine } from "../../ci/ci-lists.mjs";
import { backlogIds, loadConfig } from "../config/config.mjs";

/** The list's entries in ROOT's own risa.json (paths.quarantine), never RISA_CONFIG's; none without the key or file. */
export function checkoutEntries(root: string): QuarantineEntry[] {
  const { root: top, config } = loadConfig({ path: join(root, "risa.json") });
  const path = config.paths?.quarantine;
  if (!path) return [];
  let text: string;
  try {
    text = readFileSync(join(top, path), "utf8");
  } catch {
    return [];
  }
  return parseQuarantine(text, backlogIds(config));
}

/** Vitest's options that take their value as the next word. */
const VALUED = new Set([
  "--project",
  "--shard",
  "--reporter",
  "--outputFile",
  "--config",
  "-c",
  "--root",
  "-r",
  "--dir",
  "--testNamePattern",
  "-t",
  "--pool",
  "--maxWorkers",
  "--environment",
  "--mode",
]);

/** The file filters a vitest command line names: its words that are no option, no option's value and no command. */
export function argvFilters(argv: string[]): string[] {
  const words = argv.slice(2);
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i] as string;
    if (w.startsWith("-")) {
      if (VALUED.has(w)) i++;
      continue;
    }
    if (i === 0 && ["run", "watch", "dev", "related", "bench"].includes(w)) continue;
    out.push(w);
  }
  return out;
}

/** A filter as Vitest reads one: an existing path names that file or folder, any other word is part of a path. */
function matches(filter: string, file: string, root: string, cwd: string): boolean {
  const abs = resolve(cwd, filter);
  let exists = false;
  try {
    statSync(abs);
    exists = true;
  } catch {
    // not a path: a substring
  }
  if (exists) {
    const rel = relative(root, abs).split(sep).join("/");
    if (rel.startsWith("..") || isAbsolute(rel)) return false;
    return rel === "" || file === rel || file.startsWith(`${rel}/`);
  }
  return join(root, file).split(sep).join("/").includes(filter.split(sep).join("/"));
}

/**
 * The quarantined files a local run names, whose quarantined cases it runs; none for CI, a
 * check, a nested run, an explicit RISA_QUARANTINE_RUN or a run that names no files. FILES
 * gives the list's files, read only for such a run.
 */
export function namedRunFiles(opts: {
  argv: string[];
  env: NodeJS.ProcessEnv;
  files: () => string[];
  root: string;
  cwd: string;
}): string[] {
  const { argv, env, files, root, cwd } = opts;
  if (env.CI || env.RISA_CHECK_STATE || env.VITEST_WORKER_ID || env.RISA_QUARANTINE_RUN !== undefined)
    return [];
  if (argv.includes("list")) return [];
  const filters = argvFilters(argv);
  if (!filters.length) return [];
  return [...new Set(files())].filter((f) => filters.some((x) => matches(x, f, root, cwd)));
}
