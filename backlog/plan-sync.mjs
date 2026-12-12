// A branch's plan files through a sync after they moved to the store (RISA-1229). A
// standing topic's `prd/` branch keeps tracking `<paths.plans>/<topic>-*.md` after
// `backlog to-store` deleted them on the trunk, so prd.sh's `sync` would stop on a
// modify/delete conflict. Around its merge (loops/prd.sh, the sync case):
//
//   aside <topic> <dir> <trunk>   the topic's plan files the trunk deleted since the merge
//                                 base and DIR's HEAD still tracks, one per line, when the
//                                 topic's plan home is the store (else nothing: the merge
//                                 runs as before). Those the branch changed since the merge
//                                 base are copied aside, into the worktree's git dir. The
//                                 plan home comes from the trunk's config (its copy of the
//                                 config file in use, read as loadConfig reads it), as the
//                                 merge will make it: the branch's own may predate
//                                 `inbox.planning` (RISA-1314). No trunk copy, or none
//                                 that reads, falls back to the worktree's.
//   restore <topic> <dir>         after the merge took the deletion (the merged config, as
//                                 loaded): the copies back into
//                                 the worktree as its pulled copy (plan-copy.mjs's pull
//                                 --keep), saved to the store when they differ from it; one
//                                 line naming what moved and the store commit. A pull
//                                 that fails (the store unreachable or unreadable) keeps
//                                 the copies, excluded from git, saves nothing and names
//                                 the commands that finish it: the merge still commits.
//   drop <topic> <dir>            the copies aside removed (a merge that never started).
//   retry <topic> <dir>           first, on every sync: a pulled copy with an unsaved edit (a
//                                 recorded base, `risa-plans/<topic>.base`, that a worktree
//                                 copy differs from: what `plans save` commits) saved to the
//                                 store, one line; a save that fails again keeps the copies
//                                 and prints restore's "not saved" line (RISA-1242). No base,
//                                 or no edit: nothing, and no store read.
//
// A file the branch didn't change since the merge base is no edit: the merge deletes it
// and the pull writes the store's copy.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { checkoutRoot, ConfigError, loadConfig } from "../loops/config/config.mjs";
import { exclude, pull, save, status } from "./plan-copy.mjs";
import { PLAN_KINDS, planHome } from "./plan-home.mjs";

/** @typedef {{ env?: Record<string, string | undefined> }} Opts */
/**
 * @typedef {Opts & { configFile?: string }} AsideOpts `configFile`: the config file in
 *   use (loadConfig's path), whose trunk copy decides the plan home
 */

const git = (/** @type {string} */ dir, /** @type {string[]} */ args) =>
  execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
const show = (dir, ref, rel) => {
  try {
    return git(dir, ["show", `${ref}:${rel}`]);
  } catch {
    return null;
  }
};
const asideDir = (dir, topic) =>
  resolve(dir, git(dir, ["rev-parse", "--git-path", `risa-plans/${topic}.aside`]).trim());

/**
 * The trunk's copy of the config file in use, loaded as loadConfig loads it (RISA-1314):
 * FILE's path in its own checkout, read at TRUNK in DIR. FALLBACK when FILE lies in no
 * checkout, the trunk has no copy, or its copy doesn't load.
 * @param {string} dir the worktree
 * @param {string} trunk
 * @param {Record<string, any>} fallback the worktree's config
 * @param {string | undefined} file
 * @returns {Record<string, any>}
 */
