// The pulled copy of the preferences: the store's doc (prefs-home.mjs) as a file in a
// worktree, so a session edits it as it edits the repo's, and saves it back in one store
// commit. Modelled on the plan's pulled copy (plan-copy.mjs), with its own small helpers.
//
// `pull` writes the store's copy to `<dir>/<paths.preferences>`, adds
// `/<paths.preferences>` to the repo's `info/exclude` (once), and records the base, the
// store blob or "-", in the worktree's git dir (`risa-prefs.base`). A local copy that
// differs from its base is unsaved: `pull` refuses over it, `save` writes it (one store
// commit), refusing when the store's copy is no longer its base, and records the new
// base. With the repo home (no `inbox.planning`, or a store without the doc) the doc is
// the branch's file: `pull` writes nothing and `save` says to commit it on the branch.
// `show` prints the doc by its home. A blob is git's id of the text, so no git runs in
// the store here.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { planningStore } from "../loops/config/config.mjs";
import { BacklogError } from "./format.mjs";
import { prefsHome, prefsPath, prefsText } from "./prefs-home.mjs";
import { storeFor } from "./inbox-store.mjs";

/** @typedef {{ env?: Record<string, string | undefined>, log?: (line: string) => void }} Opts */
/** What a command prints, and its exit code. @typedef {{ code: number, lines: string[] }} Result */

/** git's blob id of TEXT. @param {string} text */
const blob = (text) => {
  const body = Buffer.from(text, "utf8");
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body]))
    .digest("hex");
};
const git = (/** @type {string} */ dir, /** @type {string[]} */ args) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const readLocal = (/** @type {string} */ path) => (existsSync(path) ? readFileSync(path, "utf8") : null);
/** The doc's path in the repo (`paths.preferences`). @param {Record<string, any>} config */
const rel = (config) => /** @type {string} */ (config.paths.preferences);
const localPath = (config, dir) => join(dir, rel(config));
const basePath = (dir) => resolve(dir, git(dir, ["rev-parse", "--git-path", "risa-prefs.base"]));

/** The recorded base (a blob, "-": none), or null when the worktree never pulled. */
function readBase(dir) {
  const text = readLocal(basePath(dir));
  return text === null ? null : text.trim() || "-";
}
function writeBase(dir, /** @type {string} */ base) {
  const path = basePath(dir);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${base}\n`);
}

/** Adds `/<paths.preferences>` to the repo's info/exclude, once. */
function exclude(config, dir) {
  const path = join(resolve(dir, git(dir, ["rev-parse", "--git-common-dir"])), "info", "exclude");
  const text = readLocal(path) ?? "";
  const line = `/${rel(config)}`;
  if (text.split("\n").includes(line)) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`);
}

/** Whether DIR's HEAD tracks the doc (the branch still holds the repo's copy). */
function tracked(config, dir) {
  try {
    git(dir, ["cat-file", "-e", `HEAD:${rel(config)}`]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The store's copy of the doc into `<dir>/<paths.preferences>`, excluded from git, its
 * base recorded. With the repo home, nothing. Refuses over a local copy that differs from
 * its base (and from the store's), and over a branch that tracks the doc.
 * @param {Record<string, any>} config a valid config
 * @param {string} dir the worktree
 * @param {Opts} [opts]
 * @returns {Result}
 */
export function pull(config, dir, { env = process.env } = {}) {
  if (prefsHome(config, { env }) === "repo")
    return { code: 0, lines: [`nothing to pull: the repo holds the preferences (${rel(config)})`] };
  if (tracked(config, dir))
    throw new BacklogError(
      `this branch tracks ${rel(config)}, and the store holds the preferences: finish the move (backlog to-store) before pulling`,
    );
  const text = /** @type {string} */ (prefsText(config, dir, { env, fetch: false }));
  const path = localPath(config, dir);
  const mine = readLocal(path);
  if (mine !== null && mine !== text && blob(mine) !== (readBase(dir) ?? "-"))
    throw new BacklogError(`${rel(config)} differs from the pull: save it (prefs save) or remove it first`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  exclude(config, dir);
  writeBase(dir, blob(text));
  return { code: 0, lines: [`pulled the preferences into ${path}`] };
}

/**
 * The local copy, when it differs from its base, as one store commit; refuses when the
 * store's copy is no longer the base. Records the new base. With the repo home (and no
 * pull), says to commit the doc on the branch.
 * @param {Record<string, any>} config a valid config
 * @param {string} dir the worktree
 * @param {string | undefined} message the commit message
 * @param {Opts} [opts]
 * @returns {Result}
 */
export function save(config, dir, message, { env = process.env, log } = {}) {
  const base = readBase(dir);
  if (base === null && prefsHome(config, { env }) === "repo")
    return {
      code: 0,
      lines: [`the preferences are in the repo: commit ${rel(config)} on the branch`],
    };
  if (base === null) throw new BacklogError("this worktree hasn't pulled the preferences: prefs pull first");
  const text = readLocal(localPath(config, dir));
  if (text === null || blob(text) === base)
    return { code: 0, lines: ["nothing to save: the preferences are saved"] };
  const planning = /** @type {{ repo: string }} */ (planningStore(config));
  const sha = storeFor(planning.repo, { env }).write(
    /** @type {string} */ (prefsPath(config)),
    (now) => {
      if ((now === null ? "-" : blob(now)) !== base)
        throw new BacklogError("the store's preferences changed since the pull: pull again and redo");
      return text;
    },
    message || "docs(preferences): save the preferences",
    log ? { log } : {},
  );
  writeBase(dir, blob(text));
  return {
    code: 0,
    lines: [`saved ${rel(config)} to ${planning.repo}${sha ? ` as ${sha.slice(0, 7)}` : ""}`],
  };
}

/**
 * The doc's text by its home (the store's copy, else `<root>/<paths.preferences>`),
 * exit 1 when there is none.
 * @param {Record<string, any>} config a valid config
 * @param {string} root the checkout whose file a repo home reads
 * @param {Opts} [opts]
 * @returns {Result & { text: string | null }}
 */
export function show(config, root, { env = process.env } = {}) {
  const text = prefsText(config, root, { env });
  return text === null
    ? { code: 1, lines: [`no preferences doc (${rel(config)})`], text }
    : { code: 0, lines: [], text };
}
