// What a CI failure files: pure, so the backlog's locked write and the tests share it.
//
// A finding is one failing test, file or job. Its key is stable across runs and
// sits in the item's first note as `[ci-key <key>]`, so an open item gets a note
// on a later find instead of a second item. A finding that names its tested commit
// (a second-zone failure) also notes a finished item whose fix that commit lacks;
// one whose fix it has is a new failure, filed naming the old item. A finding may
// carry a quarantine entry; an entry whose item is finished leaves on any write. A
// new entry passes the stale-entry check (ci-lists.mjs's, the project check's) on the
// test tree first: one it can't match is not listed, and its item says so (RISA-2702).
import { createHash } from "node:crypto";

import { dropQuarantine, isQuarantined, parseQuarantine, staleQuarantine } from "./ci-lists.mjs";

/** Item statuses that count as finished: the fix is in dev, or the item was dropped. */
const FINISHED = new Set(["landed", "staging", "live", "dropped"]);
/** Verdicts cap a name at this length, so a longer one can't match its test. */
const MAX_QUARANTINE_NAME = 299;

/**
 * `item` notes that item instead of filing one; `once` skips the note on an item
 * that already carries that mark, so a rerun of one commit writes nothing new;
 * `commit` is the commit the run tested (see the header).
 * @typedef {{ key: string, title: string, prd: string, note: string, quarantine?: { file: string, name: string } | null, item?: string, once?: string, commit?: string }} Finding
 * @typedef {{ id: string, title: string, status: string, notes: string, commit?: string }} Item
 */

/** The stable key of a failing test, a whole file, or a job. */
export const findingKey = (/** @type {{ file?: string | null, name?: string | null, job?: string }} */ f) =>
  f.file
    ? createHash("sha256")
        .update(`${f.file}\0${f.name ?? ""}`)
        .digest("hex")
        .slice(0, 12)
    : `job-${f.job}`;

export const keyMark = (/** @type {string} */ key) => `[ci-key ${key}]`;

/** Whether a test can be listed: the quarantine is tab-separated and matches whole names. */
export const canQuarantine = (/** @type {string | null | undefined} */ name) =>
  !!name && name.length <= MAX_QUARANTINE_NAME && !/[\t\r\n]/.test(name);

/** The open item carrying a key, if any. */
export const openItem = (/** @type {Item[]} */ items, /** @type {string} */ key) =>
  items.find((i) => !FINISHED.has(i.status) && (i.notes ?? "").includes(keyMark(key)));

/** The newest finished item carrying a key, if any. */
const finishedItem = (/** @type {Item[]} */ items, /** @type {string} */ key) =>
  items.findLast((i) => FINISHED.has(i.status) && (i.notes ?? "").includes(keyMark(key)));

/**
 * The quarantine text without entries whose item is finished or archived. An
 * entry naming an item nobody knows stays: it's not known to be done.
 * @param {string} text
 * @param {Item[]} items
 * @param {string[]} archived
 */
export function pruneQuarantine(text, items, archived = []) {
  const status = new Map(items.map((i) => [i.id, i.status]));
  const gone = new Set(archived);
  return dropQuarantine(text, (item) => gone.has(item) || FINISHED.has(status.get(item) ?? ""));
}

/** The note on an item whose test the stale-entry check can't find: listing it would fail every run. */
export const unmatchedNote = (/** @type {{ file: string, name: string }} */ q) =>
  `Not quarantined: the stale-entry check finds no test named "${q.name}" in ${q.file}, so the entry would fail every run; fix the test by hand.`;

/** The run's line for an entry left off the list (unmatchedNote). */
export const unmatchedLine = (/** @type {{ id: string, file: string, name: string }} */ u) =>
  `  not quarantined (the stale-entry check finds no such test; fix it by hand, ${u.id}): ${u.file} ${u.name}`;

/**
 * Apply findings to a parsed backlog and the quarantine text.
 * @param {{ items: Item[], archived?: string[] }} backlog changed in place
 * @param {string | null} quarantineText null when the repo has no list
 * @param {Finding[]} findings
 * @param {{ add: (f: Finding) => Item, note: (item: Item, text: string) => void, hasFix?: (item: Item, commit: string) => boolean, read?: (file: string) => string | null }} write
 *   hasFix: whether a commit contains an item's fix (none given: it doesn't); read: a test
 *   file's text on the tree the list is committed onto, null when it's gone (none given:
 *   no entry is checked)
 */
export function applyFindings(backlog, quarantineText, findings, write) {
  /** @type {{ key: string, id: string, created: boolean }[]} */ const filed = [];
  const pruned =
    quarantineText === null
      ? { text: null, removed: /** @type {string[]} */ ([]) }
      : pruneQuarantine(quarantineText, backlog.items, backlog.archived ?? []);
  let text = pruned.text;
  /** @type {string[]} */ const missed = [];
  /** @type {{ id: string, file: string, name: string }[]} */ const unmatched = [];
  const noted = (/** @type {Item} */ item, /** @type {Finding} */ f) =>
    !!f.once && (item.notes ?? "").includes(f.once);
  for (const f of findings) {
    if (f.item) {
      const target = backlog.items.find((i) => i.id === f.item);
      if (!target) missed.push(f.item);
      else {
        if (!noted(target, f)) write.note(target, f.note);
        filed.push({ key: f.key, id: target.id, created: false });
      }
      continue;
    }
    const done = f.commit ? finishedItem(backlog.items, f.key) : undefined;
    const fixed = !!done?.commit && !!write.hasFix?.(done, /** @type {string} */ (f.commit));
    const open = openItem(backlog.items, f.key) ?? (done && !fixed ? done : undefined);
    if (open && !noted(open, f))
      write.note(open, open === done ? `${f.note} Its fix isn't in the tested commit.` : f.note);
    const again = done && fixed ? ` Fails again with ${done.id}'s fix in.` : "";
    const item = open ?? write.add({ ...f, note: `${keyMark(f.key)} ${f.note}${again}` });
    filed.push({ key: f.key, id: item.id, created: !open });
    if (text !== null && f.quarantine && canQuarantine(f.quarantine.name)) {
      const { file, name } = f.quarantine;
      if (isQuarantined(parseQuarantine(text), file, name)) continue;
      if (write.read && staleQuarantine([{ file, name }], write.read).length) {
        unmatched.push({ id: item.id, file, name });
        const note = unmatchedNote({ file, name });
        if (!(item.notes ?? "").includes(note)) write.note(item, note);
        continue;
      }
      text = `${text.replace(/\n*$/, "\n")}${file}\t${name}\t${item.id}\n`;
    }
  }
  return { filed, removed: pruned.removed, quarantine: text, missed, unmatched };
}
