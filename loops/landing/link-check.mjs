// Whether this machine's `risa` link runs the newest release (RISA-1316). `risa ship`
// and `risa install` install a release in HOME/.risa/releases/v<version>, then relink
// (RISA-1456): a missing link, or one into the releases folder running an older release,
// is pointed at the new one (a pinned project runs its pin whatever the link says); any
// other link (a dev checkout's) is left, and `--no-link` skips it. These say what's left,
// and name the configured repos whose pin is below the release; release/ship.ts's
// notify ends with them (step= lines), and `status` prints linkPart.
//
//   binLink(env)          the link: RISA_BIN_LINK (empty: none), else HOME/.local/bin/risa
//   releasesDir(env)      RISA_RELEASES_DIR, else HOME/.risa/releases
//   linkedVersion(link)   the version the link runs (its folder's package.json), or null
//   linkStep(version, dir, env)  the step when the link doesn't run DIR's bin/risa
//   relink(link, dir, env)  points LINK at DIR's bin/risa when it's missing or an older
//                         release's: { relinked, line } (line says what it did, or why not)
//   relinkTo(link, dir, env)  points LINK back at DIR's bin/risa whatever its version (a
//                         failed upgrade's rollback), only a symlink into the releases folder
//   pinnedBelow(version, repos, env)  the line naming the repos pinned below VERSION
//   linkPart(env)         status's flag and pinned line for the newest installed release
//
// Tests set RISA_BIN_LINK and RISA_RELEASES_DIR (test-env.mjs sets the link empty), so
// none reads the real ~/.local/bin.
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { ConfigError, configIn, loadConfig } from "../config/config.mjs";
import { MachineConfigError, loadMachineConfig } from "../config/machine.mjs";

/** The variable naming the link (tests point it elsewhere; empty: no link). */
export const LINK_VAR = "RISA_BIN_LINK";

/** A version's parts: [major, minor, patch, pre] (pre "" for a release), or null. */
export const versionParts = (/** @type {string} */ v) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? ""] : null;
};

/** Below 0 when A is below B, 0 when equal, above 0 when above (a pre-release is below its release). */
export function compareVersions(/** @type {string} */ a, /** @type {string} */ b) {
  const [pa, pb] = [versionParts(a), versionParts(b)];
  if (!pa || !pb) throw new Error(`not a version: ${pa ? b : a}`);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return Number(pa[i]) - Number(pb[i]);
  const [ra, rb] = [String(pa[3]), String(pb[3])];
  if (ra === rb) return 0;
  if (!ra) return 1;
  if (!rb) return -1;
  return comparePre(ra.split("."), rb.split("."));
}

/** Semver's pre-release order: identifier by identifier, numbers as numbers and below words, a shorter list below. */
function comparePre(/** @type {string[]} */ a, /** @type {string[]} */ b) {
  const numeric = (/** @type {string} */ s) => /^\d+$/.test(s);
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const [x, y] = [a[i], b[i]];
    if (x === y) continue;
    if (numeric(x) && numeric(y)) return Number(x) - Number(y);
    if (numeric(x)) return -1;
    if (numeric(y)) return 1;
    return x < y ? -1 : 1;
  }
  return a.length - b.length;
}

/** A version without its `v`. */
const bare = (/** @type {string} */ v) => String(v).trim().replace(/^v/, "");

/** HOME's .local/bin/risa: the link the README makes. */
const defaultLink = (/** @type {Record<string, string | undefined>} */ env) =>
  join(env.HOME || homedir(), ".local", "bin", "risa");

/** The link: RISA_BIN_LINK (empty: none), else HOME/.local/bin/risa. */
export function binLink(env = process.env) {
  const set = env[LINK_VAR];
  if (set !== undefined) return set || null;
  return defaultLink(env);
}

/** The releases folder: RISA_RELEASES_DIR, else HOME's .risa/releases. */
export const releasesDir = (env = process.env) =>
  env.RISA_RELEASES_DIR || join(env.HOME || homedir(), ".risa", "releases");

/** The link as the ln line names it: ~/.local/bin/risa when it is HOME's. */
const linkName = (/** @type {string} */ link, /** @type {Record<string, string | undefined>} */ env) =>
  link === defaultLink(env) ? "~/.local/bin/risa" : link;

/** The step that links DIR's bin/risa. */
const lnLine = (/** @type {string} */ dir, /** @type {string} */ link, env = process.env) =>
  `ln -sf ${dir}/bin/risa ${linkName(link, env)}`;

/** Whether LINK exists as a link or file (a dangling link counts). */
const present = (/** @type {string} */ p) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    // fallback: nothing there is not present
    return false;
  }
};

/** LINK's target, resolved; null when it doesn't resolve. */
const resolved = (/** @type {string} */ p) => {
  try {
    return realpathSync(p);
  } catch {
    // fallback: a missing or dangling path doesn't resolve
    return null;
  }
};