export function trunkConfig(dir, trunk, fallback, file) {
  const top = file && checkoutRoot(dirname(file));
  if (!file || !top) return fallback;
  const rel = relative(top, resolve(file));
  const text = show(dir, trunk, rel.split(sep).join("/"));
  if (text === null) return fallback;
  const tmp = mkdtempSync(join(tmpdir(), "risa-trunk-config-"));
  try {
    const copy = join(tmp, rel);
    mkdirSync(dirname(copy), { recursive: true });
    writeFileSync(copy, text);
    return loadConfig({ path: copy }).config;
  } catch (e) {
    if (e instanceof ConfigError) return fallback;
    throw e;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * The topic's plan files the trunk deleted and DIR's HEAD tracks (repo-relative), for a
 * store topic (by the trunk's config, trunkConfig); the ones the branch changed since the
 * merge base copied aside.
 * @param {Record<string, any>} config a valid config, the worktree's
 * @param {string} topic
 * @param {string} dir the worktree
 * @param {string} trunk
 * @param {AsideOpts} [opts]
 * @returns {string[]}
 */
export function aside(config, topic, dir, trunk, { env = process.env, configFile } = {}) {
  const rels = PLAN_KINDS.map((kind) => `${config.paths.plans}/${topic}-${kind}.md`);
  const deleted = new Set(
    git(dir, ["diff", "--name-only", "--diff-filter=D", `HEAD...${trunk}`, "--", ...rels])
      .split("\n")
      .filter(Boolean),
  );
  const moved = rels.filter((rel) => deleted.has(rel) && show(dir, "HEAD", rel) !== null);
  if (!moved.length || planHome(trunkConfig(dir, trunk, config, configFile), topic, { env }) !== "store")
    return [];
  const base = git(dir, ["merge-base", "HEAD", trunk]).trim();
  const to = asideDir(dir, topic);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const rel of moved) {
    const path = join(dir, rel);
    const text = existsSync(path) ? readFileSync(path, "utf8") : show(dir, "HEAD", rel);
    if (text !== null && text !== show(dir, base, rel))
      writeFileSync(join(to, rel.slice(rel.lastIndexOf("/") + 1)), text);
  }
  return moved;
}

/**
 * The copies aside back as the worktree's pulled copy, saved to the store when they
 * differ from it. One line.
 * @param {Record<string, any>} config a valid config
 * @param {string} topic
 * @param {string} dir the worktree
 * @param {Opts} [opts]
 * @returns {string}
 */
export function restore(config, topic, dir, { env = process.env } = {}) {
  const from = asideDir(dir, topic);
  const names = existsSync(from) ? readdirSync(from).sort() : [];
  for (const name of names) {
    mkdirSync(join(dir, config.paths.plans), { recursive: true });
    writeFileSync(join(dir, config.paths.plans, name), readFileSync(join(from, name), "utf8"));
  }
  try {
    pull(config, topic, dir, { env, keep: true });
  } catch (e) {
    // The branch's copies stay, out of git; the pull and the save wait for the store.
    exclude(config, dir, topic);
    rmSync(from, { recursive: true, force: true });
    const why = e instanceof Error ? e.message : String(e);
    return `${topic}'s plan left git, the branch's copies kept in the worktree; not pulled or saved (${why}): plans pull ${topic} --keep, then plans save ${topic}`;
  }
  rmSync(from, { recursive: true, force: true });
  const what = `${topic}'s plan left git for the store's pulled copy`;
  try {
    const saved = save(config, topic, dir, `docs(${topic}): the branch's plan copies, moved by a sync`, {
      env,
      log: () => {},
    });
    return `${what}; ${saved.lines.join("; ")}`;
  } catch (e) {
    return `${what}; not saved (${e instanceof Error ? e.message : e}): plans save ${topic}`;
  }
}

/**
 * A pulled copy's unsaved edit (one a sync couldn't save, RISA-1242) saved to the store:
 * one line, or "" when the worktree has no recorded base or no edit. Detects the edit as
 * `plans status` does, locally: a copy whose blob differs from its recorded base. Never
 * writes the worktree's copies; a save that fails keeps them, naming `plans save`.
 * @param {Record<string, any>} config a valid config
 * @param {string} topic
 * @param {string} dir the worktree
 * @param {Opts} [opts]
 * @returns {string}
 */
export function retry(config, topic, dir, { env = process.env } = {}) {
  const base = resolve(dir, git(dir, ["rev-parse", "--git-path", `risa-plans/${topic}.base`]).trim());
  if (!existsSync(base) || status(config, topic, dir, { env, fetch: false }).code === 0) return "";
  const what = `${topic}'s plan had an edit no sync saved`;
  try {
    const saved = save(config, topic, dir, `docs(${topic}): the plan edit an earlier sync couldn't save`, {
      env,
      log: () => {},
    });
    return `${what}; ${saved.lines.join("; ")}`;
  } catch (e) {
    return `${what}; not saved (${e instanceof Error ? e.message : e}): plans save ${topic}`;
  }
}

/** The copies aside removed. @param {string} topic @param {string} dir */
export function drop(topic, dir) {
  rmSync(asideDir(dir, topic), { recursive: true, force: true });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, topic, dir, trunk] = process.argv.slice(2);
  try {
    const { config, path } = loadConfig();
    if (cmd === "aside")
      for (const rel of aside(config, topic, dir, trunk, { configFile: path })) console.log(rel);
    else if (cmd === "restore") console.log(restore(config, topic, dir));
    else if (cmd === "drop") drop(topic, dir);
    else if (cmd === "retry") {
      const line = retry(config, topic, dir);
      if (line) console.log(line);
    } else {
      console.error(`plan-sync: unknown command "${cmd ?? ""}" (aside, restore, drop, retry)`);
      process.exit(2);
    }
  } catch (e) {
    // One line, no stack (RISA-1241): an aside that can't read the store stops the sync
    // before its merge, and nothing is left behind.
    const why = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim();
    const next =
      cmd === "aside" ? "; the sync stopped before merging: sync again once the store is reachable" : "";
    console.error(`plan-sync: ${cmd} ${topic ?? ""}: ${why}${next}`);
    process.exit(1);
  }
}
