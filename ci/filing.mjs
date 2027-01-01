// What a CI failure files: pure, so the backlog's locked write and the tests share it.
//
// A finding is one failing test, file or job. Its key is stable across runs and
// sits in the item's first note as `[ci-key <key>]`, so an open item gets a note
// on a later find instead of a second item. A finding that names its tested commit
// (a second-zone failure) also notes a finished item whose fix that commit lacks;
// one whose fix it has is a new failure, filed naming the old item. A finding may
// carry a quarantine entry; an entry whose item is finished leaves on any write. A
// new entry passes the project's own stale-entry check (write.check, its quarantineCheck
// hook) on the would-be list first: one it refuses is not listed, and its item says so;
// with no check, the entry is listed and the result says none ran (RISA-2702).
// An entry whose item a running topic claims, with the list among that topic's hot
// files, isn't listed either: the topic's sync would conflict on it, so the item gets a
// note instead (write.held, heldBy; RISA-2658).
// A landing that changed a listed test's file asks for that file's entries to be judged again
// (write.landed): one that names no test any more leaves, its item noted (RISA-6347).
import { dropQuarantine, isQuarantined, parseQuarantine, quarantineLines } from "./ci-lists.mjs";
import { keyMark } from "./finding-key.mjs";

/** Item statuses that count as finished: the fix is in dev, or the item was dropped. */
const FINISHED = new Set(["landed", "staging", "live", "dropped"]);
/** Verdicts cap a name at this length, so a longer one can't match its test. */
const MAX_QUARANTINE_NAME = 299;

/**
 * `item` notes that item instead of filing one; `once` skips the note on an item
 * that already carries that mark, so a rerun of one commit writes nothing new;
 * `commit` is the commit the run tested (see the header).
 * @typedef {{ key: string, title: string, prd: string, note: string, quarantine?: { file: string, name: string } | null, item?: string, once?: string, commit?: string }} Finding
 * @typedef {{ id: string, title: string, status: string, notes: string, commit?: string, owner?: string }} Item
 */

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

/** The note on an item whose entry the project's stale-entry check refuses: listing it would fail the project's unit step. */
export const refusedNote = (/** @type {{ file: string, name: string }} */ q) =>
  `Not quarantined: the project's stale-entry check (hooks.quarantineCheck) refuses the entry for "${q.name}" in ${q.file}, so listing it would fail every run; fix the test by hand.`;

/**
 * A check's result (write.check): status 0 accepts, 1 refuses, any other is a check that
 * didn't run; detail is its output's tail (the cause).
 * @typedef {{ status: number, detail: string }} CheckResult
 * @typedef {{ id: string, file: string, name: string, detail: string }} Unlisted
 */

/**
 * A quarantineCheck hook's result (runHook's) as write.check gives it: its status, and its
 * output's last lines as one line, the cause the run prints; null (no hook) stays null.
 * @param {{ status: number, out: string, err: string } | null} r
 * @returns {CheckResult | null}
 */
export const checkResult = (r) =>
  r && {
    status: r.status,
    detail: [r.out, r.err].filter(Boolean).join("\n").split("\n").slice(-3).join(" | ").slice(-400),
  };

/** The run's line for an entry the check refused (refusedNote). */
export const refusedLine = (/** @type {Unlisted} */ u) =>
  `  not quarantined (the project's stale-entry check refuses it; fix it by hand, ${u.id}): ${u.file} ${u.name}${u.detail ? `: ${u.detail}` : ""}`;

/** The run's line for an entry left off because the check couldn't run (the next filing tries again). */
export const failedLine = (/** @type {Unlisted} */ u) =>
  `  not quarantined this run (${u.id}): ${u.file} ${u.name}: the stale-entry check failed to run: ${u.detail}`;

/** The run's one line when entries were listed with no stale-entry check (the config names none). */
export const UNCHECKED_LINE =
  "  no stale-entry check was run on the new quarantine entries: the config names no hooks.quarantineCheck";

/** The run's line when the list was already refused before any new entry: each entry was checked alone. */
export const staleLine = (/** @type {string} */ detail) =>
  `  the quarantine list already fails the stale-entry check, so each new entry was checked alone${detail ? `: ${detail}` : ""}`;

