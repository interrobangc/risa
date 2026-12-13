// The quick check's import-load (RISA-1797): a slice's changed modules imported, one after
// another, in one child Node process, running no test, so a new import cycle that throws at
// load (a binding read before its module ran: a ReferenceError) or never settles its
// top-level await (Node's exit 13) fails the check, though the slice's Check file never
// imports the module and only the wave's CI run would reach the tests it breaks.
//
// What loads: the changed files that are JavaScript or TypeScript modules (an `export`
// line), not tests, declarations or fixtures. A module that fails to load for any other
// reason (a path alias, TypeScript Node can't strip, a missing package) or that holds the
// process past the time limit is only named: that is no cycle, and a project's own check
// judges it. The child exits once the imports are done, so an open handle never holds it.
//
// CLI: node load-modules.ts FILE…   from the checkout's top (check-hook.sh's static step);
//     exit 0, or 4 when a module failed to load as a cycle does, naming it.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isMain } from "../shared/is-main.mjs";

/** The seconds the child may take to load them all. */
const LIMIT = 60;

/** The child: each file imported in turn; each failure written to fd 3 as one JSON list. */
const CHILD = `
import { writeSync } from "node:fs";
import { pathToFileURL } from "node:url";
const failed = [];
for (const file of JSON.parse(process.env.RISA_LOAD_MODULES)) {
  try { await import(pathToFileURL(file).href); }
  catch (e) { failed.push({ file, name: e?.name ?? "Error", message: String(e?.message ?? e).split("\\n")[0] }); }
}
writeSync(3, JSON.stringify(failed));
process.exit(0);
`;

/** Whether PATH, a changed file, is a module to load: its kind and its name alone. */
export function moduleKind(path: string): boolean {
  if (!/\.(?:mjs|js|mts|ts)$/.test(path) || /\.d\.m?ts$/.test(path)) return false;
  if (
    /\.(?:test|spec|scratch)\.|(?:^|\/)(?:node_modules|fixtures?|[^/]*-fixtures?|fixture-[^/]*)\//.test(path)
  )
    return false;
  return true;
}

type Failure = { file: string; name: string; message: string };
export type Loaded = { cycles: string[]; notes: string[] };

/**
 * The child's outcome judged: a ReferenceError at load is a cycle's, and so is exit 13 (an
 * unsettled top-level await); anything else, a timeout too, only a note.
 */
export function judge(r: {
  status: number | null;
  signal: string | null;
  stderr: string;
  failed: Failure[] | null;
}): Loaded {
  const cycles: string[] = [];
  const notes: string[] = [];
  if (r.status === 13) {
    const at = /unsettled top-level await at (\S+)/.exec(r.stderr)?.[1];
    cycles.push(`a top-level await never settled${at ? ` (${at})` : ""}: an import cycle waiting on itself`);
  } else if (r.failed === null) {
    notes.push(
      r.signal
        ? `the import-load passed ${LIMIT}s and was stopped`
        : `the import-load ended with no report (exit ${r.status})`,
    );
  }
  for (const f of r.failed ?? []) {
    if (f.name === "ReferenceError") cycles.push(`${f.file}: ${f.name}: ${f.message}`);
    else notes.push(`${f.file} didn't load (${f.name}: ${f.message}), which no cycle explains`);
  }
  return { cycles, notes };
}

/** FILES (relative to TOP) that are modules, each imported in one child process from TOP. */
export function loadModules(files: string[], top: string): Loaded {
  const paths = files.filter((f) => {
    const abs = resolve(top, f);
    return moduleKind(f) && existsSync(abs) && /^\s*export\b/m.test(readFileSync(abs, "utf8"));
  });
  if (!paths.length) return { cycles: [], notes: [] };
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", CHILD], {
    cwd: top,
    encoding: "utf8",
    timeout: LIMIT * 1000,
    stdio: ["ignore", "ignore", "pipe", "pipe"],
    env: { ...process.env, RISA_LOAD_MODULES: JSON.stringify(paths.map((f) => resolve(top, f))) },
  });
  let failed: Failure[] | null;
  try {
    failed = JSON.parse(String(r.output?.[3] ?? "")) as Failure[];
  } catch {
    // fallback: no report (the child died or timed out), which judge names as a note
    failed = null;
  }
  for (const f of failed ?? []) f.file = paths.find((p) => resolve(top, p) === f.file) ?? f.file;
  return judge({ status: r.status, signal: r.signal, stderr: r.stderr ?? "", failed });
}

if (isMain(import.meta.url)) {
  const { cycles, notes } = loadModules(process.argv.slice(2), process.cwd());
  for (const n of notes) console.log(`Import-load: ${n}.`);
  if (cycles.length) {
    console.error("A changed module failed to load as an import cycle does (RISA-1797):");
    for (const c of cycles) console.error(`  ${c}`);
    process.exit(4);
  }
}
