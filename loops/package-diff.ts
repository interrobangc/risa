// Whether a changed package.json changed only its `scripts` or its `description` (B-572, RISA-3974). Such
// a change asks for neither a CI tier (check-plan.mjs) nor the browser lean set
// (check-areas.mjs). Anything this can't prove is scripts-only still forces them.
// A Risa pin bump is tooling too (RISA-1914): a package.json whose only other change
// is the `risa` dependency's version, and a pnpm-lock.yaml changing only risa's entries.
// A pin move is narrower (pinMoveFiles, RISA-2889): the risa dependency's version, risa's
// lock entries or a project config's risaVersion actually moving; the tier data's pinTier
// says what it asks for.
// Also which changed Markdown is code (isPromptText, isMarkdownDoc): one rule for the check
// plan, the tooling tests and the landing. This module imports none of Risa's, so a copy
// without ci/ loads it.
//
//   node package-diff.ts pins <base> [<head>]   of the files on stdin, one a line, those that move
//     the Risa pin and change nothing else, against the working tree without <head> (browser.sh)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR, CONFIG_FILE, CONFIG_NAME } from "./config/config.ts";
import { gitMissingPath, isMain } from "./shared/is-main.mjs";

/** Where a project's config may be, from the repo's root. */
export const PROJECT_CONFIGS = [CONFIG_NAME, `${CONFIG_DIR}/${CONFIG_FILE}`];

/** A package file's text at the base and the head (null: absent or unreadable). */
type Versions = { base: string | null; head: string | null };

/** A prompt's words, by path: a RegExp source (isPromptText). */
export const PROMPT_TEXT =
  "(?:loops/roles/words/[^/]+|loops/[^/]+/words|loops/roles/persona|release/words)\\.md";
/**
 * Whether a changed file is a prompt's words (RISA-2659): Markdown that sessions start
 * from and tests read, where a mistyped mark stops every session of its kind from opening.
 */
export const isPromptText = (file: string) => new RegExp(`^${PROMPT_TEXT}$`).test(file);
/**
 * Whether a changed file is Markdown that is no code: any but a prompt's words.
 */
export const isMarkdownDoc = (file: string) => file.endsWith(".md") && !isPromptText(file);

/**
 * Risa's context map (context-map.ts's MAP_PATH): documentation to the test gates
 * (RISA-2444). A merge resolving a conflict in it asks no tier and pulls in no tests;
 * the context check (`pnpm contexts`, in the static step and the land gate) still reads it.
 */
export const CONTEXT_MAP = "docs/context-map.json";
/**
 * Whether a changed file is documentation to the test gates: Markdown but a prompt's
 * words, or the context map.
 */
export const isDocsFile = (file: string) => isMarkdownDoc(file) || file === CONTEXT_MAP;

export const PACKAGE_JSON = /(^|\/)package\.json$/;
export const PNPM_LOCK = /(^|\/)pnpm-lock\.yaml$/;

/** The package a pin bump may move. */
const RISA = "risa";
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

/**
 * The manifest without `scripts` and `description`, which no build or test reads, as text, or null when it isn't a JSON object.
 * @param risaVersion blank the `risa` dependency's version too
 */
function withoutScripts(text: unknown, risaVersion = false) {
  const parsed = objectOf(text);
  if (parsed === null) return null;
  delete parsed.scripts;
  delete parsed.description;
  if (risaVersion)
    for (const field of DEPENDENCY_FIELDS) {
      const deps = parsed[field] as Record<string, unknown> | undefined;
      if (deps && typeof deps === "object" && typeof deps[RISA] === "string") deps[RISA] = "";
    }
  // Text, not a deep compare: key order is meaningful (`exports` conditions).
  return JSON.stringify(parsed);
}

/**
 * Whether two versions of a package.json differ in `scripts` and `description` alone. Pure.
 * @param base the text at the base (null: added)
 * @param head the text at the head (null: deleted)
 * @returns false for an added, deleted or unparseable file
 */
