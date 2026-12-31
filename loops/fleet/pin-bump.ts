// The word of a new Risa release (RISA-5650): a project that pins `risaVersion` below the newest `risa` release
// has it told to its coordinator, which decides whether and when to upgrade (the user, p646). No hotfix opens
// by itself, and no release is marked safe. The dispatcher's step (dispatch/step-pin.ts) tells each release
// once, by a mark on the hub (kind `pin-bump`, loops/store/hub-kinds.ts).
//
//   releaseDue({ project, pin, newest, marks, self })   the version to tell of, or null: null for Risa's own
//         repo (SELF), no PIN, no NEWEST, a pin at or above it, or a mark for <project>@<newest>. A mark with a
//         `refusedAt` (from before RISA-3587) is of a request that came to nothing: it holds nothing back
//   releaseWord(newest, pin, notices)   the message, with what the ship's NOTICES say it carries
//   pinMarkKey(project, version)   the mark's hub key, <project>@<version>
//   noticeOf(message)   the Risa release MESSAGE tells of, and whose word it is: the ship's notice (its
//         noticeText, sent by session `ship`) or this one; null for any other message
//   sortNotices({ messages, pin, newest })   those with nothing left to answer, each with why (`past`: at or
//         below the pin, or older than NEWEST), and the ship's of NEWEST itself (`carried`)
//
// All pure.
//
//   mark: { project, version, from, machine, at }
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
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

/** A version without its leading `v`. */
const bare = (v: string) => String(v).trim().replace(/^v/, "");

/** The mark's hub key. */
export const pinMarkKey = (project: string, version: string) => `${project}@${bare(version)}`;

/** The version PROJECT's coordinator is to be told of, or null. */
export function releaseDue({
  project,
  pin,
  newest,
  marks,
  self = false,
}: {
  project: string | null | undefined;
  pin: string | null | undefined;
  newest: string | null | undefined;
  marks: PinMark[];
  self?: boolean;
}): string | null {
  if (self || !project || !pin || !newest) return null;
  const to = bare(newest);
  try {
    if (compareVersions(bare(pin), to) >= 0) return null;
  } catch (e) {
    console.error(`new release: couldn't compare the pin with it: ${(e as Error).message}`);
    return null;
  }
  const told = marks.some((m) => m?.project === project && bare(m.version) === to && !m.refusedAt);
  return told ? null : to;
}

/** A mailbox message, as far as the notice's reading needs it. */
export type NoticeMessage = { id: string; text?: unknown; from?: { session?: string } | null };

/** What the ship's notice says a release carries (landing/ship-report.ts noticeText). */
const SHIP_NOTICE = /^risa v(\S+) carries ([\s\S]+?)(?:, which you wait on or reported)?$/;
/** The opening of this word (words.md, `new-release`). */
const OWN_WORD = /^Risa v(\S+) is out: /;
/** The most of the notices' words the message takes: the whole stays well inside a message's limit. */
const CARRIED_MAX = 1000;

/** The Risa release MESSAGE tells of (no leading `v`) and what it says that carries, or null. */
export function noticeOf(message: NoticeMessage): { version: string; carries: string | null } | null {
  const { text } = message;
  if (typeof text !== "string") return null;
  const session = message.from?.session;
  const ship = session === "ship" ? SHIP_NOTICE.exec(text) : null;
  if (ship) return { version: bare(ship[1]), carries: ship[2] };
  const own = session === DISPATCH_SESSION ? OWN_WORD.exec(text) : null;
  return own ? { version: bare(own[1]), carries: null } : null;
}

/** The message that NEWEST is out, to a project pinned at PIN; NOTICES: the ship's of that release. */
export function releaseWord(newest: string, pin: string, notices: NoticeMessage[] = []) {
  const all = notices
    .map((m) => noticeOf(m)?.carries)
    .filter(Boolean)
    .join(", ");
  const carries = all.length > CARRIED_MAX ? `${all.slice(0, CARRIED_MAX - 1)}…` : all;
  return fragmentText("new-release", wordsAt(new URL("./words.md", import.meta.url)), {
    values: new Map(Object.entries({ to: bare(newest), from: bare(pin), carries })),
    on: new Set(carries ? ["carries"] : []),
  });
}

/**
 * The release messages among MESSAGES: those nobody need answer any more, each with why, and the ship's of
 * NEWEST. One newer than NEWEST, or whose version can't be compared, is in neither: whoever reads the mailbox
 * has it.
 */
export function sortNotices<M extends NoticeMessage>({
  messages,
  pin,
  newest,
}: {
  messages: M[];
  pin: string;
  newest: string | null | undefined;
}): { past: { id: string; version: string; why: string }[]; carried: M[] } {
  const to = newest ? bare(newest) : null;
  const past: { id: string; version: string; why: string }[] = [];
  const carried: M[] = [];
  for (const m of messages) {
    const notice = noticeOf(m);
    if (!notice) continue;
    const { version, carries } = notice;
    try {
      if (compareVersions(version, bare(pin)) <= 0)
        past.push({ id: m.id, version, why: `it is at or below the pin v${bare(pin)}` });
      else if (to && compareVersions(version, to) < 0)
        past.push({ id: m.id, version, why: `v${to} is out since` });
      else if (version === to && carries) carried.push(m);
    } catch (e) {
      console.error(`new release: couldn't compare notice ${m.id}'s v${version}: ${(e as Error).message}`);
    }
  }
  return { past, carried };
}
