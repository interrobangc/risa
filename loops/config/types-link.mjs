// `risa types link [--check]` (RISA-1912): a project's fixed path to its pinned release's
// console types (types/: hub-read.mjs and its declarations, json.d.mts), so its imports
// never change between releases.
//
//   risa types link           in the project root (the git top level), makes or replaces
//                             the `.risa-types` symlink to ~/.risa/releases/v<pin>/types
//                             and adds `/.risa-types` to .gitignore when missing; one line
//   risa types link --check   exit 0 when `.risa-types` resolves to that folder, else 1
//                             with one line naming `risa types link`
//
// The pin is the project's risaVersion, read as the pin step reads it (landing/pin.mjs's
// pinnedConfig and pinIn); RISA_NO_PIN and a run from a checkout or another release
// still link the pin. A project pinning none links this release's own types/. Refused
// (exit 1, one line, nothing changed): outside a git checkout, a config whose pin
// doesn't read, a pinned release not installed (its install line), one with no
// console types (no types/hub-read.d.mts: a release from before RISA-1912), and a real
// file or folder at `.risa-types`. A dangling link, or one to another release, is
// replaced. Neither reads the machine config, the hub or the store.
//
//   node types-link.mjs moved <dir> <before>   after a landing, sync or dev-sync moved
//                             the checkout at <dir> from commit <before> (RISA-1981):
//                             relinks when the move changed the pin, in a project that
//                             uses the link (relinkMoved); one line or none, exit 0
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { pinIn, pinInText, pinnedConfig } from "../landing/pin.mjs";

/** The link's name in the project root. */
export const LINK = ".risa-types";
/** The .gitignore line for it. */
export const IGNORE_LINE = `/${LINK}`;
/** The file a release with the console types has in its types/. */
export const MARK = "hub-read.d.mts";

const USAGE = "usage: risa types link [--check]";
const FIX = "run risa types link";

/** A version without its `v` prefix. @param {string} v */
const bare = (v) => String(v).trim().replace(/^v/, "");

/** PATH with its symlinks resolved, or null when it doesn't resolve. @param {string} path */
const realOrNull = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

/**
 * The types folder a project pinning PIN links: HOME's ~/.risa/releases/v<pin>/types,
 * or TOOL_ROOT's types/ when PIN is null; else the refusal line (the release not
 * installed, or without the console types). Reads only whether files exist.
 * @param {{ pin: string | null, home: string, toolRoot: string }} o
 * @returns {{ folder: string } | { refusal: string }}
 */
export function typesFolder({ pin, home, toolRoot }) {
  if (!pin) return { folder: join(resolve(toolRoot), "types") };
  const v = bare(pin);
  const release = join(home, ".risa", "releases", `v${v}`);
  if (!existsSync(release))
    return {
      refusal: `risa types: this project pins v${v} (risaVersion) but it isn't installed: risa install ${v}`,
    };
  const folder = join(release, "types");
  if (!existsSync(join(folder, MARK)))
    return { refusal: `v${v} carries no console types: bump the pin to a release that does` };
  return { folder };
}

/**
 * What is at PATH against FOLDER: `ok` (a link resolving to FOLDER), `missing`,
 * `dangling` (a link resolving nowhere), `real` (a file or folder, not a link) or
 * `other` (a link resolving elsewhere).
 * @param {string} path @param {string} folder
 * @returns {"ok" | "missing" | "dangling" | "real" | "other"}
 */
export function linkState(path, folder) {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return "missing";
  }
  if (!st.isSymbolicLink()) return "real";
  const at = realOrNull(path);
  if (!at) return "dangling";
  return at === realOrNull(folder) ? "ok" : "other";
}

/**
 * TEXT (a .gitignore, null when there is none) with IGNORE_LINE: a line already there
 * with or without its leading slash counts; one with a trailing slash matches only a
 * folder, never the link, so it doesn't (RISA-1931).
 * @param {string | null} text
 * @returns {{ text: string, added: boolean }}
 */
