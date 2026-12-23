// The backlog as rows, and back (fleet-backlog): the two files' texts (the backlog and its
// archive) to items, topics and the two preambles around them, and the rows back to the
// same bytes through the items' and topics' own renderers (items.ts, topics.ts). Pure: no
// file system, no git, no hub. The hub's backlog home stores the rows; every reader keeps
// parsing the text rendered from them.
//
// An item row: ITEM_COLUMNS (an optional field unset is ""), with `n` (its id's number) and
// `archived`. A topic row: TOPIC_COLUMNS (`held` and `review` null when unset), with `pos`
// (its place in its table) and `archived` (in the archive's PRD table).
import type { Form } from "../form.ts";
import * as fmt from "../items.ts";
import * as reg from "../topics.ts";
import * as checks from "../topic-checks.ts";

/** The item fields the rows carry, in a hub row's order; the test pins it to items.ts's fields. */
export const ITEM_COLUMNS = [
  "id",
  "type",
  "title",
  "status",
  "prd",
  "owner",
  "commit",
  "waits",
  "notify",
  "notes",
];
/** The topic row keys the rows carry (topics.ts's Row). */
export const TOPIC_COLUMNS = ["topic", "flags", "held", "after", "hot", "notes", "review"];

/** Columns written only when set: "" in a row, absent in an item. */
const OPTIONAL = ["waits", "notify"];

export interface ItemRow {
  id: string;
  type: string;
  title: string;
  status: string;
  prd: string;
  owner: string;
  commit: string;
  waits: string;
  notify: string;
  notes: string;
  n: number;
  archived: boolean;
}
export interface TopicRow {
  topic: string;
  flags: string[];
  held: reg.Held | null;
  after: string[];
  hot: string[];
  notes: string;
  review: reg.Review | null;
  pos: number;
  archived: boolean;
}
export interface Rows {
  items: ItemRow[];
  topics: TopicRow[];
  preamble: string;
  archivePreamble: string | null;
}
export interface Texts {
  backlog: string;
  archive: string | null;
}

const itemRow = (form: Form, it: fmt.Item, archived: boolean): ItemRow => ({
  ...(Object.fromEntries(
    ITEM_COLUMNS.map((c) => [c, (it as Record<string, any>)[c] ?? ""]),
  ) as unknown as ItemRow),
  n: form.ids.num(it.id),
  archived,
});

const topicRow = (r: reg.Row, pos: number, archived: boolean): TopicRow => ({
  topic: r.topic,
  flags: [...r.flags],
  held: r.held ? { ...r.held } : null,
  after: [...r.after],
  hot: [...r.hot],
  notes: r.notes,
  review: r.review ? { ...r.review } : null,
  pos,
  archived,
});

/** An item row back to items.ts's item. */
const toItem = (row: ItemRow): fmt.Item => {
  const it: Record<string, any> = Object.fromEntries(
    ITEM_COLUMNS.map((c) => [c, (row as unknown as Record<string, any>)[c]]),
  );
  for (const c of OPTIONAL) if (!it[c]) delete it[c];
  return it as fmt.Item;
};

/** A topic row back to topics.ts's row. */
const toRow = (row: TopicRow): reg.Row => ({
  topic: row.topic,
  flags: [...row.flags],
  ...(row.held ? { held: { ...row.held } } : {}),
  after: [...row.after],
  hot: [...row.hot],
  notes: row.notes,
  ...(row.review ? { review: { ...row.review } } : {}),
});

const byPos = (a: TopicRow, b: TopicRow) => a.pos - b.pos;

/**
 * The two texts as rows. Throws a BacklogError where today's parser or registry does (a
 * duplicate id, an old-form or missing PRD table).
 */
