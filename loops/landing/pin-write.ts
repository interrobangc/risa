// `risa pin <version>` (RISA-1673): move a project's Risa pins together. The tag's commit
// comes from the origin `risa install` clones from (the running tool's): the `^{}` line
// of `git ls-remote`, else the tag's own line for a lightweight tag; no tag refuses with
// nothing written. Then `risaVersion` in the project's config is rewritten in place (only
// its value: the file's layout kept), and, only where the config's `pin.package` names a
// package.json dependency, that dependency's `github:<owner>/<repo>` spec moves to the
// tag's commit and `pnpm install` runs; a lockfile changed beyond that package's own
// entries (lockfileBeyondRisa) refuses, and the config, package.json and lockfile go back
// as they were.
//
//   risa pin <version>   prints `pin=v<x> risaVersion` and, with a package, `pin=<name> <sha>`;
//                        exit 0, or 2 on a refusal (its reason on stderr)
//
// After a write, a project using the types link (types-link.mjs usesLink) has it relinked
// to the new pin (RISA-2901): `pin=types <line>`, or a `warning=` line when it can't be
// (the release not installed, no console types); the pin has moved either way.
//
// The runner (git, pnpm) is injected: pinWrite reads and writes only files in CWD.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkoutRoot, configIn, isVersion } from "../config/config.mjs";
import { link, usesLink } from "../config/types-link.mjs";
import { isMain } from "../shared/is-main.mjs";
import { gitLine } from "./install.mjs";

/** What a command's run returned. */
export type RunResult = { status: number | null; stdout: string; stderr: string };

/** Runs CMD with ARGS in CWD. */
export type PinRun = (cmd: string, args: string[], opts: { cwd: string }) => RunResult;

/** How many lines beyond Risa's entries a refusal names. */
const NAMED = 3;

/** The sections a lockfile lists an importer's dependencies (and older ones' specifiers) under. */
const DEP_SECTIONS = new Set([
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
  "specifiers",
]);

/** A YAML line's key: a quoted key's text, else the text before its first `: ` or a final `:`; null for none. */
function keyOf(text: string): string | null {
  const q = text[0];
  if (q === "'" || q === '"') {
    const end = text.indexOf(q, 1);
    return end > 0 && text[end + 1] === ":" ? text.slice(1, end) : null;
  }
  if (text.startsWith("- ")) return null;
  const sep = text.indexOf(": ");
  if (sep > 0) return text.slice(0, sep);
  return text.endsWith(":") ? text.slice(0, -1) : null;
}

type Line = { text: string; path: string[] };

/** Each non-blank line of a lockfile with its key path (its ancestors' keys, then its own). */
function linesOf(lockfile: string): Line[] {
  const stack: { indent: number; key: string }[] = [];
  const out: Line[] = [];
  for (const raw of lockfile.split("\n")) {
    const text = raw.trim();
    if (!text) continue;
    const indent = raw.length - raw.trimStart().length;
    while (stack.length && (stack.at(-1)?.indent ?? 0) >= indent) stack.pop();
    const key = keyOf(text);
    const path = [...stack.map((s) => s.key), key ?? text];
    out.push({ text, path });
    if (key !== null) stack.push({ indent, key });
  }
  return out;
}