export function withLinkIgnore(text) {
  const bareLine = (/** @type {string} */ l) => l.trim().replace(/^\//, "");
  const have = (text ?? "").split("\n").some((l) => bareLine(l) === LINK);
  if (have) return { text: text ?? "", added: false };
  const head = text && !text.endsWith("\n") ? `${text}\n` : (text ?? "");
  return { text: `${head}${IGNORE_LINE}\n`, added: true };
}

/** The git top level of CWD, or null outside a checkout. @param {string} cwd */
function topOf(cwd) {
  try {
    return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Where the project at CWD links: its root and the types folder, or the refusal line.
 * @param {{ cwd: string, env: Record<string, string | undefined>, home: string, toolRoot: string }} o
 * @returns {{ top: string, folder: string } | { refusal: string }}
 */
export function resolveLink({ cwd, env, home, toolRoot }) {
  const top = topOf(cwd);
  if (!top) return { refusal: `risa types: ${cwd} isn't in a git checkout` };
  let pin;
  try {
    const file = pinnedConfig(env, top);
    const explicit = env.RISA_CONFIG && env.RISA_CONFIG !== env.RISA_CONFIG_FOUND;
    if (explicit && file && !existsSync(file))
      return { refusal: `risa types: RISA_CONFIG names ${file}, which doesn't exist` };
    pin = file && existsSync(file) ? pinIn(file) : null;
  } catch (e) {
    return { refusal: `risa types: ${/** @type {Error} */ (e).message}` };
  }
  const t = typesFolder({ pin, home, toolRoot });
  return "refusal" in t ? t : { top, folder: t.folder };
}

/**
 * `risa types link`: makes or replaces the link and the ignore line.
 * @param {{ cwd?: string, env?: Record<string, string | undefined>, home?: string, toolRoot?: string }} [o]
 * @returns {{ code: number, line: string }}
 */
export function link(o = {}) {
  const r = resolveLink(withDefaults(o));
  if ("refusal" in r) return { code: 1, line: r.refusal };
  const path = join(r.top, LINK);
  const state = linkState(path, r.folder);
  if (state === "real")
    return { code: 1, line: `${LINK} is a real file or folder, not a link: move it, then ${FIX}` };
  if (state !== "ok") {
    // A new link renamed over the old one, so the path is never missing between.
    const tmp = `${path}.${process.pid}.tmp`;
    symlinkSync(r.folder, tmp);
    renameSync(tmp, path);
  }
  const ignore = join(r.top, ".gitignore");
  const before = existsSync(ignore) ? readFileSync(ignore, "utf8") : null;
  const { text, added } = withLinkIgnore(before);
  if (added) writeFileSync(ignore, text);
  const head = state === "ok" ? `${LINK} already links ${r.folder}` : `${LINK} -> ${r.folder}`;
  return { code: 0, line: added ? `${head}; added ${IGNORE_LINE} to .gitignore` : head };
}

/**
 * `risa types link --check`: 0 when the link resolves to the pinned folder, else 1.
 * @param {{ cwd?: string, env?: Record<string, string | undefined>, home?: string, toolRoot?: string }} [o]
 * @returns {{ code: number, line: string }}
 */
export function check(o = {}) {
  const r = resolveLink(withDefaults(o));
  if ("refusal" in r) return { code: 1, line: r.refusal };
  const path = join(r.top, LINK);
  const state = linkState(path, r.folder);
  const lines = {
    ok: `${LINK} links ${r.folder}`,
    missing: `${LINK} is missing: ${FIX}`,
    dangling: `${LINK} is a dangling link: ${FIX}`,
    real: `${LINK} is a real file or folder, not a link: move it, then ${FIX}`,
    other: `${LINK} links ${realOrNull(path)}, not ${r.folder}: ${FIX}`,
  };
  return { code: state === "ok" ? 0 : 1, line: lines[state] };
}

/**
 * Whether the project at TOP uses the link: a `.risa-types` link there (dangling or
 * not), or the .gitignore line `risa types link` adds (a fresh worktree has no link).
 * @param {string} top
 */
export function usesLink(top) {
  if (lstatSync(join(top, LINK), { throwIfNoEntry: false })?.isSymbolicLink()) return true;
  const ignore = join(top, ".gitignore");
  return existsSync(ignore) && !withLinkIgnore(readFileSync(ignore, "utf8")).added;
}

/** FILE (relative to TOP) at commit REV, or null when it has none there. @param {string} top @param {string} rev @param {string} file */
function showAt(top, rev, file) {
  try {
    return execFileSync("git", ["-C", top, "show", `${rev}:${file}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

/**
 * After a landing, sync or dev-sync moved the checkout at CWD from commit BEFORE
 * (RISA-1981): when the move changed the pin (risaVersion in the checkout's own
 * config, before and after read as landing/pin.mjs reads them) in a project that uses the
 * link (usesLink), links it as `risa types link` does. The checkout's own config is
 * the one read, whatever RISA_CONFIG says. Returns null when there is nothing to say,
 * else one line: the relink, or why it didn't and the hand command. Never throws.
 * @param {{ cwd: string, before: string, env?: Record<string, string | undefined>, home?: string, toolRoot?: string }} o
 * @returns {{ ok: boolean, line: string } | null}
 */
export function relinkMoved({ cwd, before, env = process.env, home, toolRoot }) {
  const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, ...own } = env;
  const top = topOf(cwd);
  if (!top || !usesLink(top)) return null;
  const hand = `${LINK} wasn't relinked: run risa types link in ${top}`;
  let was, now;
  try {
    const file = pinnedConfig(own, top);
    const rel = file ? relative(top, file) : "";
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
    now = existsSync(/** @type {string} */ (file)) ? pinIn(/** @type {string} */ (file)) : null;
    const text = showAt(top, before, rel);
    was = text === null ? null : pinInText(text, `${rel} at ${before}`);
  } catch (e) {
    return { ok: false, line: `risa types: ${/** @type {Error} */ (e).message}; ${hand}` };
  }
  if ((was && bare(was)) === (now && bare(now))) return null;
  let r;
  try {
    r = link({ cwd: top, env: own, home, toolRoot });
  } catch (e) {
    return { ok: false, line: `risa types: ${/** @type {Error} */ (e).message}; ${hand}` };
  }
  if (r.code) return { ok: false, line: `${r.line}; ${hand}` };
  if (r.line.startsWith(`${LINK} already links`)) return null;
  return { ok: true, line: `relinked ${LINK} to ${now ? `v${bare(now)}` : "this release's types"}` };
}

/**
 * O with this run's defaults.
 * @param {{ cwd?: string, env?: Record<string, string | undefined>, home?: string, toolRoot?: string }} o
 */
function withDefaults({ cwd = process.cwd(), env = process.env, home, toolRoot } = {}) {
  return {
    cwd,
    env,
    home: home ?? env.HOME ?? homedir(),
    toolRoot: toolRoot ?? join(dirname(fileURLToPath(import.meta.url)), "..", ".."),
  };
}

/** The command: ARGS after `types`. @param {string[]} args @returns {number} */
export function cli(args) {
  const [sub, ...rest] = args;
  if (sub === "moved" && rest.length === 2) {
    const r = relinkMoved({ cwd: rest[0], before: rest[1] });
    if (r) (r.ok ? console.log : console.error)(r.line);
    return 0;
  }
  const checking = rest.length === 1 && rest[0] === "--check";
  if (sub !== "link" || (rest.length && !checking)) {
    console.error(USAGE);
    return 2;
  }
  const r = checking ? check() : link();
  (r.code ? console.error : console.log)(r.line);
  return r.code;
}

if (isMain(import.meta.url)) process.exitCode = cli(process.argv.slice(2));
