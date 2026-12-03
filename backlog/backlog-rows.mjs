// The backlog as rows, and back (fleet-backlog): the two files' texts (the backlog and its
// archive) to items, topics and the two preambles around them, and the rows back to the
// same bytes through today's renderer (format.mjs) and registry (registry.mjs). Pure: no
// file system, no git, no hub. The hub's backlog home stores the rows; every reader keeps
// parsing the text rendered from them.
//
// An item row: ITEM_COLUMNS (an optional field unset is ""), with `n` (its id's number) and
// `archived`. A topic row: TOPIC_COLUMNS (`held` and `review` null when unset), with `pos`
// (its place in its table) and `archived` (in the archive's PRD table).
import * as fmt from "./format.mjs";
import * as reg from "./registry.mjs";

/** The item fields the rows carry, in a hub row's order; the test pins it to format.mjs's fields. */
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
/** The topic row keys the rows carry (registry.mjs's Row). */
export const TOPIC_COLUMNS = ["topic", "flags", "held", "after", "hot", "notes", "review"];

/** Columns written only when set: "" in a row, absent in an item. */
const OPTIONAL = ["waits", "notify"];

/**
 * @typedef {{ id: string, type: string, title: string, status: string, prd: string, owner: string, commit: string, waits: string, notify: string, notes: string, n: number, archived: boolean }} ItemRow
 * @typedef {{ topic: string, flags: string[], held: import("./registry.mjs").Held | null, after: string[], hot: string[], notes: string, review: import("./registry.mjs").Review | null, pos: number, archived: boolean }} TopicRow
 * @typedef {{ items: ItemRow[], topics: TopicRow[], preamble: string, archivePreamble: string | null }} Rows
 * @typedef {{ backlog: string, archive: string | null }} Texts
 */

/** @param {fmt.Item} it @param {boolean} archived @returns {ItemRow} */
const itemRow = (it, archived) => ({
  .../** @type {ItemRow} */ (Object.fromEntries(ITEM_COLUMNS.map((c) => [c, it[c] ?? ""]))),
  n: fmt.IDS.num(it.id),
  archived,
});

