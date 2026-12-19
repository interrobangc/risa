// ci-commits.mjs: part of `ci` (ci.mjs has the map). The throwaway
// commits a run can be asked for: a narrowed run (`ci run --files`) and a proof
// run (`ci run candidate --force-flake`). Plumbing only, so the worktree, the
// index and the branch stay as they are. The added JSON file is written as
// prettier formats it (`prettierJson`): an array or object that fits in the
// target's print width on one line, otherwise one entry per line, so a project's
// `prettier --check` passes it whatever the tier data names it, with no
// prettier call at run time. The width is the numeric `printWidth` of the
// target commit's `.prettierrc` or `.prettierrc.json` when it parses as JSON,
// else 80; other config forms (`.prettierrc.yaml`, `.prettierrc.js`, the
// `prettier` key of package.json) fall back to 80.
import { toolCmd } from "../loops/config/config.ts";
import { ciTiers } from "./tier-data.mjs";

/** @typedef {import("./ci-io.mjs").Io} Io */

/**
 * The throwaway commit of a narrowed run: the target plus the file list at the
 * root. Plumbing only, so the worktree, the index and the branch stay as they are.
 * @param {{ tier: string, sha: string, files: string[] }} request
 * @param {Io} io
 */
export function narrowedCommit({ tier, sha, files }, io) {
  for (const file of files) {
    if (!/\.test\.(ts|tsx|mjs)$/.test(file)) {
      const local = ciTiers().isBrowserCheckFile(file)
        ? ` (a browser check runs here: ${toolCmd.prd} browser ${ciTiers().browserCheckName(file)})`
        : "";
      throw new Error(`--files takes test files: ${file}${local}`);
    }
    if (
      ciTiers().TIERS.indexOf(ciTiers().fileTier(file)) > ciTiers().TIERS.indexOf(/** @type {any} */ (tier))
    )
      throw new Error(`${file} needs the ${ciTiers().fileTier(file)} tier`);
    if (!io.git(["cat-file", "-e", `${sha}:${file}`]).ok)
      throw new Error(`${file} is not in ${sha.slice(0, 8)}`);
  }
  return throwawayCommit(
    io,
    sha,
    ciTiers().NARROWED_FILE,
    { target: sha, files },
    `chore(ci): narrowed run of ${sha.slice(0, 8)}`,
  );
}

/**
 * JSON as prettier's default (80 columns, two-space indent) prints it: an array
 * or object that fits on its line stays on it, otherwise one entry per line; an
 * array of two or more objects (or arrays) of two or more entries always breaks.
 * @param {unknown} value
 * @param {number=} width
 */
export function prettierJson(value, width = 80) {
  /** @returns {string} */
  const print = (/** @type {unknown} */ v, /** @type {string} */ indent, /** @type {number} */ used) => {
    if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
    const array = Array.isArray(v);
    const entries = array
      ? v.map((item) => ["", item])
      : Object.entries(/** @type {Record<string, unknown>} */ (v));
    const [open, close] = array ? ["[", "]"] : ["{", "}"];
    if (entries.length === 0) return `${open}${close}`;
    const head = (/** @type {string} */ key) => (array ? "" : `${JSON.stringify(key)}: `);
    const bulky = (/** @type {unknown} */ item) =>
      item !== null && typeof item === "object" && Object.keys(item).length > 1;
    const mustBreak =
      array &&
      entries.length > 1 &&
      entries.every(([, item]) => bulky(item) && Array.isArray(item) === Array.isArray(entries[0]?.[1]));
    if (!mustBreak) {
      const pad = array ? "" : " ";
      const flat = `${open}${pad}${entries.map(([k, item]) => `${head(k)}${print(item, "", -Infinity)}`).join(", ")}${pad}${close}`;
      if (!flat.includes("\n") && used + flat.length <= width) return flat;
    }
    const inner = `${indent}  `;
    const lines = entries.map(([k, item], i) => {
      const lead = `${inner}${head(k)}`;
      const comma = i < entries.length - 1 ? 1 : 0;
      return `${lead}${print(item, inner, lead.length + comma)}${comma ? "," : ""}`;
    });
    return `${open}\n${lines.join("\n")}\n${indent}${close}`;
  };
  return print(value, "", 0);
}

/**
 * The target commit's prettier print width: the numeric `printWidth` of its
 * `.prettierrc` or `.prettierrc.json` when that parses as JSON, else 80.
 * @param {Io} io
 * @param {string} sha
 */
function printWidth(io, sha) {
  for (const file of [".prettierrc", ".prettierrc.json"]) {
    const r = io.git(["show", `${sha}:${file}`]);
    if (!r.ok || !r.out) continue;
    try {
      const width = JSON.parse(r.out)?.printWidth;
      if (typeof width === "number" && width > 0) return width;
    } catch {
      // not JSON (a YAML .prettierrc): the default
    }
    return 80;
  }
  return 80;
}

/** A commit on top of `sha` that adds one JSON file, at the root or one directory down. Plumbing only. */
function throwawayCommit(
  /** @type {Io} */ io,
  /** @type {string} */ sha,
  /** @type {string} */ path,
  /** @type {unknown} */ content,
  /** @type {string} */ message,
) {
  const step = (/** @type {string[]} */ args, /** @type {string=} */ input) => {
    const r = io.git(args, input);
    if (!r.ok || !r.out) throw new Error(`git ${args[0]} failed for the throwaway commit`);
    return r.out;
  };
  const blob = step(["hash-object", "-w", "--stdin"], `${prettierJson(content, printWidth(io, sha))}\n`);
  const withEntry = (
    /** @type {string} */ treeish,
    /** @type {string} */ name,
    /** @type {string} */ entry,
  ) => {
    const kept = step(["ls-tree", treeish])
      .split("\n")
      .filter((line) => !line.endsWith(`\t${name}`));
    return step(["mktree"], `${[...kept, `${entry}\t${name}`].join("\n")}\n`);
  };
  const [dir, name] = path.includes("/") ? path.split("/") : [null, path];
  const tree = dir
    ? withEntry(
        sha,
        dir,
        `040000 tree ${withEntry(`${sha}:${dir}`, /** @type {string} */ (name), `100644 blob ${blob}`)}`,
      )
    : withEntry(sha, path, `100644 blob ${blob}`);
  return step(["commit-tree", tree, "-p", sha, "-m", message]);
}

/**
 * The throwaway commit of a proof run: the target plus the marker that makes one
 * browser check fail once (browser-job.mjs).
 * @param {{ sha: string, check: string }} request
 * @param {Io} io
 */
export function forcedFlakeCommit({ sha, check }, io) {
  if (
    !/^[a-z0-9-]+$/.test(check) ||
    !io.git(["cat-file", "-e", `${sha}:${ciTiers().browserCheckFile(check)}`]).ok
  )
    throw new Error(`--force-flake: no browser check ${check} in ${sha.slice(0, 8)}`);
  return throwawayCommit(
    io,
    sha,
    ciTiers().FORCED_FLAKE_FILE,
    { check },
    `chore(ci): proof run forcing ${check} to fail once on ${sha.slice(0, 8)}`,
  );
}
