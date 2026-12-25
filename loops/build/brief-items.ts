// The backlog ids a slice's commits end with: the plan's _Status_ "Commit ids per slice", else its
// heading, its first Item line ("Item: RISA-12."), its Build label or User stories line, else its _Status_
// table row's Item, else the topic's open items whose notes name the slice, else those the PRD gives the user
// stories it names (brief-citations.ts), else its one open item, else,
// with none open, its one item not dropped (a finished one); never an id its text merely mentions
// (RISA-2002, RISA-2394, RISA-2644, RISA-3256, RISA-2090, RISA-3397, RISA-3447).
import { backlogIds } from "../config/config.ts";
import { HEADING, headings, norm, sectionEnd, sliceSection } from "./plan-sections.ts";

/** How a project's backlog ids look. */
export type Ids = { pattern: string; lookupPattern?: string; normalize?: (id: string) => string };

/** The ids `text` names, normalized (a former id read as its own), each once. */
function idsIn(text: string, ids: Ids) {
  const found = text.match(new RegExp(`\\b${ids.lookupPattern ?? ids.pattern}\\b`, "g")) ?? [];
  return [...new Set(found.map((id) => (ids.normalize ? ids.normalize(id) : id)))];
}

/**
 * A User stories line's lead, up to its first parenthetical: the words and a colon,
 * or, with no colon, the words and the story numbers right before the parenthetical,
 * so prose that starts with the words names none (RISA-2835).
 */
const STORIES_COLON = /^\s*(?:[-*]\s+)?(?:\*\*)?user stor(?:y|ies)\s*(?:\*\*)?\s*:[^()]*\(([^()]*)\)/i;
const STORIES_NUMBERS =
  /^\s*(?:[-*]\s+)?(?:\*\*)?user stor(?:y|ies)(?:\*\*)?\s+(?:US\s+)?\d+(?:(?:\s*(?:,|&|-|–)\s*|\s+)(?:(?:and|to)\s+)?(?:US\s+)?\d+)*\s*:?(?:\*\*)?\s*\(([^()]*)\)/i;

/** A slice section's Item line: "Item: TRIBBLE-12.", "- **Item:** RC-79" (RISA-3397). */
const ITEM_LINE = /^\s*(?:[-*]\s+)?(?:\*\*)?Items?(?:\*\*)?\s*:\s*/;

/**
 * The backlog ids a slice's section builds, from the first place naming one
 * (RISA-2090): its heading's closing parenthetical ("### Slice 265: X (B-1872)"),
 * its first Item line's ids up to its first parenthetical or full stop, else that
 * line's first parenthetical's ("Item: TRIBBLE-12 (with 14).": TRIBBLE-12; RISA-3397),
 * its Build label ("**Build (RISA-12):**"), or its User stories line's
 * first parenthetical ("User stories: 5 (RISA-2754)", "User story 5 (RISA-2754)";
 * RISA-2835). Never an id the rest of a Build
 * line or the body mentions (a test's describe name, a cited item: RISA-2644).
 * @param ids the backlog's
 *   ids (default: this repo's config, read only when there is a line to read)
 */
