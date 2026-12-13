// The pin bump (chore-automation, US 4, RISA-1500): a project that pins `risaVersion` has
// its dispatcher open a hotfix to move the pin when a newer safe Risa release is out
// (risa-upgrade, RISA-1671: R's backlog marks a release safe, loops/landing/releases.ts).
// Each tick (dispatch/resume.ts pinStep), past the home gate, reads the pin, the newest safe
// `risa` release and the marks; when pinBumpDue names a version and no gate or other pin bump
// holds it, it opens `hotfix pin-v<major>-<minor>-<patch> --by coordinator --open` with
// pinBumpBrief as its brief (RISA-3587), and only once that opened writes the mark (overwriting
// an older one for the same version), so a failed opening is tried again the next tick.
//
//   pinBumpDue({ project, pin, newest, marks, self, now })   the version to bump to, or null:
//         null for Risa's own repo (SELF), no PIN, no NEWEST, a pin at or above it, or a
//         blocking mark for <project>@<newest> among MARKS (mark records). A mark stops
//         blocking once its `at` is over STALE_MS before NOW, or, with a `refusedAt`, once
//         that is over RETRY_MS before NOW (RISA-1607)
//   newestSafe(project, releases)   PROJECT's newest release with a safe mark, or null
//   pinBumpBrief(newest, pin)   the hotfix's brief: read the changelog, then `risa upgrade`
//   pinName(version)            `pin-v0-2-0`: the hotfix's name (dashes only)
//   pinMarkKey(project, version)   the mark's hub key, <project>@<version>
//
// All pure; the marks are hub records of kind PIN_BUMP_KIND (loops/store/hub-kinds.ts), kept.
//
//   mark: { project, version, from, machine, at }, and `refusedAt` on one a release before
//   RISA-3587 wrote for a refused session request (none is written now)
import { codeRead, fragmentText } from "../prompts/prompt-text.ts";
import { compareVersions } from "./link-check.mjs";
import { newestRelease, safeReleases } from "./releases.ts";
import type { Release } from "./releases.ts";

export type PinMark = {
  project?: string;
  version: string;
  from?: string;
  machine?: string;
  at?: string;
  /** Read, never written: a refused session request, from before RISA-3587. */
  refusedAt?: string;
};

/** A version whose mark has a `refusedAt` is due again after this long. */
export const RETRY_MS = 3600_000;
/** A mark with no refusal stops holding its version after this long (its hotfix lost). */
export const STALE_MS = 7 * 24 * 3600_000;

/** The hub record kind of the marks. */
export const PIN_BUMP_KIND = "pin-bump";

/** A version without its leading `v`. */
const bare = (v: string) => String(v).trim().replace(/^v/, "");

/** The mark's hub key. */
export const pinMarkKey = (project: string, version: string) => `${project}@${bare(version)}`;

/** The hotfix's name: `pin-v0-2-0` (hotfix and request names are lowercase words and dashes). */
export const pinName = (version: string) =>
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
  } catch (e) {
    console.error(`pin-bump: couldn't compare the pin with the newest release: ${(e as Error).message}`);
    return null;
  }
  const held = marks.some((m) => m?.project === project && bare(m.version) === to && blocking(m, now));
  return held ? null : to;
}

/**
 * PROJECT's newest release with a safe mark, or null: a newer unmarked one is skipped.
 */
export const newestSafe = (project: string, releases: Release[]) =>
  newestRelease(project, safeReleases(project, releases));

/**
 * The brief of the hotfix that moves the pin from PIN to NEWEST.
 */
export function pinBumpBrief(newest: string, pin: string) {
  const values = new Map(Object.entries({ to: bare(newest), from: bare(pin) }));
  return fragmentText("pin-bump", codeRead("landing"), { values, on: new Set() });
}