export function toRows(form: Form, { backlog, archive }: Texts): Rows {
  const b = fmt.parse(form, backlog);
  const a = archive == null ? null : fmt.parse(form, archive);
  const archivedTopics = a ? checks.archivedRowsOf(form, a.preamble) : [];
  return {
    items: [
      ...b.items.map((it) => itemRow(form, it, false)),
      ...(a?.items ?? []).map((it) => itemRow(form, it, true)),
    ],
    topics: [
      ...reg.rowsOf(form, b.preamble).map((r, i) => topicRow(r, i, false)),
      ...archivedTopics.map((r, i) => topicRow(r, i, true)),
    ],
    preamble: reg.withRows(form, b.preamble, []),
    archivePreamble: !a
      ? null
      : reg.parseRegistry(form, a.preamble).format === "none"
        ? a.preamble
        : reg.withRows(form, a.preamble, []),
  };
}

/**
 * The rows as the two texts, as a write renders them; `archive` null when there was no
 * archive file and nothing is archived.
 */
export function toTexts(form: Form, rows: Rows): Texts {
  const items = (archived: boolean) => rows.items.filter((r) => r.archived === archived).map(toItem);
  const topics = (archived: boolean) =>
    rows.topics
      .filter((r) => r.archived === archived)
      .sort(byPos)
      .map(toRow);
  const backlog = fmt.render(form, {
    preamble: reg.withRows(form, rows.preamble, topics(false)),
    items: items(false),
  });
  const archivedItems = items(true);
  const archivedTopics = topics(true);
  if (rows.archivePreamble == null && !archivedItems.length && !archivedTopics.length)
    return { backlog, archive: null };
  const base = rows.archivePreamble ?? fmt.archivePreamble(form);
  const preamble =
    archivedTopics.length || reg.parseRegistry(form, base).format !== "none"
      ? checks.withArchivedRows(form, base, archivedTopics)
      : base;
  return { backlog, archive: fmt.render(form, { preamble, items: archivedItems }) };
}

const headingRe = (form: Form) => new RegExp(`^### (${form.ids.pattern}) · `);
const summaryRowRe = (form: Form) => new RegExp(`^\\| (${form.ids.pattern}) \\|`);

/**
 * What the first differing line of `text` belongs to: the item whose block holds it, the
 * summary row's item, the PRD table row's topic, else the preamble. OTHER is the rendered text.
 */
function firstDiff(form: Form, text: string, other: string) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out = other.split("\n");
  const heading = headingRe(form);
  const summaryRow = summaryRowRe(form);
  let i = 0;
  while (i < lines.length && i < out.length && lines[i] === out[i]) i++;
  const itemsAt = lines.findIndex((l) => l.trim() === "## Items");
  if (itemsAt >= 0 && i > itemsAt) {
    for (let j = Math.min(i, lines.length - 1); j > itemsAt; j--) {
      const h = heading.exec(lines[j]);
      if (h) return h[1];
    }
    const h = heading.exec(out[i] ?? "");
    return h ? h[1] : "the preamble";
  }
  const line = lines[i] ?? out[i] ?? "";
  const row = summaryRow.exec(line) ?? summaryRow.exec(out[i] ?? "");
  if (row) return row[1];
  const sectionAt = lines.findIndex((l) => l.trim() === form.heading);
  if (sectionAt >= 0 && i > sectionAt && line.trim().startsWith("|")) {
    const topic = reg.cells(line)[0]?.replace(/^`+|`+$/g, "");
    if (topic && topic !== "PRD" && !/^-+$/.test(topic)) return topic;
  }
  return "the preamble";
}

/**
 * Whether the texts are in the tool's normal form: rows and back give the same bytes.
 * Else what differs first: an item's id, a topic, or "the preamble". Duplicate ids (one
 * text's, or an id in both) and an old-form or missing PRD table are not normal.
 */
