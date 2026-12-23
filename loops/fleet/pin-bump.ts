// The pin bump (chore-automation, US 4, RISA-1500): a project that pins `risaVersion` has
// its dispatcher open a hotfix to move the pin when a newer safe Risa release is out
// (risa-upgrade, RISA-1671: R's backlog marks a release safe).
// Each tick (the dispatcher's pinStep), past the home gate, reads the pin, the newest safe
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
//   newestSafe(project, releases, isSafe)   PROJECT's newest release that is safe, or null
//   pinBumpBrief(newest, pin)   the hotfix's brief: read the changelog, then `risa upgrade`
//   pinName(version)            `pin-v0-2-0`: the hotfix's name (dashes only)
//   pinMarkKey(project, version)   the mark's hub key, <project>@<version>
//   releaseNoticeVersion(message)   the Risa release a ship's notice message names
//         (the ship's noticeText, sent by session `ship`), or null for any other message
//   noticesAside({ messages, pin, newest })   each release notice set aside, with its line: the
//         pin bump alone answers them, one hotfix to the newest safe release, so no session
//         takes a notice and none is acted on one by one in order (RISA-3910, RISA-3912)
//
// All pure; the marks are hub records of kind `pin-bump` (loops/store/hub-kinds.ts), read and kept by the caller.
//
//   mark: { project, version, from, machine, at }, and `refusedAt` on one a release before
//   RISA-3587 wrote for a refused session request (none is written now)
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";
import { compareVersions } from "../shared/versions.ts";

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
 * PROJECT's newest among RELEASES that ISSAFE passes, or null: a newer unsafe one is skipped.
 */
export function newestSafe<R extends { project: string; version: string }>(
  project: string,
  releases: R[],
  isSafe: (release: R) => boolean,
): R | null {
  let found: R | null = null;
  for (const r of releases)
    if (r.project === project && isSafe(r) && (!found || compareVersions(found.version, r.version) < 0))
      found = r;
  return found;
}

/**
 * The brief of the hotfix that moves the pin from PIN to NEWEST.
 */
export function pinBumpBrief(newest: string, pin: string) {
  const values = new Map(Object.entries({ to: bare(newest), from: bare(pin) }));
  return fragmentText("pin-bump", wordsAt(new URL("./words.md", import.meta.url)), {
    values,
    on: new Set(),
  });
}

/** A mailbox message, as far as the notice's reading needs it. */
export type NoticeMessage = { id: string; text?: unknown; from?: { session?: string } | null };

/** A Risa release notice's opening: `risa v<version> carries ` (ship.ts noticeText). */
const RELEASE_NOTICE = /^risa v(\S+) carries /;

/**
 * The Risa release MESSAGE tells of (no leading `v`), or null: not from the ship, or other words.
 */
export function releaseNoticeVersion(message: NoticeMessage): string | null {
  if (message?.from?.session !== "ship" || typeof message.text !== "string") return null;
  const hit = RELEASE_NOTICE.exec(message.text);
  return hit ? bare(hit[1]) : null;
}

/**
 * The release notices among MESSAGES, each with why it is set aside: one at or below PIN has
 * nothing to do; one at or below NEWEST (the newest safe release) is the pin bump's to NEWEST;
 * a newer one isn't marked safe yet, and the pin bump moves to it once it is. A version that
 * can't be compared is left to whoever reads the mailbox.
 */
export function noticesAside({
  messages,
  pin,
  newest,
}: {
  messages: NoticeMessage[];
  pin: string;
  newest: string | null | undefined;
}): { id: string; version: string; why: string }[] {
  const to = newest ? bare(newest) : null;
  const out: { id: string; version: string; why: string }[] = [];
  for (const m of messages) {
    const version = releaseNoticeVersion(m);
    if (!version) continue;
    let why;
    try {
      if (compareVersions(version, bare(pin)) <= 0) why = `v${version} is at or below the pin v${bare(pin)}`;
      else if (to && version === to) why = `the pin bump to v${to} takes it`;
      else if (to && compareVersions(version, to) < 0) why = `v${to}'s pin bump covers it`;
      else why = `v${version} isn't marked safe yet; the pin bump moves to it once it is`;
    } catch (e) {
      console.error(`pin-bump: couldn't compare notice ${m.id}'s v${version}: ${(e as Error).message}`);
      continue;
    }
    out.push({ id: m.id, version, why });
  }
  return out;
}
