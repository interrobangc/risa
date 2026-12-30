// The rules of the tag proposal (tag-step.ts): the next version, whether it is due, and its words. Pure.
//
//   nextVersion(lastTag, breaking, closed)   the next patch of LASTTAG; a topic closed since: the
//                         next minor; breaking: the next minor below 1.0, the next major from 1.0
//   breakingSince(messages)   whether a commit message is breaking: a `<type>(<scope>)!:`
//                         subject or a `BREAKING CHANGE:` line in its body
//   proposalDue({ fixes, lastTag, breaking, open, notYet, now })   pure: `{ version, ids,
//                         breaking }` once there are fixes (`{ id, title, at }`, `at` the
//                         landing time in ms), some not in NOTYET (the ids a "Not yet" saw),
//                         the newest landed at least an hour ago and no proposal is OPEN;
//                         else null (no tag yet: null)
import { versionParts } from "../shared/versions.ts";
import { isLanded } from "./ship-starter.ts";

/** The proposal's asks topic. */
export const TAG_TOPIC = "risa-tag";
/** The answer that waits for further fixes. */
export const NOT_YET = "Not yet";

/** The proposal's options for VERSION: the yes, then NOT_YET. */
export const tagOptions = (version: string): string[] => [`Tag v${version}`, NOT_YET];

/** The version a yes to a proposal names; null: TEXT is none. */
export const tagVersion = (text: unknown): string | null =>
  /^Tag v(\d+\.\d+\.\d+)$/.exec(String(text ?? "").trim())?.[1] ?? null;
/** How long the newest fix settles on `main` before the proposal. */
export const SETTLE_MS = 3_600_000;

/**
 * The version after LASTTAG: its next patch, or, when BREAKING, its next minor below 1.0 and
 * its next major from 1.0; its next minor too when a whole topic CLOSED since (RISA-5423). Throws on a tag that isn't a version.
 */
export function nextVersion(lastTag: string, breaking: boolean, closed = false): string {
  const parts = versionParts(lastTag);
  if (!parts) throw new Error(`not a version: ${lastTag}`);
  const [major, minor, patch] = parts.slice(0, 3) as number[];
  if (!breaking) return closed ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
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

/** The fewest characters git shortens a commit's id to. */
export const SHORTEST = 4;

/** The commits ITEM names in the backlog: it may name several, each maybe short. */
export const commitsOf = (item: { commit?: string }): string[] =>
  (item.commit ?? "").split(/[\s,]+/).filter((id) => /^[0-9a-f]+$/i.test(id) && id.length >= SHORTEST);

/** Whether ITEM landed as one of COMMITS (full ids). */
export const landedAs = (item: { commit?: string }, commits: string[]): boolean =>
  commitsOf(item).some((id) => commits.some((c) => c.startsWith(id.toLowerCase())));

/**
 * Whether ITEM, which a commit after the tag names, is one the work since carries: it has landed, or is ready with its
 * own commit among COMMITS (else it is still to land), or a LANDING names it. Pure.
 */
export const carriedItem = (
  item: { status?: string; commit?: string; archived?: boolean },
  { commits, landing = false }: { commits: string[]; landing?: boolean },
): boolean => landing || isLanded(item) || (item.status === "ready" && landedAs(item, commits));

/**
 * The topics of DONE finished since the tag: an item of theirs landed as one of COMMITS, since a landing's
 * subject may name a module, not the topic. Pure.
 */
export const closedSince = (
  done: string[],
  items: { prd?: string; commit?: string }[],
  commits: string[],
): string[] => {
  const landed = new Set(items.filter((i) => landedAs(i, commits)).map((i) => i.prd));
  return done.filter((t) => landed.has(t));
};

/** Whether the proposal is due, and what it proposes. Pure. */
export function proposalDue({
  fixes,
  lastTag,
  breaking,
  closed = [],
  open,
  notYet,
  now,
}: {
  fixes: { id: string; title?: string; at: number }[];
  lastTag: string | null;
  breaking: boolean;
  closed?: string[];
  open: boolean;
  notYet?: string[] | null;
  now: number;
}): { version: string; ids: string[]; breaking: boolean } | null {
  if (open || !lastTag || !fixes.length) return null;
  const seen = new Set(notYet ?? []);
  if (fixes.every((f) => seen.has(f.id))) return null;
  const newest = Math.max(...fixes.map((f) => f.at));
  if (!(now - newest >= SETTLE_MS)) return null;
  return {
    version: nextVersion(lastTag, breaking, closed.length > 0),
    ids: fixes.map((f) => f.id),
    breaking,
  };
}

/** The question's text; FEATURES: those landed since that are no fix, named by title (RISA-5673). */
export function proposalText({
  version,
  lastTag,
  breaking,
  closed = [],
  fixes,
  features = [],
}: {
  version: string;
  lastTag: string;
  breaking: boolean;
  closed?: string[];
  fixes: { id: string; title?: string }[];
  features?: { id: string; title?: string }[];
}) {
  const list = (of: { id: string; title?: string }[]) =>
    of.map((f) => (f.title ? `${f.id} (${f.title})` : f.id)).join(", ");
  const also = features.length ? ` The features: ${list(features)}.` : "";
  const major = ((versionParts(lastTag)?.[0] as number | undefined) ?? 0) >= 1;
  const why = !breaking
    ? closed.length
      ? `a minor: ${closed.join(", ")} closed since ${lastTag}`
      : `a patch: nothing since ${lastTag} is breaking, and no topic closed`
    : `a ${major ? "major" : "minor"}: a commit since ${lastTag} is breaking`;
  return `Tag Risa v${version}? The fixes landed since ${lastTag}: ${list(fixes)}.${also} It is ${why}.`;
}