/** The version the link runs: its tool folder's (bin/risa's parent's) package.json version, or null. */
export function linkedVersion(/** @type {string} */ link) {
  const to = resolved(link);
  if (!to) return null;
  try {
    const v = JSON.parse(readFileSync(join(dirname(dirname(to)), "package.json"), "utf8")).version;
    return typeof v === "string" && versionParts(v) ? bare(v) : null;
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT")
      console.error(`link-check: couldn't read the linked version: ${/** @type {Error} */ (e).message}`);
    return null;
  }
}

/**
 * The step to tell the user when the link doesn't run DIR's bin/risa (VERSION's
 * install); null when it does, or when there is no link.
 * @param {string} version @param {string} dir @param {Record<string, string | undefined>} [env]
 */
export function linkStep(version, dir, env = process.env) {
  const link = binLink(env);
  if (!link || !present(link)) return null;
  const to = resolved(link);
  if (to && to === resolved(join(dir, "bin", "risa"))) return null;
  const runs = linkedVersion(link);
  return `this machine still runs ${runs ? `v${runs}` : "another risa"}: ask the user to link v${bare(version)}: ${lnLine(dir, link, env)}`;
}

/** Whether P is RELEASES or inside it. */
const inside = (/** @type {string} */ p, /** @type {string} */ releases) =>
  p === releases || p.startsWith(releases.endsWith(sep) ? releases : releases + sep);

/**
 * Point LINK at DIR's bin/risa (DIR a release folder, its parent the releases folder)
 * when LINK is missing, or a symlink into the releases folder whose release
 * (linkedVersion; a dangling one counts as older) is below DIR's: a temp symlink beside
 * it, renamed over it. A link at DIR's release or a newer one, and anything that isn't
 * a symlink into the releases folder (a dev checkout's link, a file), is left alone.
 * Nothing else beside LINK is touched. `line` says what it did, or why not. BEFORE, when
 * given, runs right before the write and returns null to go on or why to wait
 * (install.mjs's busy machine): then nothing is written, `waits` holds the reason and
 * `line` is `waits: <why>`.
 * @param {string} link @param {string} dir @param {Record<string, string | undefined>} [env]
 * @param {{ before?: () => string | null }} [opts]
 * @returns {{ relinked: boolean, line: string, waits?: string }}
 */
export function relink(link, dir, env = process.env, { before } = {}) {
  const name = linkName(link, env);
  const target = join(dir, "bin", "risa");
  // The folder's name (v<version>), as status names it; else its package.json's version.
  const want = versionParts(basename(dir)) ? bare(basename(dir)) : (linkedVersion(target) ?? basename(dir));
  let from = "none";
  if (present(link)) {
    const left = outsideReleases(link, dir, name);
    if (left) return left;
    const real = resolved(link);
    const runs = linkedVersion(link);
    if (real && real === resolved(target))
      return { relinked: false, line: `left ${name}: it runs v${runs ?? want} already` };
    if (runs && versionParts(want) && compareVersions(runs, want) >= 0)
      return {
        relinked: false,
        line: `left ${name}: it runs v${runs}${runs === want ? " already" : `, newer than v${want}`}`,
      };
    from = runs ? `v${runs}` : "a missing release";
  }
  return writeLink(link, target, name, `${from} → v${want}`, before);
}

/**
 * Relink's and relinkTo's guard on a present LINK (NAME in lines): the `left` result when
 * it isn't a symlink, or links (literally and really) outside DIR's parent, the releases
 * folder; null when it may move.
 * @param {string} link @param {string} dir @param {string} name
 * @returns {{ relinked: false, line: string } | null}
 */
function outsideReleases(link, dir, name) {
  if (!lstatSync(link).isSymbolicLink()) return { relinked: false, line: `left ${name}: it isn't a symlink` };
  const releases = resolve(dirname(dir));
  const to = resolve(dirname(link), readlinkSync(link));
  const real = resolved(link);
  if (!inside(to, releases) && !(real && inside(real, resolved(releases) ?? releases)))
    return { relinked: false, line: `left ${name}: it links ${to}, outside ${releases}` };
  return null;
}

/**
 * BEFORE's busy hook, then a temp symlink to TARGET beside LINK renamed over it (relink's
 * and relinkTo's write); MOVE names the move in the `relinked` line.
 * @param {string} link @param {string} target @param {string} name @param {string} move
 * @param {(() => string | null) | undefined} before
 * @returns {{ relinked: boolean, line: string, waits?: string }}
 */
function writeLink(link, target, name, move, before) {
  const waits = before?.();
  if (waits) return { relinked: false, line: `waits: ${waits}`, waits };
  const tmp = join(dirname(link), `.${basename(link)}.relink-${process.pid}`);
  try {
    mkdirSync(dirname(link), { recursive: true });
    rmSync(tmp, { force: true });
    symlinkSync(target, tmp);
    renameSync(tmp, link);
  } catch (e) {
    rmSync(tmp, { force: true });
    return { relinked: false, line: `can't relink ${name}: ${/** @type {Error} */ (e).message}` };
  }
  return { relinked: true, line: `relinked ${name}: ${move}` };
}