export function scriptsOnlyChange(base: string | null | undefined, head: string | null | undefined): boolean {
  const before = withoutScripts(base);
  return before !== null && before === withoutScripts(head);
}

/**
 * Whether two versions of a package.json differ only in `scripts` and the `risa`
 * dependency's version (present in both, in the same field). Pure.
 */
export function risaPinChange(base: string | null | undefined, head: string | null | undefined) {
  const before = withoutScripts(base, true);
  return before !== null && before === withoutScripts(head, true);
}

/** A lockfile key line naming risa: `risa:` (an importer's entry) or `risa@…:` (a package or snapshot). */
const RISA_KEY = /^(\s*)(['"]?)risa(@[^'"]*)?\2:(\s|$)/;

/**
 * The lockfile's text without risa's entries: each `risa` / `risa@…` key and the lines
 * nested under it, wherever it sits.
 */
function lockWithoutRisa(text: string) {
  const out: string[] = [];
  let skipping = -1;
  for (const line of text.split("\n")) {
    const indent = line.length - line.trimStart().length;
    if (skipping >= 0 && line.trim() && indent > skipping) continue;
    skipping = -1;
    const key = RISA_KEY.exec(line);
    if (key) {
      skipping = (key[1] as string).length;
      continue;
    }
    out.push(line);
  }
  // A dropped package or snapshot leaves its blank separator behind.
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Whether two versions of a pnpm-lock.yaml differ only in risa's entries (its importer
 * specifier and version, its package and snapshot keys). Pure.
 * @returns false for an added, deleted or unchanged file
 */
export function risaLockChange(base: string | null | undefined, head: string | null | undefined): boolean {
  if (typeof base !== "string" || typeof head !== "string" || base === head) return false;
  return lockWithoutRisa(base) === lockWithoutRisa(head);
}

/** A JSON object's text parsed, else null. */
function objectOf(text: unknown): Record<string, unknown> | null {
  if (typeof text !== "string") return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    // fallback: text that isn't JSON is no object: the diff counts as a real change
    return null;
  }
}

/**
 * Whether two versions of a project config both parse and name different `risaVersion`s. Pure.
 */
export function risaVersionChange(base: string | null | undefined, head: string | null | undefined) {
  const a = objectOf(base);
  const b = objectOf(head);
  return a !== null && b !== null && a.risaVersion !== b.risaVersion;
}

/** The `risa` dependency's version in a package.json's text, else undefined. */
function risaDep(text: unknown) {
  const parsed = objectOf(text);
  for (const field of DEPENDENCY_FIELDS) {
    const v = (parsed?.[field] as Record<string, unknown> | undefined)?.[RISA];
    if (typeof v === "string") return v;
  }
  return undefined;
}

/** git ARGS in REPO, its errors in git's own words, never translated: gitMissingPath reads them. */
const git = (repo: string, args: string[]) =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    stdio: ["ignore", "pipe", "pipe"],
  });

/** What a version that can't be read is told to; a throw of its own ends the read. */
type Unread = (why: string) => void;

const atRef = (repo: string, ref: string, file: string, unread: Unread) => {
  try {
    return git(repo, ["show", `${ref}:${file}`]);
  } catch (e) {
    let why = String((e as { stderr?: unknown }).stderr ?? "").trim() || (e as Error).message;
    // Git calls a file of a full but unknown commit id a missing path too.
    try {
      if (gitMissingPath(why)) git(repo, ["cat-file", "-e", `${ref}^{commit}`]);
    } catch {
      // fallback: said below
      why = `no commit ${ref}`;
    }
    if (!gitMissingPath(why))
      unread(`package-diff: reading ${file} at ${ref} failed: ${why.split("\n").at(-1)}`);
    return null;
  }
};

const onDisk = (repo: string, file: string, unread: Unread) => {
  try {
    return readFileSync(join(repo, file), "utf8");
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR") unread(`package-diff: reading ${file} failed: ${message}`);
    return null;
  }
};

