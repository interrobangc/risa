// The inbox file's parts (plans/inbox.md), split from the items' (items.ts): the heading types, the
// bullet parser, the inbox keys, the entry titles and removal, and the similar-items search.
import { createHash } from "node:crypto";
import type { Form } from "../form.ts";
import type { Item } from "../items.ts";

// ---- the inbox (plans/inbox.md): the user's plain list ----------------------
//
//   # Inbox
//   (instructions)
//   ## Bugs
//   - Login link can be clicked twice (B-1)      ← filed: tagged with its id
//   - The timeline jumps when I scroll           ← new: ingest files it
//     It happens on my phone.                    ← indented lines are details
//
// Ingest only ever appends " (B-<n>)" to a new bullet's first line, so the
// user's own wording and layout are never rewritten.

/** Heading words → item type. A heading that matches none files as "feature". */
const HEADING_TYPES: [RegExp, string][] = [
  [/bug/i, "bug"],
  [/question/i, "question"],
  [/plan|big/i, "plan"],
  [/chore|tooling|housekeeping/i, "chore"],
  [/change/i, "change"],
  [/feature|idea|request/i, "feature"],
];
const BULLET = /^[-*+] +(.*\S)\s*$/;
/** A line's tag: its id, a former one too (read as its own: normalize). */
const tagRe = ({ ids }: Form) => new RegExp(`\\s\\((${ids.lookupPattern})\\)\\s*$`);
const TITLE_MAX = 100;

export const typeForHeading = (heading: string) =>
  HEADING_TYPES.find(([re]) => re.test(heading))?.[1] ?? "feature";

export type InboxEntry = { line: number; type: string; text: string; details: string; id: string | null };

/** Every top-level bullet under a "##" heading. */
export function parseInbox(form: Form, text: string): InboxEntry[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const entries: InboxEntry[] = [];
  const tagAtEnd = tagRe(form);
  let type = null as string | null;
  let cur = null as InboxEntry | null;
  let fence = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return;
    if (/^## /.test(line)) {
      type = typeForHeading(line.slice(3));
      cur = null;
      return;
    }
    if (/^#/.test(line)) {
      type = null; // the title, or a deeper heading: not a list
      cur = null;
      return;
    }
    const b = type ? BULLET.exec(line) : null;
    if (b) {
      const tag = tagAtEnd.exec(b[1]);
      cur = {
        line: i,
        type: type as string,
        text: tag ? (b[1] as string).slice(0, tag.index).trim() : (b[1] as string),
        details: "",
        id: tag?.[1] ? form.ids.normalize(tag[1]) : null,
      };
      entries.push(cur);
      return;
    }
    if (cur && /^\s+\S/.test(line)) cur.details = [cur.details, line.trim()].filter(Boolean).join("\n");
    else if (line.trim() !== "") cur = null;
  });
  return entries;
}

/** The new (untagged, non-empty) bullets. */
export const newInboxEntries = (form: Form, text: string) =>
  parseInbox(form, text).filter((e) => !e.id && e.text.trim());

/**
 * An inbox store line's key: a short hash of its text and details (whitespace folded),
 * which ingest writes into the filed item's note (`keyNote`) in place of a tag, so a
 * line is filed once and is removed from the store once that note is on origin.
 */
export const lineKey = (entry: { text: string; details: string }) =>
  createHash("sha256")
    .update(`${entry.text.replace(/\s+/g, " ").trim()}\n${entry.details.replace(/\s+/g, " ").trim()}`)
    .digest("hex")
    .slice(0, 12);
/** The key as ingest writes it at the end of the item's inbox note. */
export const keyNote = (key: string) => `(inbox key ${key})`;
const KEY_NOTE = /\(inbox key ([0-9a-f]{12})\)/g;
/**
 * The store line keys items' notes hold, each with its item's id.
 * @returns key → id
 */
export function inboxKeys(items: { id: string; notes: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const it of items)
    for (const m of it.notes.matchAll(KEY_NOTE)) if (!out.has(m[1] as string)) out.set(m[1] as string, it.id);
  return out;
}

/** Append " (B-n)" to line `line`. */
export function tagInboxLine(text: string, line: number, id: string) {
  const lines = text.split("\n");
  lines[line] = `${(lines[line] as string).replace(/\s+$/, "")} (${id})`;
  return lines.join("\n");
}

