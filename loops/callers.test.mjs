// The caller check (RISA-2179): a refactor that removes a file or refuses a command
// fails here while code still calls it. It scans loops/, release/, backlog/, bin/ and
// ci/ code (.mjs, .ts, .sh and bin/risa; test files, test fixtures and the sample and
// fixture projects skipped) for
//   (a) the front door (commands/cli.ts) called with a literal first word: a spawn's argument array
//       after the front door's path (inline `join(…, "commands/cli.ts")`, or a constant bound to one
//       in the same module), a template line `${…"commands/cli.ts"…} word`, or a shell line
//       `commands/cli.ts word`; it fails when the route table has no route for the word or routes it
//       `front` (bin/risa starts those itself, and the front door refuses them);
//   (b) a literal file joined to a launcher folder (`join(HERE|BIN|bin|launchBin(…)|
//       dirname(wrapper), "x")`, or a shell `"$bin/x"`/`"$HERE/x"`), failing when the file
//       is missing.
// A folder or word it can't read as a literal is skipped, never failed.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { findRoute } from "./commands/route.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TOPS = ["loops", "release", "backlog", "bin", "ci"];
const SKIP_DIRS = new Set(["node_modules", "sample-project", "fixture-project"]);

/** The code files the check reads, repo-relative. */
function codeFiles() {
  /** @type {string[]} */
  const out = [];
  /** @param {string} dir */
  const walk = (dir) => {
    for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const rel = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.endsWith(".fixtures")) walk(rel);
      } else if (/(\.test|-fixture)\.mjs$/.test(e.name)) continue;
      else if (/\.(mjs|ts|sh)$/.test(e.name) || rel === "bin/risa") out.push(rel);
    }
  };
  for (const top of TOPS) if (existsSync(join(ROOT, top))) walk(top);
  return out;
}

