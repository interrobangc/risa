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
//                                 the worktree as its pulled copy (plan-copy.ts's pull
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
import { checkoutRoot, ConfigError, loadConfig } from "../config/config.ts";
import { gitMissingPath } from "../shared/is-main.mjs";
import { exclude, pull, save, status, withCopies } from "./plan-copy.ts";
import { PLAN_KINDS, planFile, planHome } from "./plan-home.ts";

interface Opts {
  env?: Record<string, string | undefined>;
}
/** `configFile`: the config file in use (loadConfig's path), whose trunk copy decides the plan home. */
type AsideOpts = Opts & { configFile?: string };

const git = (dir: string, args: string[]): string =>
  execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
const show = (dir: string, ref: string, rel: string) => {
  try {
    return git(dir, ["show", `${ref}:${rel}`]);
  } catch (e) {
    const why = String((e as { stderr?: unknown }).stderr ?? "").trim() || (e as Error).message;
    // A trunk never fetched, or a repo with no commit yet, holds no file either.
    if (!gitMissingPath(why) && !/^fatal: invalid object name '/m.test(why))
      console.error(`plan-sync: reading ${rel} at ${ref} failed: ${why.split("\n").at(-1)}`);
    return null;
  }
};
const asideDir = (dir: string, topic: string) =>
  resolve(dir, git(dir, ["rev-parse", "--git-path", `risa-plans/${topic}.aside`]).trim());

/**
 * The trunk's copy of the config file in use, loaded as loadConfig loads it (RISA-1314):
 * FILE's path in its own checkout, read at TRUNK in DIR. FALLBACK when FILE lies in no
 * checkout, the trunk has no copy, or its copy doesn't load. DIR is the worktree,
 * FALLBACK the worktree's config.
 */
export function trunkConfig(
  dir: string,
  trunk: string,
  fallback: Record<string, any>,
  file: string | undefined,
): Record<string, any> {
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
 * merge base copied aside. CONFIG is a valid config, the worktree's; DIR the worktree.
 */
export function aside(
  config: Record<string, any>,
  topic: string,
  dir: string,
  trunk: string,
  { env = process.env, configFile }: AsideOpts = {},
): string[] {
  const rels = PLAN_KINDS.map((kind) => planFile(config, topic, kind));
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
 */
export function restore(
  config: Record<string, any>,
  topic: string,
  dir: string,
  { env = process.env }: Opts = {},
): string {
  const from = asideDir(dir, topic);
  const names = existsSync(from) ? readdirSync(from).sort() : [];
  withCopies(dir, topic, () => {
    for (const name of names) {
      mkdirSync(join(dir, config.paths.plans), { recursive: true });
      writeFileSync(join(dir, config.paths.plans, name), readFileSync(join(from, name), "utf8"));
    }
  });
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
 */
export function retry(
  config: Record<string, any>,
  topic: string,
  dir: string,
  { env = process.env }: Opts = {},
): string {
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

/** The copies aside removed. */
export function drop(topic: string, dir: string) {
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
