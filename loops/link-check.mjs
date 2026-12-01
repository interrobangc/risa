// Whether this machine's `risa` link runs the newest release (RISA-1316). `risa ship`
// installs a release in HOME/.risa/releases/v<version> but never touches the link
// (~/.local/bin/risa): relinking is the user's. These say so until it's done, and name
// the configured repos whose pin is below the release; release/ship.mjs's notify ends
// with them (step= lines), and `status` prints linkPart.
//
//   binLink(env)          the link: RISA_BIN_LINK (empty: none), else HOME/.local/bin/risa
//   releasesDir(env)      RISA_RELEASES_DIR, else HOME/.risa/releases
//   linkedVersion(link)   the version the link runs (its folder's package.json), or null
//   linkStep(version, dir, env)  the step when the link doesn't run DIR's bin/risa
//   pinnedBelow(version, repos, env)  the line naming the repos pinned below VERSION
//   linkPart(env)         status's flag and pinned line for the newest installed release
//
// Tests set RISA_BIN_LINK and RISA_RELEASES_DIR (test-env.mjs sets the link empty), so
// none reads the real ~/.local/bin.
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ConfigError, configIn, loadConfig } from "./config.mjs";
import { MachineConfigError, loadMachineConfig } from "./machine.mjs";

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
    return false;
  }
};

/** LINK's target, resolved; null when it doesn't resolve. */
const resolved = (/** @type {string} */ p) => {
  try {
    return realpathSync(p);
  } catch {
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
  } catch {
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
  } catch {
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
