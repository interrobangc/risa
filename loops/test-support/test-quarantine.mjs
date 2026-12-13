// The core's quarantine setup, named in every core Vitest project after test-setup.mjs:
// a test Risa's own list (risa.json's paths.quarantine) names, by its file relative to
// the repo root and its full name (the JSON report's: its suites' names and its own,
// space-joined), is skipped, so a known flake buys no rerun (RISA-1119). The list is
// read once, at load, from this checkout's risa.json by its path, never through
// RISA_CONFIG: the hermetic environment points that at the fixture project. A missing
// key or file skips nothing. A file RISA_QUARANTINE_RUN names (space-separated, relative
// to the repo root) has none of its tests skipped: a slice check sets it to the quarantined
// files its slice's Check field names that the slice fixes (check-hook.sh, RISA-1409, RISA-3054),
// and a local run that names files sets it to the quarantined ones it names (vitest.config.mjs,
// quarantine-run.ts, RISA-3609). A skipped test's later neighbours in its describe skip too (RISA-2549).
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach } from "vitest";

import { parseQuarantine } from "../../ci/ci-lists.mjs";
import { checkoutEntries } from "./quarantine-run.ts";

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
const checkoutList = () => new Set(checkoutEntries(ROOT).map((e) => key(e.file, e.name)));

/**
 * A test's full name as the JSON report gives it: its suites' names, then its own.
 * @param {{ name: string, suite?: { name: string, suite?: any } }} task
 */
export function fullName(task) {
  const names = [task.name];
  for (let s = task.suite; s; s = s.suite) names.unshift(s.name);
  return names.join(" ");
}

/**
 * The quarantine's beforeEach: it skips a listed test, and then every later test of that
 * test's describe (and of the describes inside it), unless the listed test is concurrent
 * (RISA-2549). A later case may lean on a skipped case's side effects, so the quarantine
 * never runs it without them: a flake's skip turned a later case red on main (recover-down,
 * CI run 47837778148). A test-level quarantine of a file with no describe skips the rest of it.
 * @param {Set<string>} listed listedTests' keys
 * @param {string} root the repo's root
 * @param {Set<string>} [run] runFiles' files
 * @returns {(ctx: { task: any, skip: (note?: string) => void }) => void}
 */
export function quarantineHook(listed, root, run = new Set()) {
  /** @type {Map<string, string>} a skipped listed test's suite id, to its full name */
  const held = new Map();
  return (ctx) => {
    const { task } = ctx;
    for (let s = task.suite; s; s = s.suite) {
      const by = held.get(s.id);
      if (by) return ctx.skip(`quarantine: follows the quarantined "${by}" in its describe (RISA-2549)`);
    }
    const name = fullName(task);
    if (!skipsTest(listed, root, task.file.filepath, name, run)) return;
    if (!task.concurrent && task.suite) held.set(task.suite.id, name);
    ctx.skip();
  };
}

const LISTED = checkoutList();
const RUN = runFiles(process.env.RISA_QUARANTINE_RUN);

if (LISTED.size) beforeEach(quarantineHook(LISTED, ROOT, RUN));