export function normal(form: Form, texts: Texts): true | { first: string } {
  const all: fmt.Item[] = [];
  for (const text of [texts.backlog, texts.archive]) {
    if (text == null) continue;
    try {
      const { items } = fmt.parse(form, text, { lenient: true });
      const [dup] = fmt.duplicateIds(items);
      if (dup) return { first: dup };
      all.push(...items);
    } catch {
      return { first: "the preamble" };
    }
  }
  // An id in both the backlog and the archive is one row: a duplicate too.
  const [both] = fmt.duplicateIds(all);
  if (both) return { first: both };
  let out: Texts;
  try {
    out = toTexts(form, toRows(form, texts));
  } catch {
    return { first: "the preamble" };
  }
  if (out.backlog !== texts.backlog) return { first: firstDiff(form, texts.backlog, out.backlog) };
  if (out.archive !== texts.archive) {
    if (texts.archive == null || out.archive == null) return { first: "the preamble" };
    return { first: firstDiff(form, texts.archive, out.archive) };
  }
  return true;
}

/**
 * AFTER's rows, for an edit of the texts toTexts(BEFORE) gave, or what normal() names when
 * AFTER isn't in normal form. KEPT says the edit left the archive's text as it was given:
 * then only the backlog is checked and parsed, the archived rows BEFORE's own; the archive
 * is most of a project's bytes and a second of every write (RISA-4332).
 */
export function editedRows(form: Form, before: Rows, after: Texts, kept: boolean): Rows | { first: string } {
  if (!kept) {
    const ok = normal(form, after);
    return ok === true ? toRows(form, after) : ok;
  }
  const ok = normal(form, { backlog: after.backlog, archive: null });
  if (ok !== true) return ok;
  const rows = toRows(form, { backlog: after.backlog, archive: null });
  const archived = before.items.filter((r) => r.archived);
  const ids = new Set(archived.map((r) => r.id));
  // An id in both the backlog and the archive is one row: a duplicate, as normal() says.
  const both = rows.items.find((r) => ids.has(r.id));
  if (both) return { first: both.id };
  return {
    items: [...rows.items, ...archived],
    topics: [...rows.topics, ...before.topics.filter((t) => t.archived)],
    preamble: rows.preamble,
    archivePreamble: before.archivePreamble,
  };
}

const sameItem = (a: ItemRow, b: ItemRow) =>
  a.archived === b.archived &&
  ITEM_COLUMNS.every(
    (c) => (a as unknown as Record<string, any>)[c] === (b as unknown as Record<string, any>)[c],
  );

// Key-sorted JSON: the hub returns jsonb columns with their keys reordered.
const sortedJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  );
const topicKey = (r: TopicRow) =>
  sortedJson([r.archived, r.pos, ...TOPIC_COLUMNS.map((c) => (r as unknown as Record<string, any>)[c])]);
const topicsKey = (topics: TopicRow[]) =>
  JSON.stringify(
    [...topics].sort((a, b) => Number(a.archived) - Number(b.archived) || a.pos - b.pos).map(topicKey),
  );

/**
 * The difference of two states (results of toRows), as the hub's write takes it: `put` the
 * item rows new or changed (moving between the backlog and the archive is one put), `drop`
 * the numbers (`n`) of the items gone from both texts, `topics` the whole list when any row, its order or its
 * archived mark changed, and either preamble when it changed.
 */
export function changes(
  before: Rows,
  after: Rows,
): {
  put: ItemRow[];
  drop: number[];
  topics?: TopicRow[];
  preamble?: string;
  archivePreamble?: string | null;
} {
  const was = new Map(before.items.map((r) => [r.id, r]));
  const now = new Set(after.items.map((r) => r.id));
  const out: ReturnType<typeof changes> = {
    put: after.items.filter((r) => !was.has(r.id) || !sameItem(was.get(r.id) as ItemRow, r)),
    drop: before.items.filter((r) => !now.has(r.id)).map((r) => r.n),
  };
  if (topicsKey(before.topics) !== topicsKey(after.topics)) out.topics = after.topics;
  if (before.preamble !== after.preamble) out.preamble = after.preamble;
  if (before.archivePreamble !== after.archivePreamble) out.archivePreamble = after.archivePreamble;
  return out;
}
