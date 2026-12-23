// New lines against what is already filed: the pool of items a line is compared with, the items that
// look like it, and the inbox's lines filed as items. Each is given the copy it reads.
import * as fmt from "../items.ts";
import * as inboxFmt from "./inbox-format.ts";
import { containment } from "../statuses.ts";
import type { BacklogRun } from "../run.ts";
import type { Copy } from "../storage/homes.ts";

type Item = import("../items.ts").Item;
type Backlog = import("../items.ts").Backlog;

/** An item in the look-alike pool, with its status from git. */
type Pooled = Item & { archived?: boolean };

/** ITEMS and COPY's archived ones to compare a new line with, each with its status from git. */
export function similarPool(run: BacklogRun, items: Item[], copy: Copy): Pooled[] {
  const archived = copy.archived()?.items ?? [];
  const status = containment(run, false);
  status.prime([...items, ...archived]);
  return [
    ...items.map((i) => ({ ...i, status: status(i) })),
    ...archived.map((i) => ({ ...i, status: status(i), archived: true })),
  ];
}

/** COPY's items that look like TEXT, archived ones too, each with its commit and `exact` (inbox-format.ts similarItems). */
export function lookAlikes(run: BacklogRun, copy: Copy, text: string) {
  const pool = similarPool(run, copy.backlog({ lenient: true }).items, copy);
  const commits = new Map(pool.map((i) => [i.id, i.commit]));
  return inboxFmt.similarItems(run.form, text, pool).map((m) => ({ ...m, commit: commits.get(m.id) ?? "" }));
}

/** The note naming a filed line's look-alikes. */
export const looksLikeNote = (similar: ReturnType<typeof inboxFmt.similarItems>): string =>
  `Looks like: ${similar.map((m) => `${m.id} (${m.status}${m.archived ? ", archived" : ""}) ${m.title}`).join("; ")}`;

/**
 * File every new inbox bullet as a tracker item (status inbox) and tag it with
 * its id. A line is always filed; one with look-alikes gets a note naming them.
 * With `storeText` (the project's inbox store file) its lines are filed instead,
 * untagged: each item's inbox note ends with the line's key, and a line whose key
 * an item (or an archived one, COPY's) already holds is not filed again.
 */
export function ingest(
  run: BacklogRun,
  b: Backlog,
  inbox: { text: string | null },
  copy: Copy,
  storeText?: string | null,
): { item: Item; similar: ReturnType<typeof inboxFmt.similarItems> }[] {
  const filed: { item: Item; similar: ReturnType<typeof inboxFmt.similarItems> }[] = [];
  const fromStore = storeText !== undefined;
  const text = fromStore ? storeText : inbox.text;
  if (text === null) return filed;
  const ctx = { by: run.who(), date: run.today() };
  const pool = similarPool(run, b.items, copy);
  const known = fromStore ? inboxFmt.inboxKeys([...b.items, ...(copy.archived()?.items ?? [])]) : null;
  // In file order. Tagging only appends to a line, so line numbers never shift.
  for (const e of inboxFmt.newInboxEntries(run.form, text)) {
    const key = known ? inboxFmt.lineKey(e) : null;
    if (key && known?.has(key)) continue;
    const title = inboxFmt.titleFromBullet(e.text);
    const asked = [title !== e.text.replace(/\s+/g, " ").trim() ? e.text : "", e.details]
      .filter(Boolean)
      .join("\n");
    const similar = inboxFmt.similarItems(run.form, e.text, pool);
    const it = fmt.add(run.form, b, { type: e.type, title, status: "inbox", ...ctx });
    const from = asked ? `From the inbox: ${asked.replace(/\n/g, " / ")}` : key ? "From the inbox" : "";
    if (from) fmt.addNote(it, { text: key ? `${from} ${inboxFmt.keyNote(key)}` : from, ...ctx });
    if (similar.length) fmt.addNote(it, { text: looksLikeNote(similar), ...ctx });
    if (key) known?.set(key, it.id);
    else inbox.text = inboxFmt.tagInboxLine(inbox.text as string, e.line, it.id);
    pool.push({ ...it });
    filed.push({ item: it, similar });
  }
  return filed;
}
