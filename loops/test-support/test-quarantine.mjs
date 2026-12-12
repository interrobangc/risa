// The core's quarantine setup, named in every core Vitest project after test-setup.mjs:
// a test Risa's own list (risa.json's paths.quarantine) names, by its file relative to
// the repo root and its full name (the JSON report's: its suites' names and its own,
// space-joined), is skipped, so a known flake buys no rerun (RISA-1119). The list is
// read once, at load, from this checkout's risa.json by its path, never through
// RISA_CONFIG: the hermetic environment points that at the fixture project. A missing
// key or file skips nothing. A file RISA_QUARANTINE_RUN names (space-separated, relative
// to the repo root) has none of its tests skipped: a slice check sets it to the quarantined
// files its slice's Check field names that the slice fixes (check-hook.sh, RISA-1409, RISA-3054).
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach } from "vitest";

import { parseQuarantine } from "../../ci/ci-lists.mjs";
import { backlogIds, loadConfig } from "../config/config.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** A listed test's key: its file and full name, tab-separated (neither holds a tab). */
const key = (/** @type {string} */ file, /** @type {string} */ name) => `${file}\t${name}`;

/**
 * The listed tests as keys (`file\tname`).
 * @param {string | null | undefined} text the list; null or undefined when there is no file
 * @param {Parameters<typeof parseQuarantine>[1]} [ids] the project's backlog ids
 * @returns {Set<string>}
 */
export function listedTests(text, ids) {
  if (text == null) return new Set();
  return new Set(parseQuarantine(text, ids).map((e) => key(e.file, e.name)));
}

/**
 * The files whose quarantined tests run (RISA_QUARANTINE_RUN's), relative to the root.
 * @param {string | undefined} value the variable's value
 * @returns {Set<string>}
 */
export const runFiles = (value) => new Set((value ?? "").split(/\s+/).filter(Boolean));

/**
 * Whether the test is skipped: listed, and its file not one whose quarantined tests run.
 * @param {Set<string>} listed listedTests' keys
 * @param {string} root the repo's root
 * @param {string} file the test file, absolute or relative to the root
 * @param {string} fullName the test's full name
 * @param {Set<string>} [run] runFiles' files
 */
export function skipsTest(listed, root, file, fullName, run = new Set()) {
  const rel = (isAbsolute(file) ? relative(root, file) : file).split(sep).join("/");
  return listed.has(key(rel, fullName)) && !run.has(rel);
}

/** This checkout's list, or none. */
function checkoutList() {
  const { root, config } = loadConfig({ path: join(ROOT, "risa.json") });
  const path = config.paths?.quarantine;
  if (!path) return new Set();
  let text = null;
  try {
    text = readFileSync(join(root, path), "utf8");
  } catch {
    // no file: nothing listed
  }
  return listedTests(text, backlogIds(config));
}

/** A test's full name as the JSON report gives it: its suites' names, then its own. */
function fullName(/** @type {{ name: string, suite?: { name: string, suite?: any } }} */ task) {
  const names = [task.name];
  for (let s = task.suite; s; s = s.suite) names.unshift(s.name);
  return names.join(" ");
}

const LISTED = checkoutList();
const RUN = runFiles(process.env.RISA_QUARANTINE_RUN);

if (LISTED.size)
  beforeEach((ctx) => {
    if (skipsTest(LISTED, ROOT, ctx.task.file.filepath, fullName(ctx.task), RUN)) ctx.skip();
  });
