// The pin bump (chore-automation, US 4, RISA-1500): a project that pins `risaVersion` has
// its dispatcher open a backlog session to move the pin when a newer safe Risa release is out
// (risa-upgrade, RISA-1671: R's backlog marks a release safe, loops/releases.mjs).
// Each tick (loops/dispatch.mjs) first copies this machine's refused requests onto their hub
// marks as `refusedAt` (refusalsToRecord), whatever the work switch and home gate say; then,
// past the home gate, it reads the pin, the newest safe `risa` release and the marks; when
// pinBumpDue names a version it files a `backlog pin-v<major>-<minor>-<patch>` session request
// with pinBumpBrief as its brief, and only once that is filed writes the mark (overwriting an
// older one for the same version), so a request not filed is tried again the next tick.
//
//   pinBumpDue({ project, pin, newest, marks, self, now })   the version to bump to, or null:
//         null for Risa's own repo (SELF), no PIN, no NEWEST, a pin at or above it, or a
//         blocking mark for <project>@<newest> among MARKS (mark records). A mark stops
//         blocking once its `refusedAt` is over RETRY_MS before NOW (RISA-1607), or, with no
//         `refusedAt`, once its `at` is over STALE_MS before NOW
//   refusalsToRecord(marks, requests, machine, project)   PROJECT's marks from MACHINE with no `refusedAt` whose
//         request settled `refused`, each with `refusedAt` set (the request's doneAt)
//   newestSafe(project, releases)   PROJECT's newest release with a safe mark, or null
//   pinBumpBrief(newest, pin)   the requested session's brief; its golden step runs the new
//         release's `project-check.mjs --pin-golden` (RISA-2566): no command writes the pin
//   pinRequestName(version)     `pin-v0-2-0`: the request's name (dashes only)
//   pinMarkKey(project, version)   the mark's hub key, <project>@<version>
//
// All pure; the marks are hub records of kind PIN_BUMP_KIND (loops/store/hub-kinds.ts), kept:
// session requests are deleted a day after they settle, so the retry reads only the mark.
//
//   mark: { project, version, from, machine, request, at, refusedAt? }
import { compareVersions } from "../link-check.mjs";
import { newestRelease, safeReleases } from "../releases.mjs";
import type { Release } from "../releases.mjs";

export type PinMark = {
  project?: string;
  version: string;
  from?: string;
  machine?: string;
  request?: string;
  at?: string;
  refusedAt?: string;
};

/** A refused request's version is filed again after this long. */
export const RETRY_MS = 3600_000;
/** A mark with no refusal is filed again after this long (its request lost or pruned). */
export const STALE_MS = 7 * 24 * 3600_000;

/** The hub record kind of the marks. */
export const PIN_BUMP_KIND = "pin-bump";

/** A version without its leading `v`. */
const bare = (v: string) => String(v).trim().replace(/^v/, "");

/** The mark's hub key. */
export const pinMarkKey = (project: string, version: string) => `${project}@${bare(version)}`;

/** The session request's name: `pin-v0-2-0` (request names are lowercase words and dashes). */
export const pinRequestName = (version: string) =>
  `pin-v${bare(version)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")}`;

/** Whether MARK still holds its version back at NOW. */
const blocking = (mark: PinMark, now: number) => {
  const since = (t: string | undefined) => now - Date.parse(t ?? "");
  return mark.refusedAt ? !(since(mark.refusedAt) > RETRY_MS) : !(since(mark.at) > STALE_MS);
};

/**
 * The version PROJECT's pin should move to, or null.
 */
export function pinBumpDue({
  project,
  pin,
  newest,
  marks,
  self = false,
  now = Date.now(),
}: {
  project: string | null | undefined;
  pin: string | null | undefined;
  newest: string | null | undefined;
  marks: PinMark[];
  self?: boolean;
  now?: number;
}): string | null {
  if (self || !project || !pin || !newest) return null;
  const to = bare(newest);
  try {
    if (compareVersions(bare(pin), to) >= 0) return null;
  } catch {
    return null;
  }
  const held = marks.some((m) => m?.project === project && bare(m.version) === to && blocking(m, now));
  return held ? null : to;
}

/**
 * PROJECT's marks from MACHINE with no `refusedAt` whose request (among REQUESTS, this
 * checkout's) settled `refused`, each returned with `refusedAt` set: request ids are per
 * checkout, so another machine's or another project's mark is never matched, and a pruned
 * request records nothing.
 */
export function refusalsToRecord(
  marks: PinMark[],
  requests: { id: string; state: string; doneAt?: string; requestedAt?: string }[],
  machine: string,
  project: string,
): PinMark[] {
  const out: PinMark[] = [];
  for (const m of marks) {
    if (!m || m.machine !== machine || m.project !== project || m.refusedAt || !m.request) continue;
    const r = requests.find((q) => q.id === m.request && q.state === "refused");
    if (r) out.push({ ...m, refusedAt: r.doneAt ?? r.requestedAt ?? m.at });
  }
  return out;
}

/**
 * PROJECT's newest release with a safe mark, or null: a newer unmarked one is skipped.
 */
export const newestSafe = (project: string, releases: Release[]) =>
  newestRelease(project, safeReleases(project, releases));

/**
 * The brief of the session that moves the pin from PIN to NEWEST.
 */
export function pinBumpBrief(newest: string, pin: string) {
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
    `4. \`node ~/.risa/releases/v${to}/loops/project-check.mjs --pin-golden\`: a project whose`,
    "   config names a prompt golden has it rewritten from the new release's prompts (the line",
    "   says so); review its diff and commit it with the pin. No golden: it does nothing.",
    "5. Run the project's checks.",
    "6. Commit and land as the project's rules say.",
    `7. Report what you did (\`risa report\`), or what stopped you; then end.`,
    "",
  ].join("\n");
}