/** @param {import("./registry.mjs").Row} r @param {number} pos @param {boolean} archived @returns {TopicRow} */
const topicRow = (r, pos, archived) => ({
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

/** An item row back to format.mjs's item. @param {ItemRow} row @returns {fmt.Item} */
const toItem = (row) => {
  const it = /** @type {fmt.Item} */ (Object.fromEntries(ITEM_COLUMNS.map((c) => [c, row[c]])));
  for (const c of OPTIONAL) if (!it[c]) delete it[c];
  return it;
};

/** A topic row back to registry.mjs's row. @param {TopicRow} row @returns {import("./registry.mjs").Row} */
const toRow = (row) => ({
  topic: row.topic,
  flags: [...row.flags],
  ...(row.held ? { held: { ...row.held } } : {}),
  after: [...row.after],
  hot: [...row.hot],
  notes: row.notes,
  ...(row.review ? { review: { ...row.review } } : {}),
});

const byPos = (/** @type {TopicRow} */ a, /** @type {TopicRow} */ b) => a.pos - b.pos;

/**
 * The two texts as rows. Throws a BacklogError where today's parser or registry does (a
 * duplicate id, an old-form or missing PRD table).
 * @param {Texts} texts @returns {Rows}
 */
export function toRows({ backlog, archive }) {
  const b = fmt.parse(backlog);
  const a = archive == null ? null : fmt.parse(archive);
  const archivedTopics = a ? reg.archivedRowsOf(a.preamble) : [];
  return {
    items: [...b.items.map((it) => itemRow(it, false)), ...(a?.items ?? []).map((it) => itemRow(it, true))],
    topics: [
      ...reg.rowsOf(b.preamble).map((r, i) => topicRow(r, i, false)),
      ...archivedTopics.map((r, i) => topicRow(r, i, true)),
    ],
    preamble: reg.withRows(b.preamble, []),
    archivePreamble: !a
      ? null
      : reg.parseRegistry(a.preamble).format === "none"
        ? a.preamble
        : reg.withRows(a.preamble, []),
  };
}

/**
 * The rows as the two texts, as a write renders them; `archive` null when there was no
 * archive file and nothing is archived.
 * @param {Rows} rows @returns {Texts}
 */
export function toTexts(rows) {
  const items = (/** @type {boolean} */ archived) =>
    rows.items.filter((r) => r.archived === archived).map(toItem);
  const topics = (/** @type {boolean} */ archived) =>
    rows.topics
      .filter((r) => r.archived === archived)
      .sort(byPos)
      .map(toRow);
  const backlog = fmt.render({ preamble: reg.withRows(rows.preamble, topics(false)), items: items(false) });
  const archivedItems = items(true);
  const archivedTopics = topics(true);
  if (rows.archivePreamble == null && !archivedItems.length && !archivedTopics.length)
    return { backlog, archive: null };
  const base = rows.archivePreamble ?? fmt.ARCHIVE_PREAMBLE;
  const preamble =
    archivedTopics.length || reg.parseRegistry(base).format !== "none"
      ? reg.withArchivedRows(base, archivedTopics)
      : base;
  return { backlog, archive: fmt.render({ preamble, items: archivedItems }) };
}

const HEADING = new RegExp(`^### (${fmt.IDS.pattern}) · `);
const SUMMARY_ROW = new RegExp(`^\\| (${fmt.IDS.pattern}) \\|`);

/**
 * What the first differing line of `text` belongs to: the item whose block holds it, the
 * summary row's item, the PRD table row's topic, else the preamble.
 * @param {string} text @param {string} other the rendered text
 */
function firstDiff(text, other) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out = other.split("\n");
  let i = 0;
  while (i < lines.length && i < out.length && lines[i] === out[i]) i++;
  const itemsAt = lines.findIndex((l) => l.trim() === "## Items");
  if (itemsAt >= 0 && i > itemsAt) {
    for (let j = Math.min(i, lines.length - 1); j > itemsAt; j--) {
      const h = HEADING.exec(lines[j]);
      if (h) return h[1];
    }
    const h = HEADING.exec(out[i] ?? "");
    return h ? h[1] : "the preamble";
  }
  const line = lines[i] ?? out[i] ?? "";
  const row = SUMMARY_ROW.exec(line) ?? SUMMARY_ROW.exec(out[i] ?? "");
  if (row) return row[1];
  const sectionAt = lines.findIndex((l) => l.trim() === reg.SECTION);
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
 * @param {Texts} texts @returns {true | { first: string }}
 */
export function normal(texts) {
  /** @type {fmt.Item[]} */
  const all = [];
  for (const text of [texts.backlog, texts.archive]) {
    if (text == null) continue;
    try {
      const { items } = fmt.parse(text, { lenient: true });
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
  /** @type {Texts} */
  let out;
  try {
    out = toTexts(toRows(texts));
  } catch {
    return { first: "the preamble" };
  }
  if (out.backlog !== texts.backlog) return { first: firstDiff(texts.backlog, out.backlog) };
  if (out.archive !== texts.archive) {
    if (texts.archive == null || out.archive == null) return { first: "the preamble" };
    return { first: firstDiff(texts.archive, out.archive) };
  }
  return true;
}

/** @param {ItemRow} a @param {ItemRow} b */
const sameItem = (a, b) => a.archived === b.archived && ITEM_COLUMNS.every((c) => a[c] === b[c]);

/** @param {TopicRow} r */
const topicKey = (r) => JSON.stringify([r.archived, r.pos, ...TOPIC_COLUMNS.map((c) => r[c])]);
/** @param {TopicRow[]} topics */
const topicsKey = (topics) =>
  JSON.stringify(
    [...topics].sort((a, b) => Number(a.archived) - Number(b.archived) || a.pos - b.pos).map(topicKey),
  );

/**
 * The difference of two states (results of toRows), as the hub's write takes it: `put` the
 * item rows new or changed (moving between the backlog and the archive is one put), `drop`
 * the numbers (`n`) of the items gone from both texts, `topics` the whole list when any row, its order or its
 * archived mark changed, and either preamble when it changed.
 * @param {Rows} before @param {Rows} after
 * @returns {{ put: ItemRow[], drop: number[], topics?: TopicRow[], preamble?: string, archivePreamble?: string | null }}
 */
export function changes(before, after) {
  const was = new Map(before.items.map((r) => [r.id, r]));
  const now = new Set(after.items.map((r) => r.id));
  /** @type {ReturnType<typeof changes>} */
  const out = {
    put: after.items.filter((r) => !was.has(r.id) || !sameItem(/** @type {ItemRow} */ (was.get(r.id)), r)),
    drop: before.items.filter((r) => !now.has(r.id)).map((r) => r.n),
  };
  if (topicsKey(before.topics) !== topicsKey(after.topics)) out.topics = after.topics;
  if (before.preamble !== after.preamble) out.preamble = after.preamble;
  if (before.archivePreamble !== after.archivePreamble) out.archivePreamble = after.archivePreamble;
  return out;
}