/** A tracker title from a bullet: up to 100 characters, cut at a word. */
export function titleFromBullet(text: string) {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= TITLE_MAX) return t;
  const cut = t.slice(0, TITLE_MAX);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 60))}…`;
}

/**
 * Remove the bullets tagged with any of `ids`, with their indented detail lines.
 */
export function removeInboxEntries(form: Form, text: string, ids: string[]) {
  const want = new Set(ids);
  const lines = text.split("\n");
  const drop = new Set<number>();
  for (const e of parseInbox(form, text)) {
    if (!e.id || !want.has(e.id)) continue;
    drop.add(e.line);
    // Details: indented lines, and blank lines between them.
    let last = e.line;
    for (let i = e.line + 1; i < lines.length; i++) {
      if (/^\s+\S/.test(lines[i] as string)) last = i;
      else if ((lines[i] as string).trim() !== "") break;
    }
    for (let i = e.line + 1; i <= last; i++) drop.add(i);
  }
  // Collapse the blank lines a removal leaves behind (an emptied section's
  // two blanks become one, as Prettier would), so the inbox stays formatted.
  const kept = lines.filter((_, i) => !drop.has(i));
  const out = kept.filter(
    (l, i) => !(drop.size && l.trim() === "" && i > 0 && (kept[i - 1] as string).trim() === ""),
  );
  while (drop.size && out.length > 1 && out.at(-1) === "" && out.at(-2) === "") out.pop();
  return out.join("\n");
}

// ---- does an item's title come from its inbox bullet? -----------------------

const STOP_WORDS = new Set(
  "the and for with that this from into are was were but not you your our can should when then than have has its also all any".split(
    " ",
  ),
);
/** Content words, folded and lightly stemmed. */
const contentWords = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
      .map((w) => w.replace(/(ing|ed|es|s)$/, "")),
  );

/**
 * Whether item `it` could have been filed from bullet `e` (fuzzy: agents
 * retitle items). True when the title is the bullet's, when ingest's
 * "From the inbox" note quotes it, or when the title shares at least two
 * content words, or a quarter of them, with the bullet and its details.
 */
export function titleFromEntry(e: InboxEntry, it: Item) {
  const text = e.text.replace(/\s+/g, " ").trim();
  if (titleFromBullet(text) === it.title) return true;
  if (text && it.notes.replace(/\s+/g, " ").includes(`From the inbox: ${text}`)) return true;
  const title = contentWords(it.title);
  if (!title.size) return true;
  const source = contentWords(`${e.text} ${e.details}`);
  const shared = [...title].filter((w) => source.has(w)).length;
  return shared >= 2 || shared / title.size >= 0.25;
}

// ---- look-alikes ------------------------------------------------------------

/** How alike two texts must be (shared content words, 0 to 1) to count. */
export const SIMILAR_THRESHOLD = 0.6;
/** The most look-alikes shown for one text. */
export const SIMILAR_MAX = 5;

const foldedText = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Twice the shared content words over both sizes; under two shared words is no match. */
function likeness(a: Set<string>, b: Set<string>) {
  const shared = [...a].filter((w) => b.has(w)).length;
  return shared < 2 ? 0 : (2 * shared) / (a.size + b.size);
}

/**
 * A text's content words with each file path cut to its base name: the
 * folders and extensions most titles name (`loops/`, `.mjs`, `.json`) are
 * no sign two items are alike (RISA-1536). `loops/scheduling/rank-checks.ts` and
 * `.loops/.notices` give `rank-checks` and `notices`.
 */
const lookAlikeWords = (s: string) =>
  contentWords(
    s.replace(/[\w.-]*[/.][\w./-]*\w/g, (p) =>
      (p.split("/").pop() ?? "").replace(/^\.+/, "").replace(/\.[a-z0-9]+$/i, ""),
    ),
  );

/**
 * A signal's tag, `[signal <key>]`: the link from a machine signal's report to
 * its item (a local copy of the signal module's pattern).
 */
const SIGNAL_TAG = /\[signal ([^\]\s]+)\]/;

/**
 * The items most like `text`, best first: the same words, or at least two
 * shared content words making up SIMILAR_THRESHOLD of both, paths counted by
 * their base names. A long bullet is also compared by the title it would be
 * filed under. Text carrying a `[signal <key>]` tag matches an item whose
 * title or notes carry the same tag exactly (score 1). `exact` says which of the two sure
 * signs a match has, the same title or the same tag, or null: other words can score 1 too.
 * The sure matches come first, and none of them is ever cut.
 */
export function similarItems(
  { ids }: Form,
  text: string,
  items: (Pick<Item, "id" | "status" | "prd" | "title"> & { notes?: string; archived?: boolean })[],
): {
  id: string;
  status: string;
  topic: string;
  title: string;
  archived: boolean;
  score: number;
  exact: "title" | "signal" | null;
}[] {
  const folded = foldedText(text);
  if (!folded) return [];
  const words = lookAlikeWords(text);
  const titleWords = lookAlikeWords(titleFromBullet(text));
  const key = SIGNAL_TAG.exec(text)?.[1];
  const tag = key && `[signal ${key}]`;
  return items
    .map((it) => {
      const other = lookAlikeWords(it.title);
      const exact: "title" | "signal" | null =
        foldedText(it.title) === folded
          ? "title"
          : tag && (it.title.includes(tag) || (it.notes ?? "").includes(tag))
            ? "signal"
            : null;
      const score = exact ? 1 : Math.max(likeness(words, other), likeness(titleWords, other));
      return {
        id: it.id,
        status: it.status,
        topic: it.prd,
        title: it.title,
        archived: !!it.archived,
        score,
        exact,
      };
    })
    .filter((m) => m.score >= SIMILAR_THRESHOLD)
    .sort((a, b) => Number(!a.exact) - Number(!b.exact) || b.score - a.score || ids.num(a.id) - ids.num(b.id))
    .filter((m, i) => m.exact || i < SIMILAR_MAX);
}

/** One look-alike as a line. */
export const similarLine = (m: ReturnType<typeof similarItems>[number]) =>
  `${m.id}  ${m.status}${m.archived ? " (archived)" : ""}  ${m.topic || "no topic"}  ${m.title}`;
