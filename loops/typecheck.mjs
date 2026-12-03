// typecheck.mjs: the TypeScript checker over the JS as it stands (RISA-1901). tsconfig.json
// checks the modules of loops/, backlog/, ci/ and release/ (checkJs, loose: strict off)
// against a stand-in for Node's types (types/node-shim.d.ts); its root key checkJsSkip
// lists, by repo-relative path, the files that don't pass yet. A file with an error
// fails the check unless it is on the list; a listed file that passes (or is gone) is
// a warning to remove it: the list only shrinks, each context's conversion taking its
// files off.
//   node loops/typecheck.mjs                  the check: exit 1 on any failing file
//   node loops/typecheck.mjs --failing        every file with an error, sorted, list or not
//   node loops/typecheck.mjs --tsc <path>     another tsc (a test runs this checkout's
//                                              on a temp folder with no node_modules)
// The root is the current folder; tsc runs there as `tsc -p tsconfig.json --pretty false`.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "./is-main.mjs";

/** One tsc error line: `path(line,col): error TSnnnn: message`. */
const ERROR = /^(.+?)\(\d+,\d+\): error TS\d+:/;

/**
 * tsc's output (--pretty false) grouped by file: each error line under its path, an
 * indented continuation line kept with the error it follows. Other lines are dropped.
 * @param {string} output
 * @returns {Map<string, string[]>} path -> its error lines, in tsc's order
 */
export function parseErrors(output) {
  /** @type {Map<string, string[]>} */
  const errors = new Map();
  /** @type {string[] | null} */
  let last = null;
  for (const line of output.split(/\r?\n/)) {
    const m = ERROR.exec(line);
    if (m) {
      const path = m[1] ?? "";
      const lines = errors.get(path) ?? [];
      errors.set(path, lines);
      lines.push(line);
      last = lines;
    } else if (last && /^\s+\S/.test(line)) last.push(line);
    else last = null;
  }
  return errors;
}

/**
 * The check's verdict: `failing`, the files with errors that checkJsSkip doesn't list;
 * `stale`, the listed files with no error or that no longer exist. Both sorted.
 * @param {Map<string, string[]>} errors parseErrors' result
 * @param {string[]} skip checkJsSkip
 * @param {(path: string) => boolean} exists
 * @returns {{ failing: string[], stale: string[] }}
 */
export function judge(errors, skip, exists) {
  const listed = new Set(skip);
  const failing = [...errors.keys()].filter((p) => !listed.has(p)).sort();
  const stale = [...listed].filter((p) => !errors.has(p) || !exists(p)).sort();
  return { failing, stale };
}

/**
 * The command in ROOT: its lines and exit code.
 * @param {string} root
 * @param {{ tsc?: string, failingOnly?: boolean }} [opts]
 * @returns {{ lines: string[], code: number }}
 */
export function typecheck(
  root,
  { tsc = join(root, "node_modules", ".bin", "tsc"), failingOnly = false } = {},
) {
  if (!existsSync(tsc)) return { lines: ["typecheck: tsc is not installed: run pnpm install"], code: 1 };
  let skip;
  try {
    const config = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8"));
    skip = Array.isArray(config.checkJsSkip) ? config.checkJsSkip.map(String) : [];
  } catch (e) {
    return { lines: [`typecheck: can't read tsconfig.json: ${/** @type {Error} */ (e).message}`], code: 1 };
  }
  const r = spawnSync(tsc, ["-p", "tsconfig.json", "--pretty", "false"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const errors = parseErrors(output);
  if (r.status !== 0 && !errors.size) {
    const why = r.error
      ? `typecheck: tsc didn't run: ${r.error.message}`
      : `typecheck: tsc exited ${r.status}`;
    return { lines: [...output.trimEnd().split("\n").filter(Boolean), why], code: 1 };
  }
  if (failingOnly) return { lines: [...errors.keys()].sort(), code: 0 };
  const { failing, stale } = judge(errors, skip, (p) => existsSync(join(root, p)));
  const lines = failing.flatMap((p) => errors.get(p) ?? []);
  for (const p of stale) lines.push(`typecheck: ${p} is on checkJsSkip and passes: remove it`);
  if (failing.length) {
    const n = failing.length;
    lines.push(
      `typecheck: ${n} file${n === 1 ? "" : "s"} fail: fix the types (checkJsSkip only shrinks; see AGENTS.md, Checks)`,
    );
    return { lines, code: 1 };
  }
  lines.push(`typecheck: no file fails (${skip.length} on checkJsSkip)`);
  return { lines, code: 0 };
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--tsc");
  const tsc = at >= 0 ? args[at + 1] : undefined;
  if (at >= 0 && !tsc) {
    console.error("usage: typecheck.mjs [--failing] [--tsc <path>]");
    process.exit(2);
  }
  const { lines, code } = typecheck(process.cwd(), { tsc, failingOnly: args.includes("--failing") });
  for (const line of lines) console.log(line);
  process.exit(code);
}