/**
 * Both versions of each changed package.json and pnpm-lock.yaml, and of each changed
 * file CONFIGS names (the project config's paths, for pinMoveFiles).
 * @param changed files changed against the base
 * @param from no base reads
 *   nothing (so every package.json still forces); no head reads the working tree;
 *   STRICT: a version that can't be read throws, else it is said and reads as none
 */
export function readPackages(
  changed: string[],
  {
    repo,
    base,
    head,
    configs = [],
    strict = false,
  }: { repo: string; base?: string; head?: string; configs?: string[]; strict?: boolean },
): Map<string, Versions> {
  const packages = new Map<string, Versions>();
  if (!base) return packages;
  const unread: Unread = (why) => {
    if (strict) throw new Error(why);
    console.error(why);
  };
  for (const file of changed)
    if (PACKAGE_JSON.test(file) || PNPM_LOCK.test(file) || configs.includes(file))
      packages.set(file, {
        base: atRef(repo, base, file, unread),
        head: head ? atRef(repo, head, file, unread) : onDisk(repo, file, unread),
      });
  return packages;
}

/**
 * One package file asks for no tier: a package.json that changed only its scripts
 * and the risa pin, a pnpm-lock.yaml that changed only risa's entries.
 */
const toolingOnly = (file: string, { base, head }: Versions) =>
  PNPM_LOCK.test(file) ? risaLockChange(base, head) : PACKAGE_JSON.test(file) && risaPinChange(base, head);

/**
 * The package files among `packages` that ask for no tier: package.json files that
 * changed only their scripts (and the risa pin), lockfiles that moved only risa.
 */
export const scriptsOnlyFiles = (packages: Map<string, Versions>) =>
  new Set([...packages].filter(([file, v]) => toolingOnly(file, v)).map(([file]) => file));

/**
 * The files among `packages` that move the Risa pin (RISA-2889): a package.json whose
 * risa dependency's version moved and nothing else but its scripts, a lockfile that moved
 * only risa's entries, and any other file (a project config readPackages read) whose
 * risaVersion moved.
 */
export const pinMoveFiles = (packages: Map<string, Versions>) =>
  new Set(
    [...packages]
      .filter(([file, { base, head }]) =>
        PNPM_LOCK.test(file)
          ? risaLockChange(base, head)
          : PACKAGE_JSON.test(file)
            ? risaPinChange(base, head) && risaDep(base) !== risaDep(head)
            : risaVersionChange(base, head),
      )
      .map(([file]) => file),
  );

/** FILE's TEXT with what pins Risa there blanked, its `scripts` and all else kept; null for no JSON object. */
function withoutPin(file: string, text: string | null): string | null {
  const parsed = objectOf(text);
  if (parsed === null) return null;
  if (!PACKAGE_JSON.test(file)) return JSON.stringify({ ...parsed, risaVersion: "" });
  for (const field of DEPENDENCY_FIELDS) {
    const deps = parsed[field] as Record<string, unknown> | undefined;
    if (typeof deps?.[RISA] === "string") deps[RISA] = "";
  }
  return JSON.stringify(parsed);
}

/**
 * The files among `packages` that move the Risa pin and change nothing else (RISA-5872): pinMoveFiles, less a
 * package.json whose scripts, or a config whose other keys, change beside it.
 */
export function pinOnlyFiles(packages: Map<string, Versions>): Set<string> {
  const moves = pinMoveFiles(packages);
  return new Set(
    [...moves].filter((file) => {
      const { base, head } = packages.get(file)!;
      return PNPM_LOCK.test(file) || withoutPin(file, base) === withoutPin(file, head);
    }),
  );
}

if (isMain(import.meta.url)) {
  const [verb, base, head] = process.argv.slice(2);
  if (verb !== "pins" || !base) {
    console.error("usage: package-diff.ts pins <base> [<head>], the changed files on stdin");
    process.exit(2);
  }
  const files = readFileSync(0, "utf8").split("\n").filter(Boolean);
  // The manifests and lockfiles alone: a project's config beside them is its own rules' to answer for.
  try {
    const packages = readPackages(files, { repo: process.cwd(), base, head, strict: true });
    for (const file of pinOnlyFiles(packages)) console.log(file);
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  }
}
