// test-reach.mjs: part of `ci` (ci.mjs has the map). Which of a branch's changed files a test reaches
// by its imports, so that a flake filed as the trunk's says when it may be the branch's (RISA-4133).
//
// Read from git at one commit, never from a checkout: from the test on, each file's imports by a
// relative path, and those of the repo's own packages by name (package.json's `name` and `exports`).
// A path alias, or a service a test only calls over the network, isn't followed: the list may be
// short, so nothing is refused by it.
import { posix } from "node:path";

/** @typedef {{ git: (args: string[]) => { ok: boolean, out: string, err?: string } }} GitIo */

const IMPORT = `(from|import|require)[[:space:]]*\\(?[[:space:]]*["'][^"']+["']`;
const CODE = /\.[cm]?[jt]sx?$/;
const ENDINGS = ["", ".ts", ".tsx", ".mts", ".mjs", ".js", ".jsx", ".cjs"];
/** The files read from one test at most, and those handed to one git call. */
const MOST = 5000;
const AT_ONCE = 300;

/** @typedef {{ dir: string, exports: () => Map<string, string[]> }} Package */

/** The path a specifier's PATH stands for in the tree: itself, with an ending, as an index, or a `.js` that is a `.ts`. */
function fileAt(/** @type {Set<string>} */ tree, /** @type {string} */ path) {
  const bare = path.replace(/\.([cm]?)jsx?$/, "");
  const tries = [
    ...ENDINGS.map((e) => path + e),
    ...(bare === path ? [] : ENDINGS.slice(1).map((e) => bare + e)),
    ...ENDINGS.slice(1).map((e) => `${path}/index${e}`),
  ];
  return tries.find((p) => tree.has(p)) ?? null;
}

/** Every string in a package.json `exports` value, whatever its conditions. @returns {string[]} */
const leaves = (/** @type {unknown} */ v) =>
  typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(leaves) : [];

/** What a package.json's TEXT gives at each of its subpaths (`.`, `./errors`, `./labels/*`). */
function exportsOf(/** @type {string} */ text) {
  const { exports, main, module, types } = JSON.parse(text);
  const subpaths =
    exports && typeof exports === "object" && Object.keys(exports).some((k) => k.startsWith("."))
      ? Object.entries(exports)
      : [[".", exports ?? [main, module, types]]];
  return new Map(subpaths.map(([k, v]) => [String(k), leaves(v)]));
}

/**
 * A reader of the tree at SHA: for a test file, those of CHANGED it reaches by import, nearest
 * first, or null where git couldn't be read (its cause is logged by the caller, from `err`).
 * @param {GitIo} io
 * @param {string} sha
 * @param {string[]} changed
 * @returns {{ reached: (test: string) => string[] | null, err: () => string }}
 */
export function testReach(io, sha, changed) {
  let err = "";
  const read = (/** @type {string[]} */ args) => {
    const r = io.git(args);
    // `git grep` that finds nothing fails without a word.
    if (!r.ok && (r.err || args[0] !== "grep")) throw new Error(r.err || `git ${args[0]} failed`);
    return r.out ? r.out.split("\n") : [];
  };
  /** @type {{ tree: Set<string>, packages: Map<string, Package> } | null} */ let repo = null;
  const load = () => {
    if (repo) return repo;
    const tree = new Set(read(["ls-tree", "-r", "--full-tree", "--name-only", sha]));
    /** @type {Map<string, Package>} */ const packages = new Map();
    for (const file of tree) {
      if (posix.basename(file) !== "package.json" || file.includes("node_modules/")) continue;
      const text = read(["show", `${sha}:${file}`]).join("\n");
      /** @type {string | undefined} */ let name;
      try {
        ({ name } = JSON.parse(text));
      } catch {
        // fallback: a fixture's broken package.json is no package a test imports
        continue;
      }
      if (name) packages.set(name, { dir: posix.dirname(file), exports: () => exportsOf(text) });
    }
    repo = { tree, packages };
    return repo;
  };

  /** The repo files SPEC, imported by FILE, stands for. */
  const resolve = (/** @type {string} */ file, /** @type {string} */ spec) => {
    const { tree, packages } = load();
    const one = (/** @type {string} */ path) => {
      const at = fileAt(tree, posix.normalize(path));
      return at ? [at] : [];
    };
    if (spec.startsWith(".")) return one(posix.join(posix.dirname(file), spec));
    const parts = spec.split("/");
    const name = parts.slice(0, spec.startsWith("@") ? 2 : 1).join("/");
    const pkg = packages.get(name);
    if (!pkg) return [];
    const sub = spec === name ? "." : `.${spec.slice(name.length)}`;
    const given = pkg.exports();
    /** @type {string[]} */ let paths = given.get(sub) ?? [];
    for (const [key, to] of paths.length ? [] : given) {
      const [before = "", after] = key.split("*");
      if (after === undefined || !sub.startsWith(before) || !sub.endsWith(after)) continue;
      const star = sub.slice(before.length, sub.length - after.length);
      paths = to.map((p) => p.replaceAll("*", star));
    }
    const found = paths.flatMap((p) => one(posix.join(pkg.dir, p)));
    // Exports that name built files, which git doesn't hold: the source beside them.
    return found.length ? found : one(posix.join(pkg.dir, "src", sub));
  };

  /** The imports of FILES, each as its file and the specifier. */
  const importsOf = (/** @type {string[]} */ files) => {
    /** @type {{ file: string, spec: string }[]} */ const out = [];
    for (let i = 0; i < files.length; i += AT_ONCE) {
      const some = files.slice(i, i + AT_ONCE).map((f) => `:(top,literal)${f}`);
      for (const line of read(["grep", "-I", "-o", "-E", "--full-name", "-e", IMPORT, sha, "--", ...some])) {
        const m = /^[^:]+:(.+?):(?:from|import|require)\s*\(?\s*["']([^"']+)["']$/.exec(line);
        if (m) out.push({ file: /** @type {string} */ (m[1]), spec: /** @type {string} */ (m[2]) });
      }
    }
    return out;
  };

  const wanted = new Set(changed);
  return {
    err: () => err,
    reached(test) {
      try {
        const seen = new Set([test]);
        /** @type {string[]} */ const hits = [];
        for (let front = [test]; front.length;) {
          /** @type {string[]} */ const next = [];
          for (const { file, spec } of importsOf(front))
            for (const to of resolve(file, spec)) {
              if (seen.has(to)) continue;
              seen.add(to);
              if (wanted.has(to)) hits.push(to);
              if (CODE.test(to)) next.push(to);
            }
          front = next;
          if (seen.size < MOST || !front.length) continue;
          // The nearest are read: those found stand, and none found says nothing.
          if (!hits.length) throw new Error(`${test} imports over ${MOST} files, and not all were read`);
          break;
        }
        return hits;
      } catch (e) {
        err = e instanceof Error ? e.message : String(e);
        return null;
      }
    },
  };
}