/**
 * The run's lines for a filing's left-off entries and stale-entry checks: each entry a
 * running topic holds, each refused entry, each entry the check couldn't run on, a list
 * already stale, and one line when an entry was listed with no check run.
 * @param {{ held?: (Unlisted & { topic: string })[], refused?: Unlisted[], failed?: Unlisted[], stale?: string | null, unchecked?: boolean } | null | undefined} out
 */
export const checkLines = (out) => [
  ...(out?.held ?? []).map(heldLine),
  ...(typeof out?.stale === "string" ? [staleLine(out.stale)] : []),
  ...(out?.refused ?? []).map(refusedLine),
  ...(out?.failed ?? []).map(failedLine),
  ...(out?.unchecked ? [UNCHECKED_LINE] : []),
];

/**
 * The running topic holding ITEM with PATH among its hot files (RISA-2658), else null: the
 * item is claimed by one of a topic's branches (its owner; TOPICOF reads the topic), and
 * that topic's row is running (its worked-out state) and names hot paths covering PATH. An
 * idle or planned row whose hot files outlived its run holds nothing, so its flake is
 * quarantined (RISA-3735). Pure.
 * @param {{ owner?: string }} item
 * @param {{ topic: string, hot: string[], state: string }[]} rows each topic's worked-out
 *   state and hot files as path prefixes
 * @param {string} path the quarantine list, repo-relative
 * @param {(branch: string) => string} topicOf "" for a branch of no topic
 */
export function heldBy(item, rows, path, topicOf) {
  const topic = item.owner ? topicOf(item.owner) : "";
  if (!topic) return null;
  const row = rows.find((r) => r.topic === topic);
  const covers = (/** @type {string} */ h) =>
    !!h && (path === h || path.startsWith(h.endsWith("/") ? h : `${h}/`));
  return row?.state === "running" && row.hot.some(covers) ? topic : null;
}

/** The note on an item a running topic holds, whose flake isn't quarantined (RISA-2658). */
export const heldNote = (/** @type {{ file: string, name: string }} */ q, /** @type {string} */ topic) =>
  `Not quarantined: ${topic} is running with this item claimed and the quarantine list among its hot files, so a quarantine commit would conflict with its sync; "${q.name}" in ${q.file} flaked again.`;

/** The run's line for an entry left off because a running topic holds its item. */
export const heldLine = (/** @type {Unlisted & { topic: string }} */ u) =>
  `  not quarantined (${u.topic} holds ${u.id}; noted there): ${u.file} ${u.name}`;