/** The text with comment lines blanked (kept as lines, so offsets stay near). */
const uncomment = (/** @type {string} */ text, /** @type {boolean} */ shell) =>
  text
    .split("\n")
    .map((l) => ((shell ? /^\s*#/ : /^\s*(\/\/|\/?\*)/).test(l) ? "" : l))
    .join("\n");

const META = String.raw`(?:dirname\(fileURLToPath\(import\.meta\.url\)\)|new URL\("\.", import\.meta\.url\)\.pathname|fileURLToPath\(new URL\("\.", import\.meta\.url\)\))`;
const HERE_DIR = new RegExp(`^${META}$`);
const HERE_UP = new RegExp(
  String.raw`^(?:join\(${META}, "\.\."\)|dirname\(${META}\)|fileURLToPath\(new URL\("\.\.", import\.meta\.url\)\))$`,
);

/**
 * The folder (repo-relative) a module's binding of NAME holds at OFFSET: its nearest
 * definition before it, read when it is one the check knows; null otherwise.
 * @param {string} file @param {string} text @param {string} name @param {number} offset
 * @returns {string | null}
 */
function bindingFolder(file, text, name, offset) {
  const def = new RegExp(String.raw`\b(?:const|let)\s+${name}\s*=\s*([^;\n]+)`, "g");
  let expr = null;
  for (const m of text.matchAll(def)) if ((m.index ?? 0) < offset) expr = m[1].trim();
  if (expr === null) {
    for (const m of text.matchAll(def)) expr ??= m[1].trim();
  }
  return expr === null ? null : exprFolder(file, text, expr, offset);
}

/**
 * The folder an expression names, repo-relative, or null when the check can't tell.
 * @param {string} file @param {string} text @param {string} expr @param {number} offset
 * @returns {string | null}
 */
function exprFolder(file, text, expr, offset) {
  const own = dirname(file);
  if (HERE_DIR.test(expr)) return own;
  if (HERE_UP.test(expr)) return dirname(own);
  if (/^launchBin\(/.test(expr) || expr === "dirname(wrapper)") return "loops";
  if (/^join\(root, "loops"\)$/.test(expr)) return "loops";
  if (/^join\(root, "bin"\)$/.test(expr)) return "bin";
  const j = /^join\((\w+)((?:, "[^"]+")+)\)$/.exec(expr);
  if (j && j[1] !== "root") {
    const base = bindingFolder(file, text, j[1], offset);
    return base === null ? null : join(base, ...literals(j[2]));
  }
  return null;
}

/** The string literals of `, "a", "b"`. @param {string} s */
const literals = (s) => [...s.matchAll(/"([^"]+)"/g)].map((m) => m[1]);

/** A front door path expression: `join(…, "commands/cli.ts")`, with one level of nested calls. */
const FRONT_JOIN = String.raw`join\((?:[^()]|\([^()]*\))*?"(?:loops\/)?(?:commands\/)?cli\.ts"\)`;
const WORD = String.raw`([a-z][\w-]*)`;

/**
 * The problems in one file's text.
 * @param {string} file repo-relative path
 * @param {string} raw its text
 * @param {(rel: string) => boolean} [exists] whether a repo-relative file exists
 * @returns {string[]}
 */
function scanFile(file, raw, exists = (rel) => existsSync(join(ROOT, rel))) {
  const shell = file.endsWith(".sh") || file === "bin/risa";
  const text = uncomment(raw, shell);
  /** @type {string[]} */
  const out = [];
  /** @type {Set<string>} */
  const words = new Set();
  if (shell) {
    for (const m of text.matchAll(new RegExp(String.raw`\/cli\.ts["']?\)?[ \t]+${WORD}`, "g")))
      words.add(m[1]);
    for (const m of text.matchAll(/"\$\{?(bin|HERE)\}?\/([^"$`\s]+)"/g)) {
      const base = shellFolder(file, text, m[1]);
      if (base === null) continue;
      const target = join(base, m[2]);
      if (!exists(target)) out.push(`${file}: calls ${target}, which does not exist`);
    }
  } else {
    const consts = [
      ...text.matchAll(new RegExp(String.raw`\b(?:const|let)\s+(\w+)\s*=\s*${FRONT_JOIN}`, "g")),
    ].map((m) => m[1]);
    const paths = [FRONT_JOIN, ...consts.map((c) => String.raw`\b${c}\b`)].join("|");
    const call = new RegExp(String.raw`(?:${paths})\s*,\s*\[?\s*"${WORD}"`, "g");
    for (const m of text.matchAll(call)) words.add(m[1]);
    const line = new RegExp(String.raw`"(?:loops\/)?(?:commands\/)?cli\.ts"\)+\}[ \t]+${WORD}`, "g");
    for (const m of text.matchAll(line)) words.add(m[1]);
    const folder = String.raw`(HERE|BIN|bin|launchBin\([^()]*\)|dirname\(wrapper\))`;
    const joins = new RegExp(String.raw`join\(${folder}((?:\s*,\s*"[^"$]+")+)\s*\)`, "g");
    for (const m of text.matchAll(joins)) {
      const base = /^\w+$/.test(m[1])
        ? bindingFolder(file, text, m[1], m.index ?? 0)
        : exprFolder(file, text, m[1], m.index ?? 0);
      if (base === null) continue;
      const target = join(base, ...literals(m[2]));
      if (!exists(target)) out.push(`${file}: calls ${target}, which does not exist`);
    }
  }
  for (const w of words) {
    const r = findRoute(w);
    if (!r) out.push(`${file}: calls the front door ${w}, which has no route`);
    else if (r.kind === "front")
      out.push(`${file}: calls the front door ${w}, a front command it refuses (run bin/risa ${w})`);
  }
  return [...new Set(out)];
}

/**
 * The folder (from the repo root) a shell script FILE binds NAME to: its own for `dirname "$0"`,
 * its parent for `dirname "$0")/..`; else null.
 * @param {string} file @param {string} text @param {string} name
 */
const shellFolder = (file, text, name) => {
  const m = new RegExp(
    String.raw`^\s*(?:local\s+)?${name}=\$\((?:cd "\$\()?dirname "\$(?:0|\{BASH_SOURCE\[0\]\})"(\)\/\.\.)?`,
    "m",
  ).exec(text);
  if (!m) return null;
  return m[1] ? dirname(dirname(file)) : dirname(file);
};

describe("the caller check", () => {
  it("finds no caller of a missing file or a refused command in the repo", () => {
    const files = codeFiles();
    const problems = files.flatMap((f) => scanFile(f, readFileSync(join(ROOT, f), "utf8")));
    expect(files).toContain("loops/commands/cli.ts");
    expect(problems).toEqual([]);
  });

  it("fails a front door call of a front command (the lander's job call before f8f3fa70)", () => {
    const text = [
      "const HERE = dirname(fileURLToPath(import.meta.url));",
      'const FRONT = join(HERE, "..", "commands", "cli.ts");',
      'export const BIN = join(HERE, "..", "..", "bin");',
      'const r = spawnSync(process.execPath, [FRONT, "job", "agent", "--label", a.label, "--", a.prompt], {',
      "  encoding: 'utf8',",
      "});",
    ].join("\n");
    const problems = scanFile("loops/dispatch/lander-wake.ts", text);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^loops\/dispatch\/lander-wake\.ts: .*front door job, a front command/);
  });

  it("fails a front door call of a word with no route, in code and in a shell line", () => {
    const code = 'run(process.execPath, [join(bin, "commands", "cli.ts"), "frobnicate", name]);';
    expect(scanFile("loops/dispatch/x.ts", `const bin = launchBin({ main });\n${code}`)).toEqual([
      "loops/dispatch/x.ts: calls the front door frobnicate, which has no route",
    ]);
    expect(
      scanFile("loops/x.sh", 'bin=$(dirname "$0")\nnode "$bin/commands/cli.ts" frobnicate --now\n'),
    ).toEqual(["loops/x.sh: calls the front door frobnicate, which has no route"]);
  });

  it("fails a call of a deleted script, naming the file", () => {
    const code = [
      "const HERE = dirname(fileURLToPath(import.meta.url));",
      'spawnSync("bash", [join(HERE, "gone-away.sh"), "now"]);',
    ].join("\n");
    expect(scanFile("loops/x.mjs", code)).toEqual([
      "loops/x.mjs: calls loops/gone-away.sh, which does not exist",
    ]);
    expect(scanFile("loops/x.sh", 'bin=$(cd "$(dirname "$0")" && pwd)\n"$bin/gone-away.sh" now\n')).toEqual([
      "loops/x.sh: calls loops/gone-away.sh, which does not exist",
    ]);
    // A script in loops/sessions/ whose bin is its parent folder, loops/.
    const parent = 'bin=$(cd "$(dirname "$0")/.." && pwd)\n';
    expect(scanFile("loops/sessions/x.sh", `${parent}source "$bin/shared/lib.sh"\n`)).toEqual([]);
    expect(scanFile("loops/sessions/x.sh", `${parent}"$bin/gone-away.sh" now\n`)).toEqual([
      "loops/sessions/x.sh: calls loops/gone-away.sh, which does not exist",
    ]);
  });

  it("skips a front door call whose word isn't a literal", () => {
    const code = [
      "const HERE = dirname(fileURLToPath(import.meta.url));",
      'const FRONT = join(HERE, "commands/cli.ts");',
      'spawnSync(process.execPath, [FRONT, word, "agent"]);',
      "spawnSync(process.execPath, [FRONT, ...args]);",
    ].join("\n");
    expect(scanFile("loops/x.mjs", code)).toEqual([]);
    expect(scanFile("loops/x.sh", 'node "$bin/commands/cli.ts" "${args[@]}"\n')).toEqual([]);
  });
});
