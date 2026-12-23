// The rules of the tag proposal (tag-step.ts): the next version, whether it is due, and its words. Pure.
//
//   nextVersion(lastTag, breaking)   the next patch of LASTTAG; breaking: the next minor below
//                         1.0, the next major from 1.0
//   breakingSince(messages)   whether a commit message is breaking: a `<type>(<scope>)!:`
//                         subject or a `BREAKING CHANGE:` line in its body
//   proposalDue({ fixes, lastTag, breaking, open, notYet, now })   pure: `{ version, ids,
//                         breaking }` once there are fixes (`{ id, title, at }`, `at` the
//                         landing time in ms), some not in NOTYET (the ids a "Not yet" saw),
//                         the newest landed at least an hour ago and no proposal is OPEN;
//                         else null (no tag yet: null)
import { versionParts } from "../shared/versions.ts";

/** The proposal's asks topic. */
export const TAG_TOPIC = "risa-tag";
/** The answer that waits for further fixes. */
export const NOT_YET = "Not yet";
/** How long the newest fix settles on `main` before the proposal. */
export const SETTLE_MS = 3_600_000;

/**
 * The version after LASTTAG: its next patch, or, when BREAKING, its next minor below 1.0 and
 * its next major from 1.0. Throws on a tag that isn't a version.
 */
export function nextVersion(lastTag: string, breaking: boolean): string {
  const parts = versionParts(lastTag);
  if (!parts) throw new Error(`not a version: ${lastTag}`);
  const [major, minor, patch] = parts.slice(0, 3) as number[];
  if (!breaking) return `${major}.${minor}.${patch + 1}`;
  return major >= 1 ? `${major + 1}.0.0` : `${major}.${minor + 1}.0`;
}

/**
 * Whether any of MESSAGES (whole commit messages, subject first) is breaking: a
 * `<type>(<scope>)!:` subject, or a `BREAKING CHANGE:` line in its body.
 */
export const breakingSince = (messages: string[]) =>
  messages.some((m) => {
    const [subject = "", ...body] = m.split("\n");
    return (
      /^\w+(\([^)]*\))?!:/.test(subject.trim()) || body.some((l) => /^BREAKING[ -]CHANGE:/.test(l.trim()))
    );
  });

/** Whether the proposal is due, and what it proposes. Pure. */
export function proposalDue({
  fixes,
  lastTag,
  breaking,
  open,
  notYet,
  now,
}: {
  fixes: { id: string; title?: string; at: number }[];
  lastTag: string | null;
  breaking: boolean;
  open: boolean;
  notYet?: string[] | null;
  now: number;
}): { version: string; ids: string[]; breaking: boolean } | null {
  if (open || !lastTag || !fixes.length) return null;
  const seen = new Set(notYet ?? []);
  if (fixes.every((f) => seen.has(f.id))) return null;
  const newest = Math.max(...fixes.map((f) => f.at));
  if (!(now - newest >= SETTLE_MS)) return null;
  return { version: nextVersion(lastTag, breaking), ids: fixes.map((f) => f.id), breaking };
}

/** The question's text. */
export function proposalText({
  version,
  lastTag,
  breaking,
  fixes,
}: {
  version: string;
  lastTag: string;
  breaking: boolean;
  fixes: { id: string; title?: string }[];
}) {
  const list = fixes.map((f) => (f.title ? `${f.id} (${f.title})` : f.id)).join(", ");
  const major = ((versionParts(lastTag)?.[0] as number | undefined) ?? 0) >= 1;
  const why = !breaking
    ? `a patch: nothing since ${lastTag} is breaking`
    : `a ${major ? "major" : "minor"}: a commit since ${lastTag} is breaking`;
  return `Tag Risa v${version}? The fixes landed since ${lastTag}: ${list}. It is ${why}.`;
}