/** TEXT's comment and blank lines only: the list with no entries, to check one entry alone. */
const commentsOnly = (/** @type {string} */ text) =>
  text
    .split("\n")
    .filter((line) => /^\s*(#|$)/.test(line))
    .join("\n")
    .replace(/\n*$/, "\n");

/** The note on an item whose entry left because the check refuses it since a landing (dropStale). */
export const staleNote = (/** @type {{ file: string, name: string, detail: string }} */ q) =>
  `Its quarantine line left the list: since a landing that changed ${q.file}, the project's stale-entry check (hooks.quarantineCheck) refuses the entry for "${q.name}"${q.detail ? `: ${q.detail}` : ""}. If the test was renamed or split, it runs again under its new name, and a flake there is filed anew; if the landing fixed it, close this item.`;

/**
 * TEXT without the entries of FILES that the project's stale-entry CHECK refuses, each judged
 * alone: a landing may rename or remove a test the trunk listed after the landing's last sync, which
 * no gate sees (RISA-6347). Only the check's own exit 1 drops one, and only when it accepts a list
 * with no entry. `unjudged` are the entries it couldn't judge, each with why.
 * @param {string} text
 * @param {string[]} files repo-relative
 * @param {((text: string) => CheckResult | null) | undefined} check
 * @returns {{ text: string, gone: Unlisted[], unjudged: Unlisted[] }}
 */
export function dropStale(text, files, check) {
  /** @type {Unlisted[]} */ const gone = [];
  /** @type {Unlisted[]} */ const unjudged = [];
  const asked = quarantineLines(text).filter((e) => files.includes(e.file));
  const entry = (
    /** @type {{ file: string, name: string, item: string }} */ e,
    /** @type {CheckResult | null | undefined} */ r,
  ) => ({
    id: e.item,
    file: e.file,
    name: e.name,
    detail: r?.detail || (r?.status === 1 ? "" : `exit ${r?.status}`),
  });
  const none = commentsOnly(text);
  const empty = asked.length ? check?.(none) : null;
  if (!empty) return { text, gone, unjudged };
  if (empty.status !== 0) return { text, gone, unjudged: asked.map((e) => entry(e, empty)) };
  const out = dropQuarantine(text, (_item, e) => {
    if (!files.includes(e.file)) return false;
    const r = check?.(`${none}${e.file}\t${e.name}\t${e.item}\n`);
    if (r?.status === 1) gone.push(entry(e, r));
    else if (r?.status !== 0) unjudged.push(entry(e, r));
    return r?.status === 1;
  });
  return { text: out.text, gone, unjudged };
}

/**
 * Apply findings to a parsed backlog and the quarantine text.
 * @param {{ items: Item[], archived?: string[] }} backlog changed in place
 * @param {string | null} quarantineText null when the repo has no list
 * @param {Finding[]} findings
 * @param {{ add: (f: Finding) => Item, note: (item: Item, text: string) => void, hasFix?: (item: Item, commit: string) => boolean, check?: (text: string) => CheckResult | null, held?: (item: Item) => string | null, landed?: string[] }} write
 *   landed: the test files a landing changed, whose entries are judged again (dropStale);
 *   held: the running topic holding an item with the list among its hot files (heldBy),
 *   whose flake gets a note, not an entry (none given: none);
 *   hasFix: whether a commit contains an item's fix (none given: it doesn't); check: the
 *   project's stale-entry check on a would-be list, null when the project names none (none
 *   given: none). The list as it stands is checked first: an entry is refused only by the
 *   check's own exit 1, and a check that didn't run leaves the entry off this run, with no
 *   note, for the next filing to try again.
 */
export function applyFindings(backlog, quarantineText, findings, write) {
  /** @type {{ key: string, id: string, created: boolean }[]} */ const filed = [];
  const pruned =
    quarantineText === null
      ? { text: null, removed: /** @type {string[]} */ ([]) }
      : pruneQuarantine(quarantineText, backlog.items, backlog.archived ?? []);
  const judged = pruned.text === null ? null : dropStale(pruned.text, write.landed ?? [], write.check);
  // An entry may name an item nobody knows: it leaves with no note.
  const gone = (judged?.gone ?? []).map((entry) => {
    const item = backlog.items.find((i) => i.id === entry.id);
    if (item) write.note(item, staleNote(entry));
    return { ...entry, noted: !!item };
  });
  let text = judged?.text ?? null;
  /** @type {string[]} */ const missed = [];
  /** @type {Unlisted[]} */ const refused = [];
  /** @type {Unlisted[]} */ const failed = [];
  /** @type {(Unlisted & { topic: string })[]} */ const held = [];
  let unchecked = false;
  /** @type {CheckResult | null | undefined} the list as it stood, checked before the first new entry */
  let baseline;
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
      const holder = write.held?.(item);
      if (holder) {
        held.push({ id: item.id, file, name, detail: "", topic: holder });
        const note = heldNote({ file, name }, holder);
        if (!(item.notes ?? "").includes(note)) write.note(item, note);
        continue;
      }
      const next = `${text.replace(/\n*$/, "\n")}${file}\t${name}\t${item.id}\n`;
      if (baseline === undefined) baseline = write.check?.(text) ?? null;
      if (baseline === null) {
        unchecked = true;
        text = next;
        continue;
      }
      const entry = { id: item.id, file, name };
      // A list already stale refuses anything added: the entry is then checked alone.
      const r =
        baseline.status === 0 || baseline.status === 1
          ? (/** @type {NonNullable<typeof write.check>} */ (write.check)(
              baseline.status === 0 ? next : `${commentsOnly(text)}${file}\t${name}\t${item.id}\n`,
            ) ?? { status: 125, detail: "the check went away" })
          : baseline;
      if (r.status === 0) text = next;
      else if (r.status === 1) {
        refused.push({ ...entry, detail: r.detail });
        const note = refusedNote({ file, name });
        if (!(item.notes ?? "").includes(note)) write.note(item, note);
      } else failed.push({ ...entry, detail: r.detail || `exit ${r.status}` });
    }
  }
  const stale = baseline?.status === 1 ? baseline.detail : null;
  return {
    filed,
    removed: pruned.removed,
    quarantine: text,
    missed,
    refused,
    failed,
    stale,
    unchecked,
    held,
    gone,
    unjudged: judged?.unjudged ?? [],
  };
}
