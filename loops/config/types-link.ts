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
// The pin is the project's risaVersion, read as the pin step reads it (fleet/pin.ts's
// pinnedConfig and pinIn); RISA_NO_PIN and a run from a checkout or another release
// still link the pin. A project pinning none links this release's own types/. Refused
// (exit 1, one line, nothing changed): outside a git checkout, a config whose pin
// doesn't read, a pinned release not installed (its install line), one with no
// console types (no types/hub-read.d.mts: a release from before RISA-1912), and a real
// file or folder at `.risa-types`. A dangling link, or one to another release, is
// replaced. Neither reads the machine config, the hub or the store.
//
//   node types-link.ts moved <dir> <before>   after a landing, sync or dev-sync moved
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
import { gitMissingPath, isMain } from "../shared/is-main.mjs";
import { pinIn, pinInText, pinnedConfig } from "./project-pin.ts";

/** The link's name in the project root. */
export const LINK = ".risa-types";
/** The .gitignore line for it. */
export const IGNORE_LINE = `/${LINK}`;
/** The file a release with the console types has in its types/. */
export const MARK = "hub-read.d.mts";

type Env = Record<string, string | undefined>;
/** What a run reads, each with a default (withDefaults). */
type LinkOptions = { cwd?: string; env?: Env; home?: string; toolRoot?: string };

const USAGE = "usage: risa types link [--check]";
const FIX = "run risa types link";

/** A version without its `v` prefix. */
const bare = (v: string): string => String(v).trim().replace(/^v/, "");

/** PATH with its symlinks resolved, or null when it doesn't resolve. */
const realOrNull = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    // fallback: a path that doesn't resolve: null says so
    return null;
  }
};

/**
 * The types folder a project pinning PIN links: HOME's ~/.risa/releases/v<pin>/types,
 * or TOOL_ROOT's types/ when PIN is null; else the refusal line (the release not
 * installed, or without the console types). Reads only whether files exist.
 */
export function typesFolder({
  pin,
  home,
  toolRoot,
}: {
  pin: string | null;
  home: string;
  toolRoot: string;
}): { folder: string } | { refusal: string } {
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
 */
export function linkState(path: string, folder: string): "ok" | "missing" | "dangling" | "real" | "other" {
  let st;
  try {
    st = lstatSync(path);
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR")
      console.error(`types-link: ${path} can't be looked at: ${message}`);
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
 */
export function withLinkIgnore(text: string | null): { text: string; added: boolean } {
  const bareLine = (l: string) => l.trim().replace(/^\//, "");
  const have = (text ?? "").split("\n").some((l) => bareLine(l) === LINK);
  if (have) return { text: text ?? "", added: false };
  const head = text && !text.endsWith("\n") ? `${text}\n` : (text ?? "");
  return { text: `${head}${IGNORE_LINE}\n`, added: true };
}

/** The git top level of CWD, or null outside a checkout. */
function topOf(cwd: string): string | null {
  try {
    return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    // fallback: outside a checkout: null says so
    return null;
  }
}

/**
 * Where the project at CWD links: its root and the types folder, or the refusal line.
 */
export function resolveLink({
  cwd,
  env,
  home,
  toolRoot,
}: {
  cwd: string;
  env: Env;
  home: string;
  toolRoot: string;
}): { top: string; folder: string } | { refusal: string } {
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
    return { refusal: `risa types: ${(e as Error).message}` };
  }
  const t = typesFolder({ pin, home, toolRoot });
  return "refusal" in t ? t : { top, folder: t.folder };
}

/**
 * `risa types link`: makes or replaces the link and the ignore line.
 */
export function link(o: LinkOptions = {}): { code: number; line: string } {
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
 */
export function check(o: LinkOptions = {}): { code: number; line: string } {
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
 */
export function usesLink(top: string): boolean {
  if (lstatSync(join(top, LINK), { throwIfNoEntry: false })?.isSymbolicLink()) return true;
  const ignore = join(top, ".gitignore");
  return existsSync(ignore) && !withLinkIgnore(readFileSync(ignore, "utf8")).added;
}

/** FILE (relative to TOP) at commit REV, or null when it has none there. */
function showAt(top: string, rev: string, file: string): string | null {
  try {
    return execFileSync("git", ["-C", top, "show", `${rev}:${file}`], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    const why = String((e as { stderr?: unknown }).stderr ?? "").trim() || (e as Error).message;
    if (!gitMissingPath(why))
      console.error(`types-link: reading ${file} at ${rev} failed: ${why.split("\n").at(-1)}`);
    return null;
  }
}

/**
 * After a landing, sync or dev-sync moved the checkout at CWD from commit BEFORE
 * (RISA-1981): when the move changed the pin (risaVersion in the checkout's own
 * config, before and after read as fleet/pin.ts reads them) in a project that uses the
 * link (usesLink), links it as `risa types link` does. The checkout's own config is
 * the one read, whatever RISA_CONFIG says. Returns null when there is nothing to say,
 * else one line: the relink, or why it didn't and the hand command. Never throws.
 */
export function relinkMoved({
  cwd,
  before,
  env = process.env,
  home,
  toolRoot,
}: LinkOptions & { cwd: string; before: string }): { ok: boolean; line: string } | null {
  const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, ...own } = env;
  const top = topOf(cwd);
  if (!top || !usesLink(top)) return null;
  const hand = `${LINK} wasn't relinked: run risa types link in ${top}`;
  let was: string | null;
  let now: string | null;
  try {
    const file = pinnedConfig(own, top);
    const rel = file ? relative(top, file) : "";
    if (!file || !rel || rel.startsWith("..") || isAbsolute(rel)) return null;
    now = existsSync(file) ? pinIn(file) : null;
    const text = showAt(top, before, rel);
    was = text === null ? null : pinInText(text, `${rel} at ${before}`);
  } catch (e) {
    return { ok: false, line: `risa types: ${(e as Error).message}; ${hand}` };
  }
  if ((was && bare(was)) === (now && bare(now))) return null;
  let r;
  try {
    r = link({ cwd: top, env: own, home, toolRoot });
  } catch (e) {
    return { ok: false, line: `risa types: ${(e as Error).message}; ${hand}` };
  }
  if (r.code) return { ok: false, line: `${r.line}; ${hand}` };
  if (r.line.startsWith(`${LINK} already links`)) return null;
  return { ok: true, line: `relinked ${LINK} to ${now ? `v${bare(now)}` : "this release's types"}` };
}

/** O with this run's defaults. */
function withDefaults({
  cwd = process.cwd(),
  env = process.env,
  home,
  toolRoot,
}: LinkOptions = {}): Required<LinkOptions> {
  return {
    cwd,
    env,
    home: home ?? env.HOME ?? homedir(),
    toolRoot: toolRoot ?? join(dirname(fileURLToPath(import.meta.url)), "..", ".."),
  };
}

/** The command: ARGS after `types`. */
export function cli(args: string[]): number {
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