export function sliceItems(sectionText: string, ids?: Ids) {
  const lines = sectionText.split("\n");
  const heading = HEADING.exec(lines[0] ?? "");
  const end = heading && /\(([^()]*)\)\s*$/.exec(heading[2]);
  if (end) {
    const found = idsIn(end[1], (ids ??= backlogIds()));
    if (found.length) return found;
  }
  // The first Item line only: a later one, or body text naming an item, is never read.
  const itemLine = lines.slice(1).find((l) => ITEM_LINE.test(l));
  if (itemLine) {
    const text = itemLine.replace(ITEM_LINE, "");
    const lead = text.split(/\(|\.(?=\s|$)/)[0];
    ids ??= backlogIds();
    const found = idsIn(lead, ids);
    if (found.length) return found;
    const paren = /\(([^()]*)\)/.exec(text);
    const inParen = paren ? idsIn(paren[1], ids) : [];
    if (inParen.length) return inParen;
  }
  const build = /^\s*(?:[-*]\s+)?(?:\*\*)?build\b/i;
  for (const line of lines) {
    // A Build label's own words ("Build (RISA-12; covers RISA-13):"), or a User
    // stories line's first parenthetical: never the text after the label.
    const label = build.test(line)
      ? (/\*\*Build\b(.*?)\*\*/i.exec(line) ?? /^\s*(?:[-*]\s+)?Build\s*(\([^()]*\))\s*:/i.exec(line))?.[1]
      : (STORIES_COLON.exec(line) ?? STORIES_NUMBERS.exec(line))?.[1];
    if (!label) continue;
    const found = idsIn(label, (ids ??= backlogIds()));
    if (found.length) return found;
  }
  return [];
}

/**
 * Slice n's ids from the plan's _Status_ table's Item column
 * ("| Slice | Wave | Item | … |", a row "| 492 | 113 | RISA-2090 (+2219, 2313) | …"):
 * the cell's ids, and the bare numbers of a "(+…)" after one, under its prefix
 * (RISA-2090). [] without such a table or row.
 */
export function statusTableItems(planText: string, n: number | string, ids?: Ids) {
  const lines = planText.split(/\r?\n/);
  const hs = headings(lines);
  const status = hs.find((o) => o.level >= 2 && norm(o.text) === "status");
  if (!status) return [];
  const end = sectionEnd(lines, hs, status);
  const cells = (l: string) =>
    l
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
  let slice = -1;
  let item = -1;
  for (let i = status.at + 1; i < end; i++) {
    if (!/^\s*\|/.test(lines[i])) {
      slice = item = -1;
      continue;
    }
    const row = cells(lines[i]);
    if (slice < 0) {
      // A header row naming both columns starts a table to read.
      const names = row.map((c) => norm(c));
      if (names.includes("slice") && names.includes("item")) {
        slice = names.indexOf("slice");
        item = names.indexOf("item");
      }
      continue;
    }
    if (!new RegExp(`^(?:slice\\s+)?${Number(n)}$`, "i").test(row[slice] ?? "")) continue;
    const cell = row[item] ?? "";
    ids ??= backlogIds();
    const found = idsIn(cell, ids);
    if (!found.length) return [];
    // "RISA-2090 (+2219, 2313)": the bare numbers take the id's prefix.
    const prefix = /^(.*?)\d+$/.exec(found[0])![1];
    const more = /\(\s*\+([^()]*)\)/.exec(cell)?.[1] ?? "";
    const bare = (more.match(/(?<![\w-])\d+\b/g) ?? []).map((k) => `${prefix}${k}`);
    return [...new Set([...found, ...idsIn(more, ids), ...bare])];
  }
  return [];
}

/** Statuses an item a topic builds now can't have: finished, or not yet claimed. */
const NOT_BUILDING = new Set(["landed", "staging", "live", "dropped", "archived", "inbox", "triaged"]);

type Row = { id: string; notes: string; title: string };
/** A topic item to choose from: its id, and its title when the list gave one. */
export type Item = { id: string; title: string };

/** The topic's list's entries; [] for text that isn't the list, telling `warn` why. */
function listed(json: string, warn: (cause: string) => void): any[] {
  let list: unknown;
  try {
    list = JSON.parse(json);
  } catch (e) {
    if (String(json ?? "").trim())
      warn(`its JSON doesn't parse: ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
  if (!Array.isArray(list)) {
    warn("its JSON isn't a list");
    return [];
  }
  return list;
}

/** The topic's open rows ({ id, notes, title }); [] for text that isn't the list, telling `warn` why. */
function openRows(json: string, warn: (cause: string) => void): Row[] {
  return listed(json, warn)
    .filter((i) => i?.id && !NOT_BUILDING.has(i.status))
    .map((i) => ({
      id: String(i.id),
      notes: typeof i.notes === "string" ? i.notes : "",
      title: typeof i.title === "string" ? i.title : "",
    }));
}

/**
 * The topic's open items, from `backlog list --prd <topic> --json`: those claimed
 * or ready, never finished or unclaimed ones; [] for text that isn't the list,
 * telling `warn` why when there was text (RISA-2776).
 */
export function topicItems(json: string, warn: (cause: string) => void = () => {}) {
  return openRows(json, warn).map((r) => r.id);
}

/** The topic's open items with their titles ({ id, title }), as topicItems reads them. */
export function topicRows(json: string, warn: (cause: string) => void = () => {}): Item[] {
  return openRows(json, warn).map(({ id, title }) => ({ id, title }));
}

/**
 * Every item of the topic but dropped ones, finished ones included: a topic whose
 * one item landed at an earlier wave still names it (RISA-3447). [] for text that
 * isn't the list.
 */
export function topicAll(json: string) {
  return [
    ...new Set(
      listed(json, () => {})
        .filter((i) => i?.id && i.status !== "dropped")
        .map((i) => String(i.id)),
    ),
  ];
}

/**
 * The topic's open items whose notes name slice n ("planned: slice 3"), from
 * `backlog list --prd <topic> --json --notes`: word-bounded, so slice 3 never
 * reads slice 13's or 3.1's note (RISA-3256). [] for text that isn't the list.
 */
export function notedItems(json: string, n: number | string) {
  const named = new RegExp(`\\bslice\\s+${Number(n)}\\b(?!\\.\\d)`, "i");
  return openRows(json, () => {})
    .filter((r) => named.test(r.notes))
    .map((r) => r.id);
}

/**
 * Slice n's backlog ids from the plan's _Status_, where an orchestrator keeps
 * them under "Commit ids per slice": inline on the label line
 * ("Commit ids per slice: 1 RISA-899 (+RISA-12), 2 RISA-900", entries split by
 * commas), or, under a label that ends there (a heading or a line), as a list
 * ("- Slice 2: RISA-900", "- 2 → RISA-900") or a table ("| 2 | RISA-900 |")
 * (RISA-2394). A range entry ("1–3 RISA-900", "1 to 3 RISA-900") gives every slice in
 * it the ids, a pair ("4 and 5 RISA-900") both, and an inline entry ends with its
 * sentence (RISA-2835). A parenthetical on the label ("Commit ids per slice
 * (RISA-7):") is skipped (RISA-2401). Its rows run to the next heading or the blank line after them.
 * A label carrying anything else reads no block: none beats a wrong id.
 */
export function statusItems(planText: string, n: number | string, ids?: Ids) {
  const lines = planText.split(/\r?\n/);
  const hs = headings(lines);
  const status = hs.find((o) => o.level >= 2 && norm(o.text) === "status");
  if (!status) return [];
  const end = sectionEnd(lines, hs, status);
  let at = status.at + 1;
  while (at < end && !/commit ids per slice/i.test(lines[at])) at++;
  if (at >= end) return [];
  const known = ids ?? backlogIds();
  const idsOf = (text: string) => idsIn(text, known);
  // The entry's slice, or its range ("1–3 RISA-n"): every slice in it takes its ids.
  const sliceOf = (text: string) => {
    const m = /^\s*(?:\*\*)?(?:slices?\s+)?(\d+)(?:(?:\s*[–-]\s*|\s+(to|and)\s+)(\d+))?\b/i.exec(text);
    if (!m) return null;
    const lo = Number(m[1]);
    const hi = m[3] === undefined ? lo : Number(m[3]);
    const pair = m[2]?.toLowerCase() === "and";
    const has = (k: number | string) =>
      pair ? [lo, hi].includes(Number(k)) : Number(k) >= lo && Number(k) <= hi;
    return { length: m[0].length, has };
  };
  // The label line's own level, when it is a heading: its rows end at the next heading.
  const labelHeading = hs.find((o) => o.at === at);
  const label = /commit ids per slice/i.exec(lines[at]);
  // A parenthetical on the label itself ("Commit ids per slice (RISA-n):") is no entry.
  const after = lines[at].slice(label!.index + label![0].length).replace(/^\s*\([^)]*\)/, "");
  if (!labelHeading && idsOf(after).length) {
    // Inline: "<n> RISA-a (+RISA-b)" entries split by commas outside parentheses, or
    // by the full stop after an id: the next sentence's ids are no slice's.
    for (const entry of after.replace(/^[\s*:—–-]+/, "").split(/(?:[,;]|(?<=-\d+\)?)\.(?=\s))(?![^(]*\))/)) {
      const m = sliceOf(entry);
      if (m?.has(n)) return idsOf(entry.slice(m.length));
    }
    return [];
  }
  // Anything else on the label line: the block after it may not be the id list.
  if (!labelHeading && after.replace(/[\s*:—–-]/g, "")) return [];
  let seen = false;
  for (let i = at + 1; i < end; i++) {
    const line = lines[i];
    if (hs.some((o) => o.at === i && (!labelHeading || o.level <= labelHeading.level))) break;
    if (!line.trim()) {
      if (seen) break;
      continue;
    }
    seen = true;
    // The row's slice: the first number after a bullet, or in a table's first cell.
    const cells = /^\s*\|/.test(line) ? line.split("|").slice(1) : null;
    const head = cells ? (cells[0] ?? "") : line.replace(/^\s*(?:[-*]|\d+\.)\s+/, "");
    const m = sliceOf(head);
    if (!m?.has(n)) continue;
    const found = idsOf(cells ? cells.slice(1).join("|") : head.slice(m.length));
    if (found.length) return found;
  }
  return [];
}

/**
 * The ids slice n's commits end with, from the first place naming one: the plan's
 * _Status_ list of commit ids per slice, the section's heading, first Item line,
 * Build label or User stories line, the _Status_ table's Item column; else the
 * topic's open items whose notes name the slice, else those the PRD gives the user
 * stories it names (RISA-5204), else its open item when it has
 * exactly one, else, with none open, its one item not dropped (RISA-2002, RISA-2394,
 * RISA-2644, RISA-2090, RISA-3256, RISA-3397, RISA-3447). Several open items, none
 * naming the slice: commitTail lists them.
 * @param topic the topic's open items (topicItems)
 * @param noted those whose notes name slice n (notedItems)
 * @param all the topic's items but dropped ones, finished included (topicAll)
 * @param stories those the PRD gives the slice's user stories (storyItems)
 */
export function commitItems(
  planText: string,
  n: number | string,
  ids?: Ids,
  topic: string[] = [],
  noted: string[] = [],
  all: string[] = [],
  stories: string[] = [],
) {
  const fromStatus = statusItems(planText, n, ids);
  if (fromStatus.length) return fromStatus;
  const fromSection = sliceItems(sliceSection(planText, n)?.text ?? "", ids);
  if (fromSection.length) return fromSection;
  const fromTable = statusTableItems(planText, n, ids);
  if (fromTable.length) return fromTable;
  if (noted.length) return [...noted];
  // A story may cite another topic's item: only this one's are taken, where they were read.
  const own = all.length ? stories.filter((id) => all.includes(id)) : stories;
  if (own.length) return own;
  if (topic.length === 1) return [...topic];
  return !topic.length && all.length === 1 ? [...all] : [];
}
