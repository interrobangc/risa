// Whether a changed package.json changed only its `scripts` field (B-572). Such
// a change asks for neither a CI tier (check-plan.mjs) nor the browser lean set
// (check-areas.mjs). Anything this can't prove is scripts-only still forces them.
// A Risa pin bump is tooling too (RISA-1914): a package.json whose only other change
// is the `risa` dependency's version, and a pnpm-lock.yaml changing only risa's entries.
// Also which changed Markdown is code (isPromptText, isMarkdownDoc): one rule for the check
// plan, the tooling tests and the landing. This module imports none of Risa's and is plain
// JavaScript, so a copy without ci/ loads it, and so does Node under node_modules.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Whether a changed file is a prompt's words (RISA-2659): Markdown that sessions start
 * from and tests read, where a mistyped mark stops every session of its kind from opening.
 * @param {string} file
 */
export const isPromptText = (file) => /^loops\/prompts\/[^/]+\.md$/.test(file);
/**
 * Whether a changed file is Markdown that is no code: any but a prompt's words.
 * @param {string} file
 */
export const isMarkdownDoc = (file) => file.endsWith(".md") && !isPromptText(file);

export const PACKAGE_JSON = /(^|\/)package\.json$/;
export const PNPM_LOCK = /(^|\/)pnpm-lock\.yaml$/;

/** The package a pin bump may move. */
const RISA = "risa";
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

/**
 * The manifest without `scripts`, as text, or null when it isn't a JSON object.
 * @param {unknown} text
 * @param {boolean} [risaVersion] blank the `risa` dependency's version too
 */
function withoutScripts(text, risaVersion = false) {
  if (typeof text !== "string") return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  delete parsed.scripts;
  if (risaVersion)
    for (const field of DEPENDENCY_FIELDS) {
      const deps = parsed[field];
      if (deps && typeof deps === "object" && typeof deps[RISA] === "string") deps[RISA] = "";
    }
  // Text, not a deep compare: key order is meaningful (`exports` conditions).
  return JSON.stringify(parsed);
}

/**
 * Whether two versions of a package.json differ in `scripts` alone. Pure.
 * @param {string | null | undefined} base the text at the base (null: added)
 * @param {string | null | undefined} head the text at the head (null: deleted)
 * @returns {boolean} false for an added, deleted or unparseable file
 */
export function scriptsOnlyChange(base, head) {
  const before = withoutScripts(base);
  return before !== null && before === withoutScripts(head);
}

/**
 * Whether two versions of a package.json differ only in `scripts` and the `risa`
 * dependency's version (present in both, in the same field). Pure.
 * @param {string | null | undefined} base
 * @param {string | null | undefined} head
 */
export function risaPinChange(base, head) {
  const before = withoutScripts(base, true);
  return before !== null && before === withoutScripts(head, true);
}

/** A lockfile key line naming risa: `risa:` (an importer's entry) or `risa@…:` (a package or snapshot). */
const RISA_KEY = /^(\s*)(['"]?)risa(@[^'"]*)?\2:(\s|$)/;

/**
 * The lockfile's text without risa's entries: each `risa` / `risa@…` key and the lines
 * nested under it, wherever it sits.
 * @param {string} text
 */
function lockWithoutRisa(text) {
  const out = [];
  let skipping = -1;
  for (const line of text.split("\n")) {
    const indent = line.length - line.trimStart().length;
    if (skipping >= 0 && line.trim() && indent > skipping) continue;
    skipping = -1;
    const key = RISA_KEY.exec(line);
    if (key) {
      skipping = key[1].length;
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
 * @param {string | null | undefined} base
 * @param {string | null | undefined} head
 * @returns {boolean} false for an added, deleted or unchanged file
 */
export function risaLockChange(base, head) {
  if (typeof base !== "string" || typeof head !== "string" || base === head) return false;
  return lockWithoutRisa(base) === lockWithoutRisa(head);
}

const atRef = (repo, ref, file) => {
  try {
    return execFileSync("git", ["-C", repo, "show", `${ref}:${file}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
};

const onDisk = (repo, file) => {
  try {
    return readFileSync(join(repo, file), "utf8");
  } catch {
    return null;
  }
};

/**
 * Both versions of each changed package.json and pnpm-lock.yaml.
 * @param {string[]} changed files changed against the base
 * @param {{ repo: string, base?: string, head?: string }} from no base reads
 *   nothing (so every package.json still forces); no head reads the working tree
 * @returns {Map<string, { base: string | null, head: string | null }>}
 */
export function readPackages(changed, { repo, base, head }) {
  const packages = new Map();
  if (!base) return packages;
  for (const file of changed)
    if (PACKAGE_JSON.test(file) || PNPM_LOCK.test(file))
      packages.set(file, {
        base: atRef(repo, base, file),
        head: head ? atRef(repo, head, file) : onDisk(repo, file),
      });
  return packages;
}

/**
 * One package file asks for no tier: a package.json that changed only its scripts
 * and the risa pin, a pnpm-lock.yaml that changed only risa's entries.
 * @param {string} file
 * @param {{ base: string | null, head: string | null }} v
 */
const toolingOnly = (file, { base, head }) =>
  PNPM_LOCK.test(file) ? risaLockChange(base, head) : risaPinChange(base, head);

/**
 * The package files among `packages` that ask for no tier: package.json files that
 * changed only their scripts (and the risa pin), lockfiles that moved only risa.
 * @param {Map<string, { base: string | null, head: string | null }>} packages
 * @returns {Set<string>}
 */
export const scriptsOnlyFiles = (packages) =>
  new Set([...packages].filter(([file, v]) => toolingOnly(file, v)).map(([file]) => file));
