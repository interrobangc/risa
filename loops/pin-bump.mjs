// The pin bump (chore-automation, US 4, RISA-1500): a project that pins `risaVersion` has
// its dispatcher open a backlog session to move the pin when a newer Risa release is out.
// Each tick (loops/dispatch.mjs, after the hold step) reads the pin, the newest `risa`
// release on the hub (loops/releases.mjs) and the hub's `pin-bump` marks; when pinBumpDue
// names a version it files a `backlog pin-v<major>-<minor>-<patch>` session request with
// pinBumpBrief as its brief, and only once that is filed writes the mark, so a refused
// request is tried again the next tick and a filed one never twice.
//
//   pinBumpDue({ project, pin, newest, marks, self })   the version to bump to, or null:
//         null for Risa's own repo (SELF), no PIN, no NEWEST, a pin at or above it, or a
//         mark <project>@<newest> among MARKS (hub keys)
//   pinBumpBrief(newest, pin)   the requested session's brief
//   pinRequestName(version)     `pin-v0-2-0`: the request's name (dashes only)
//   pinMarkKey(project, version)   the mark's hub key, <project>@<version>
//
// All pure; the marks are hub records of kind PIN_BUMP_KIND (loops/hub-kinds.mjs), kept:
// session requests are deleted a day after they settle.
import { compareVersions } from "./link-check.mjs";

/** The hub record kind of the marks. */
export const PIN_BUMP_KIND = "pin-bump";

/** A version without its leading `v`. @param {string} v */
const bare = (v) => String(v).trim().replace(/^v/, "");

/** The mark's hub key. @param {string} project @param {string} version */
export const pinMarkKey = (project, version) => `${project}@${bare(version)}`;

/** The session request's name: `pin-v0-2-0` (request names are lowercase words and dashes). */
export const pinRequestName = (/** @type {string} */ version) =>
  `pin-v${bare(version)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")}`;

/**
 * The version PROJECT's pin should move to, or null.
 * @param {{ project: string | null | undefined, pin: string | null | undefined,
 *   newest: string | null | undefined, marks: string[], self?: boolean }} facts
 * @returns {string | null}
 */
export function pinBumpDue({ project, pin, newest, marks, self = false }) {
  if (self || !project || !pin || !newest) return null;
  const to = bare(newest);
  try {
    if (compareVersions(bare(pin), to) >= 0) return null;
  } catch {
    return null;
  }
  return marks.includes(pinMarkKey(project, to)) ? null : to;
}

/**
 * The brief of the session that moves the pin from PIN to NEWEST.
 * @param {string} newest @param {string} pin
 */
export function pinBumpBrief(newest, pin) {
  const [to, from] = [bare(newest), bare(pin)];
  return [
    `# Move the Risa pin to ${to}`,
    "",
    `Risa v${to} is out, and this project pins \`risaVersion\` ${from}. Your dispatcher filed`,
    "this session to move the pin:",
    "",
    `1. \`risa install ${to}\`.`,
    `2. Read the v${to} section (and those between v${from} and it) of the install's`,
    `   changelog, \`~/.risa/releases/v${to}/CHANGELOG.md\`: a breaking change (\`!\`,`,
    "   `BREAKING CHANGE:`) names what this project must change with it.",
    `3. Set \`risaVersion\` to \`${to}\` in the project config, with any change step 2 named.`,
    "4. Run the project's checks.",
    "5. Commit and land as the project's rules say.",
    `6. Report what you did (\`risa report\`), or what stopped you; then end.`,
    "",
  ].join("\n");
}