/**
 * Point LINK back at DIR's bin/risa whatever its version (RISA-1677: a failed upgrade's
 * rollback; relink only moves forward). Only a symlink into the releases folder (DIR's
 * parent) moves, and only to a DIR that has a bin/risa; a missing link, a file, a link
 * elsewhere (a dev checkout's) is left, `line` saying why. BEFORE and the write are
 * relink's: a busy machine leaves it, `waits` holding the reason.
 * @param {string} link @param {string} dir @param {Record<string, string | undefined>} [env]
 * @param {{ before?: () => string | null }} [opts]
 * @returns {{ relinked: boolean, line: string, waits?: string }}
 */
export function relinkTo(link, dir, env = process.env, { before } = {}) {
  const name = linkName(link, env);
  const target = join(dir, "bin", "risa");
  const want = versionParts(basename(dir)) ? bare(basename(dir)) : (linkedVersion(target) ?? basename(dir));
  if (!present(link)) return { relinked: false, line: `left ${name}: it isn't there` };
  const left = outsideReleases(link, dir, name);
  if (left) return left;
  const real = resolved(link);
  if (!present(target)) return { relinked: false, line: `left ${name}: ${target} isn't there` };
  if (real && real === resolved(target))
    return { relinked: false, line: `left ${name}: it runs v${want} already` };
  const runs = linkedVersion(link);
  return writeLink(link, target, name, `${runs ? `v${runs}` : "a missing release"} → v${want}`, before);
}

/**
 * The line naming each repo in REPOS (paths) whose config pins a risaVersion below
 * VERSION, as `pinned below v<version>: <name> (v<pin>), …`; null when none does. A repo
 * named twice counts once; one whose config doesn't load is left out.
 * @param {string} version @param {string[]} repos @param {Record<string, string | undefined>} [env]
 */
export function pinnedBelow(version, repos, env = process.env) {
  const below = [];
  const seen = new Set();
  for (const repo of repos) {
    const key = resolved(repo) ?? repo;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const path = configIn(repo);
      if (!path) continue;
      const { config } = loadConfig({ path, env });
      const pin = config.risaVersion;
      if (pin && versionParts(pin) && compareVersions(pin, version) < 0)
        below.push(`${config.name} (v${bare(pin)})`);
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
    }
  }
  return below.length ? `pinned below v${bare(version)}: ${below.join(", ")}` : null;
}

/**
 * Each of REPOS' project configs, by repo: its loaded config, `{ error }` (the
 * ConfigError's lines joined) when it doesn't load, or null when the repo has none
 * (install's steps, install-hooks.ts).
 * @param {string[]} repos @param {Record<string, string | undefined>} [env]
 * @returns {Record<string, { config: Record<string, any> } | { error: string } | null>}
 */
export function repoConfigs(repos, env = process.env) {
  /** @type {Record<string, { config: Record<string, any> } | { error: string } | null>} */
  const out = {};
  for (const repo of repos) {
    try {
      const path = configIn(repo);
      out[repo] = path ? loadConfig({ path, env }) : null;
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      out[repo] = { error: e.message.replace(/\n/g, "; ") };
    }
  }
  return out;
}

/** The machine config's repo paths; none when it doesn't load. */
export function machineRepos(env = process.env) {
  try {
    return (loadMachineConfig({ env })?.repos ?? []).map((r) => r.path);
  } catch (e) {
    if (e instanceof MachineConfigError) return [];
    throw e;
  }
}

/** The newest release installed in DIR (its v<version> folders with a bin/risa), or null. */
export function newestInstalled(/** @type {string} */ dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT")
      console.error(`link-check: couldn't list the releases folder: ${/** @type {Error} */ (e).message}`);
    return null;
  }
  let best = null;
  for (const n of names) {
    if (!n.startsWith("v") || !versionParts(n) || !present(join(dir, n, "bin", "risa"))) continue;
    if (!best || compareVersions(n, best) > 0) best = n;
  }
  return best ? bare(best) : null;
}

/**
 * Status's link part: `RISA: installed v<Y> is newer than the linked v<X>: ln -sf …`
 * while the newest installed release is newer than the one the link runs, and the
 * repos pinned below it; no flag when they match or with no link, "" with no install.
 */
export function linkPart(env = process.env) {
  const newest = newestInstalled(releasesDir(env));
  if (!newest) return "";
  const link = binLink(env);
  const runs = link && present(link) ? linkedVersion(link) : null;
  const out = [];
  if (link && runs && compareVersions(newest, runs) > 0)
    out.push(
      `RISA: installed v${newest} is newer than the linked v${runs}: ${lnLine(join(releasesDir(env), `v${newest}`), link, env)}`,
    );
  const pinned = pinnedBelow(newest, machineRepos(env), env);
  if (pinned) out.push(pinned);
  return out.length ? `${out.join("\n")}\n\n` : "";
}