/** A package key's name: `risa` of `risa@…`, `/risa@1.0.0` and `'@a/risa@…'`; null when it names none. */
function nameOfKey(key: string): string | null {
  const k = key.replace(/^\//, "");
  const at = k.indexOf("@", k.startsWith("@") ? 1 : 0);
  return at > 0 ? k.slice(0, at) : null;
}

/**
 * The packages/snapshots keys that are NAME's own entries: a key `NAME@…` (pnpm 6 and
 * on), or one whose block names it (`name: NAME`, an older lockfile's git dependency).
 */
function ownKeys(lines: Line[], name: string): Set<string> {
  const own = new Set<string>();
  for (const { text, path } of lines) {
    if ((path[0] !== "packages" && path[0] !== "snapshots") || path.length < 2) continue;
    const key = path[1] ?? "";
    if (path.length === 2 && nameOfKey(key) === name) own.add(key);
    if (path.length === 3 && path[2] === "name" && keyOf(text) === "name") {
      const value = text.slice(text.indexOf(": ") + 2).replace(/^['"]|['"]$/g, "");
      if (value === name) own.add(key);
    }
  }
  return own;
}

/** True when LINE is in NAME's own entries: its package or snapshot block, or its importer entry. */
function isOwn(line: Line, name: string, own: Set<string>): boolean {
  const { path } = line;
  if ((path[0] === "packages" || path[0] === "snapshots") && own.has(path[1] ?? "")) return true;
  for (let i = 0; i + 1 < path.length; i++)
    if (DEP_SECTIONS.has(path[i] ?? "") && path[i + 1] === name && (i === 0 || path[0] === "importers"))
      return true;
  return false;
}

/**
 * The lines changed between the lockfiles BEFORE and AFTER outside package NAME's own
 * entries (its package and snapshot blocks, and its importer entries: specifier and
 * version), each `- <line>` (gone) or `+ <line>` (new), gone ones first, in file
 * order. A line counts by its text and its key path, so one moved to another block is
 * a change; a reorder alone isn't. Empty: only Risa's own entries changed. Pure.
 */
export function lockfileBeyondRisa(before: string, after: string, name: string): string[] {
  const a = linesOf(before);
  const b = linesOf(after);
  const ownA = ownKeys(a, name);
  const ownB = ownKeys(b, name);
  const id = (l: Line) => `${l.path.join("\u0000")}\u0001${l.text}`;
  const count = (lines: Line[], own: Set<string>) => {
    const m = new Map<string, number>();
    for (const l of lines) if (!isOwn(l, name, own)) m.set(id(l), (m.get(id(l)) ?? 0) + 1);
    return m;
  };
  const inA = count(a, ownA);
  const inB = count(b, ownB);
  const missing = (lines: Line[], own: Set<string>, other: Map<string, number>, sign: string) => {
    const left = new Map(other);
    const out: string[] = [];
    for (const l of lines) {
      if (isOwn(l, name, own)) continue;
      const n = left.get(id(l)) ?? 0;
      if (n > 0) left.set(id(l), n - 1);
      else out.push(`${sign} ${l.text}`);
    }
    return out;
  };
  return [...missing(a, ownA, inB, "-"), ...missing(b, ownB, inA, "+")];
}

/**
 * The commit tag `v<version>` names on ORIGIN: its `^{}` line, else its own (a lightweight
 * tag); null for none; `{ error }` with git's line when ls-remote itself fails.
 */
function tagCommit(
  run: PinRun,
  cwd: string,
  origin: string,
  version: string,
): string | null | { error: string } {
  const tag = `refs/tags/v${version}`;
  const r = run("git", ["ls-remote", origin, tag, `${tag}^{}`], { cwd });
  if (r.status !== 0) return { error: gitLine(r.stderr) };
  const refs = new Map<string, string>();
  for (const line of r.stdout.split("\n")) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (sha && ref && /^[0-9a-f]{40}$/.test(sha)) refs.set(ref, sha);
  }
  return refs.get(`${tag}^{}`) ?? refs.get(tag) ?? null;
}

/** RE's special characters escaped. */
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** TEXT with the first `"KEY": "<old>"` pair's value replaced by VALUE (layout kept); null when it has none. */
function replaceValue(text: string, key: string, old: string, value: string): string | null {
  const re = new RegExp(`("${escape(key)}"\\s*:\\s*)"${escape(old)}"`);
  return re.test(text) ? text.replace(re, (_, head: string) => `${head}${JSON.stringify(value)}`) : null;
}

/** `{ owner/repo }` of a `github:<owner>/<repo>[#ref]` spec, else null. */
function githubRepo(spec: string): string | null {
  const m = /^github:([\w.-]+\/[\w.-]+)(#.*)?$/.exec(spec);
  return m?.[1] ?? null;
}

/** A file's text, or null when it isn't there. */
const readOrNull = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : null);

/**
 * After a pin moved in CWD: relink `.risa-types` in a project using it (RISA-2901), one
 * `pin=types` line, or a `warning=` line when it can't; nothing in a project without it.
 * The project's own config is the one read, whatever RISA_CONFIG says.
 */
function relinkTypes(
  cwd: string,
  home: string | undefined,
  toolRoot: string | undefined,
  out: (l: string) => void,
) {
  if (!usesLink(cwd)) return;
  const { RISA_CONFIG: _c, RISA_CONFIG_FOUND: _f, ...env } = process.env;
  let r: { code: number; line: string };
  try {
    r = link({ cwd, env, home, toolRoot });
  } catch (e) {
    r = { code: 1, line: e instanceof Error ? e.message : String(e) };
  }
  if (r.code) out(`warning=.risa-types wasn't relinked (${r.line}): run risa types link`);
  else out(`pin=types ${r.line}`);
}

/**
 * Move the project at CWD to Risa VERSION (see the header). ORIGIN: the URL the tag is
 * read from; RUN: the injected git and pnpm. Returns the exit code: 0, or 2 on a refusal.
 */
export function pinWrite({
  cwd,
  version,
  origin,
  run,
  out = (l) => console.log(l),
  err = (l) => console.error(l),
  home,
  toolRoot,
}: {
  cwd: string;
  version: string;
  origin: string | null;
  run: PinRun;
  out?: (line: string) => void;
  err?: (line: string) => void;
  /** The home the types link's releases are read from (default: HOME). */
  home?: string;
  /** This tool's root, for a project pinning none (default: the running tool's). */
  toolRoot?: string;
}): number {
  const refuse = (why: string) => {
    err(`risa pin: ${why}`);
    return 2;
  };
  const v = String(version ?? "")
    .trim()
    .replace(/^v/, "");
  if (!isVersion(v)) return refuse(`${version || "(none)"} isn't a version: risa pin <version>`);
  let configFile: string | null;
  try {
    configFile = configIn(cwd);
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  if (!configFile) return refuse(`${cwd} has no project config`);
  if (!origin) return refuse("this tool's folder has no origin to read the tag from");

  const configText = readFileSync(configFile, "utf8");
  let config: Record<string, any>;
  try {
    config = JSON.parse(configText);
  } catch (e) {
    return refuse(`${configFile}: not JSON (${e instanceof Error ? e.message : e})`);
  }
  if (typeof config.risaVersion !== "string") return refuse(`${configFile} has no risaVersion to move`);
  const newConfig = replaceValue(configText, "risaVersion", config.risaVersion, v);
  if (newConfig === null || JSON.parse(newConfig).risaVersion !== v)
    return refuse(`${configFile}: its risaVersion couldn't be rewritten in place`);

  const pkgName: unknown = config.pin?.package;
  const pkgFile = join(cwd, "package.json");
  const lockFile = join(cwd, "pnpm-lock.yaml");
  const pkgText = typeof pkgName === "string" ? readOrNull(pkgFile) : null;
  let spec: string | undefined;
  if (typeof pkgName === "string") {
    if (pkgText === null) return refuse(`pin.package names ${pkgName} but ${cwd} has no package.json`);
    const pkg = JSON.parse(pkgText);
    spec = pkg.dependencies?.[pkgName] ?? pkg.devDependencies?.[pkgName];
    if (typeof spec !== "string") return refuse(`package.json has no dependency ${pkgName} (pin.package)`);
    if (!githubRepo(spec))
      return refuse(`package.json's ${pkgName} is ${spec}, not github:<owner>/<repo>#<commit>`);
  }

  const sha = tagCommit(run, cwd, origin, v);
  if (sha && typeof sha === "object") return refuse(`can't read ${origin}'s tags: ${sha.error}`);
  if (!sha) return refuse(`no tag v${v} on ${origin}`);

  if (typeof pkgName !== "string" || pkgText === null || spec === undefined) {
    writeFileSync(configFile, newConfig);
    out(`pin=v${v} risaVersion`);
    relinkTypes(cwd, home, toolRoot, out);
    return 0;
  }

  const newSpec = `github:${githubRepo(spec)}#${sha}`;
  const newPkg = replaceValue(pkgText, pkgName, spec, newSpec);
  if (newPkg === null) return refuse(`package.json: ${pkgName}'s spec couldn't be rewritten in place`);
  const lockBefore = readOrNull(lockFile);
  const restore = () => {
    writeFileSync(configFile, configText);
    writeFileSync(pkgFile, pkgText);
    if (lockBefore === null) rmSync(lockFile, { force: true });
    else writeFileSync(lockFile, lockBefore);
  };
  writeFileSync(configFile, newConfig);
  writeFileSync(pkgFile, newPkg);
  const install = run("pnpm", ["install"], { cwd });
  if (install.status !== 0) {
    restore();
    const tail = `${install.stderr}${install.stdout}`.trim().split("\n").slice(-3).join("; ");
    return refuse(
      `pnpm install failed (exit ${install.status ?? "signal"}): ${tail}; the files are back as they were`,
    );
  }
  const beyond = lockfileBeyondRisa(lockBefore ?? "", readOrNull(lockFile) ?? "", pkgName);
  if (beyond.length) {
    restore();
    const more = beyond.length > NAMED ? ` (and ${beyond.length - NAMED} more)` : "";
    return refuse(
      `pnpm install changed pnpm-lock.yaml beyond ${pkgName}'s own entries: ${beyond.slice(0, NAMED).join("; ")}${more}; the files are back as they were`,
    );
  }
  out(`pin=v${v} risaVersion`);
  out(`pin=${pkgName} ${sha}`);
  relinkTypes(cwd, home, toolRoot, out);
  return 0;
}

/** A command through spawnSync (ENV when given, else this process's), its output kept. */
export const spawnRun = (
  cmd: string,
  args: string[],
  { cwd, env }: { cwd: string; env?: Record<string, string | undefined> },
): RunResult => {
  const r = spawnSync(cmd, args, { cwd, env: env as NodeJS.ProcessEnv | undefined, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? String(r.error ?? "") };
};

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0]?.startsWith("-")) {
    console.error("usage: risa pin <version>");
    process.exit(2);
  }
  const tool = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const origin = spawnRun("git", ["-C", tool, "remote", "get-url", "origin"], { cwd: tool });
  const cwd = checkoutRoot(process.cwd()) ?? process.cwd();
  process.exit(
    pinWrite({
      cwd,
      version: args[0] ?? "",
      origin: origin.status === 0 ? origin.stdout.trim() : null,
      run: spawnRun,
    }),
  );
}
