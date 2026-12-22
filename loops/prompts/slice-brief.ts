#!/usr/bin/env node
// What a slice agent reads of its plan and PRD, embedded in its prompt
// (prompts/slice.md) so it never reads the whole files (B-595):
//
//   - the intro of the wave the slice sits under (a "Wave N" heading above it);
//   - the plan's _Architectural decisions_, which every slice follows, and any
//     section (any level) above the first slice headed "Rules…" or naming
//     "every slice" (RISA-2002);
//   - the slice's own section, from its heading to the next of its level;
//   - from the PRD, what the section cites: a heading or a bold-led bullet it
//     (or the architecture) names in italics (_The skeptic store_), and the
//     user stories it names (US 1, 2 to 4);
//   - the PRD's whole _Decisions_ table (RISA-1342); a long one gives the rows
//     whose bold lead the section names or whose Source names one of its
//     backlog items in full, and the rest by their leads;
//   - the PRD's `## Card` section, whole, under a rule line, cited or not.
//     Uncited PRD text stays out; the agent opens the PRD only for a question.
//
// A plan with no PRD (a fixes topic) gets only the plan's parts.
//
//   node slice-brief.ts <n> <topic> [--prd <file>]   (the plan on stdin)
//     prints the blocks, or nothing (exit 1) when the plan has no such slice
//   node slice-brief.ts <n> <topic> --commit            (the plan on stdin)
//     [--brief-out <file> [--prd <file>]] also writes the blocks above to <file> (nothing
//     for a slice the plan lacks), so slice.sh starts node once for both (RISA-3619)
//     [--topic-items <json> | --topic-items-error <cause>]  prints what the prompt's
//     commit-subject line ends with: the slice's backlog ids (the plan's _Status_
//     "Commit ids per slice", else its heading, its first Item line ("Item: RISA-12."),
//     its Build label or User stories line, else its _Status_ table row's Item, else
//     the topic's open items whose notes name the slice, else its one open item, else,
//     with none open, its one item not dropped (a finished one), from `backlog list
//     --prd <topic> --json --notes`), else, of several open, the one whose title its
//     heading or Build shares the most words with, said as the brief's choice; never
//     an id the slice's text merely mentions; a backlog read that failed, or a topic
//     with no item to take, is said, never guessed past (RISA-2002, RISA-2394,
//     RISA-2644, RISA-3256, RISA-2090, RISA-3397, RISA-3447)
import { readFileSync, writeFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";
import { backlogIds } from "../config/config.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";

type Ids = { pattern: string; lookupPattern?: string; normalize?: (id: string) => string };
type Heading = { at: number; level: number; text: string };
type Part = { at: number; range?: number[]; label: string; text: string };

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const SLICE = /^Slice\s+(\d+)\b/i;
/** A plan section every slice follows: "Rules every slice follows", "What every slice keeps". */
const RULES = /^rules\b|\bevery slice\b/i;

/** A name as cited and as headed: no backticks, case, trailing colon or stop. */
const norm = (s: string) =>
  s
    .replaceAll("`", "")
    .replace(/[\s:.]+$/, "")
    .trim()
    .toLowerCase();

/** The headings of a Markdown text, skipping fenced code: [{ at, level, text }]. */
export function headings(lines: string[]) {
  const out: Heading[] = [];
  let fenced = false;
  lines.forEach((line, at) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const m = !fenced && HEADING.exec(line);
    if (m) out.push({ at, level: m[1].length, text: m[2] });
  });
  return out;
}

/** The lines from heading h up to the next heading of its level or above. */
function sectionEnd(lines: string[], hs: Heading[], h: Heading) {
  const next = hs.find((o) => o.at > h.at && o.level <= h.level);
  return next ? next.at : lines.length;
}

const block = (lines: string[], from: number, to: number) =>
  lines
    .slice(from, to)
    .join("\n")
    .replace(/^\s*\n/, "")
    .trimEnd();

/** Table rows without their alignment padding: a padded PRD table is mostly spaces. */
export const squeezeTables = (text: string) =>
  text
    .split("\n")
    .map((l) => (/^\s*\|/.test(l) ? l.replace(/ {2,}/g, " ").replace(/-{4,}/g, "---") : l))
    .join("\n");

/**
 * Slice n's section of a plan and what surrounds it.
 * → null, or { heading, text, wave: { name, intro } | null, architecture: text | null,
 *   rules: [{ name, text }] } (the sections above the first slice every slice follows)
 */
export function sliceSection(planText: string, n: number | string) {
  const lines = planText.split(/\r?\n/);
  const hs = headings(lines);
  const h = hs.find((o) => o.level >= 2 && Number(SLICE.exec(o.text)?.[1]) === Number(n));
  if (!h) return null;
  const text = block(lines, h.at, sectionEnd(lines, hs, h));
  const parent = hs.filter((o) => o.at < h.at && o.level < h.level).at(-1);
  let wave: { name: string; intro: string } | null = null;
  if (parent && /^Wave\b/i.test(parent.text)) {
    const firstSub = hs.find((o) => o.at > parent.at);
    const intro = block(lines, parent.at + 1, firstSub ? firstSub.at : lines.length);
    if (intro) wave = { name: parent.text, intro };
  }
  const arch = hs.find((o) => o.level === 2 && norm(o.text) === "architectural decisions");
  const architecture = arch ? block(lines, arch.at + 1, sectionEnd(lines, hs, arch)) || null : null;
  // The rules sections: any level, above the first slice.
  const first = hs.find((o) => o.level >= 2 && SLICE.test(o.text));
  const rules = hs
    .filter((o) => o.level >= 2 && o.at < first!.at && RULES.test(o.text.trim()))
    .map((o) => ({ name: o.text, text: block(lines, o.at + 1, sectionEnd(lines, hs, o)) }))
    .filter((r) => r.text);
  return { heading: h.text, text, wave, architecture, rules };
}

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
 * topic's open items whose notes name the slice, else its open item when it has
 * exactly one, else, with none open, its one item not dropped (RISA-2002, RISA-2394,
 * RISA-2644, RISA-2090, RISA-3256, RISA-3397, RISA-3447). Several open items, none
 * naming the slice: commitTail lists them.
 * @param topic the topic's open items (topicItems)
 * @param noted those whose notes name slice n (notedItems)
 * @param all the topic's items but dropped ones, finished included (topicAll)
 */
export function commitItems(
  planText: string,
  n: number | string,
  ids?: Ids,
  topic: string[] = [],
  noted: string[] = [],
  all: string[] = [],
) {
  const fromStatus = statusItems(planText, n, ids);
  if (fromStatus.length) return fromStatus;
  const fromSection = sliceItems(sliceSection(planText, n)?.text ?? "", ids);
  if (fromSection.length) return fromSection;
  const fromTable = statusTableItems(planText, n, ids);
  if (fromTable.length) return fromTable;
  if (noted.length) return [...noted];
  if (topic.length === 1) return [...topic];
  return !topic.length && all.length === 1 ? [...all] : [];
}

/** Words too common to tell two titles apart. */
const COMMON = new Set(
  "a an and are as at be by for from in into is it its of on or the to with without no not one each every all".split(
    " ",
  ),
);

/** A text's telling words, lowercased, a plural's s dropped ("threads" reads "thread"). */
const words = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
      .filter((w) => w.length > 1 && !COMMON.has(w))
      .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)),
  );

/** A slice section's heading and Build lines: what its item's title is matched against. */
function buildText(sectionText: string) {
  const lines = sectionText.split("\n");
  return [
    lines[0] ?? "",
    ...lines.slice(1).filter((l) => /^\s*(?:[-*]\s+)?(?:US [^*]*)?\**build\b/i.test(l)),
  ].join("\n");
}

/**
 * Of several open items, the one whose title shares the most words with the slice's
 * heading and Build; a tie goes to the first listed (RISA-2090).
 */
export function pickItem(sectionText: string, topic: Item[]) {
  const have = words(buildText(sectionText));
  let best = topic[0];
  let most = -1;
  for (const item of topic) {
    const shared = [...words(item.title)].filter((w) => have.has(w)).length;
    if (shared > most) [best, most] = [item, shared];
  }
  return best;
}

const asItem = (t: string | Item): Item => (typeof t === "string" ? { id: t, title: "" } : t);

/**
 * What the prompt's commit-subject line ends with, for slice n and its items; with
 * none and several open topic items, the brief's own choice among them by the
 * slice's heading and Build (pickItem), the others named; a backlog read that
 * failed (`failed`, its cause) or a topic with no open item is said, so the agent
 * asks rather than guesses (RISA-3256, RISA-2090).
 * @param sectionText slice n's section, which the choice reads
 */
export function commitTail(
  n: number | string,
  items: string[],
  topic: (string | Item)[] = [],
  failed = "",
  sectionText = "",
) {
  const tail = (on: string, values: Record<string, string> = {}) =>
    fragmentText("commit-tail", wordsAt(new URL("./commit-tail.md", import.meta.url)), {
      values: new Map(Object.entries({ n: String(n), ...values })),
      on: new Set([on]),
    });
  if (items.length) return tail("ids", { ids: items.join(", ") });
  if (failed) return tail("unreadable", { failed });
  if (topic.length > 1) {
    const all = topic.map(asItem);
    const pick = pickItem(sectionText, all);
    const named = (i: Item) => (i.title ? `${i.id} (${i.title})` : i.id);
    const others = all.filter((i) => i !== pick).map(named);
    return tail("picked", { pick_id: pick.id, pick: named(pick), others: others.join(", ") });
  }
  return tail("ask");
}

/**
 * What a slice's section cites: italic names, user-story numbers and backlog ids.
 * @param ids the backlog's
 *   ids (default: this repo's config); a former id (B-772 under RISA) is cited as its own (RISA-772)
 */
export function citations(sectionText: string, ids: Ids = backlogIds()) {
  const names = new Set<string>();
  for (const m of sectionText.matchAll(/(?<![\w`*])_([^_\n]+?)_(?![\w])/g)) names.add(norm(m[1]));
  const stories = new Set<number>();
  for (const m of sectionText.matchAll(/\bUS\s+(\d+(?:\s*(?:,|and|to|–|-)\s*\d+)*)/g)) {
    const parts = m[1].split(/\s*(,|and|to|–|-)\s*/);
    for (let i = 0; i < parts.length; i += 2) {
      const a = Number(parts[i]);
      const sep = parts[i - 1];
      if (sep && sep !== "," && sep !== "and") {
        for (let k = Number(parts[i - 2]) + 1; k <= a; k++) stories.add(k);
      } else stories.add(a);
    }
  }
  const found = sectionText.match(new RegExp(`\\b${ids.lookupPattern ?? ids.pattern}\\b`, "g")) ?? [];
  const items = new Set(found.map((id) => (ids.normalize ? ids.normalize(id) : id)));
  return { names, stories: [...stories].sort((a, b) => a - b), items };
}

/**
 * Past this many characters (squeezed, about 1,500 tokens) the Decisions table
 * is carried by leads: a usual table of 5 to 15 rows fits whole, and a longer
 * one would outweigh the slice's own section several times over.
 */
export const DECISIONS_WHOLE = 6000;

/** The line above the PRD's `## Card` in a slice brief. */
export const CARD_RULE =
  "The user's card for this topic: build nothing its _Won't do_ names; when the slice cannot be built without it, stop and report to your orchestrator.";

/** A Decisions row's lead: its bold lead, else its first cell. → { text, bold } */
function rowLead(line: string) {
  const bold = /^\s*\|\s*\*\*(.+?)\*\*/.exec(line);
  if (bold) return { text: bold[1].replace(/[:.]$/, ""), bold: true };
  return { text: (line.split("|")[1] ?? "").trim(), bold: false };
}

/**
 * The PRD's parts a section cites, in the PRD's order, none inside another.
 * → [{ label, text }]
 */
export function citedParts(prdText: string, cites: ReturnType<typeof citations>) {
  const lines = prdText.split(/\r?\n/);
  const hs = headings(lines);
  const picked: Part[] = [];
  const inside = (at: number) => picked.some((p) => p.range && at >= p.range[0] && at < p.range[1]);

  // The card the user answered, always and whole, under its rule line (card-gate):
  // never cut like a long Decisions table, never embedded twice when cited.
  const card = hs.find((o) => o.level === 2 && norm(o.text) === "card");
  if (card) {
    const end = sectionEnd(lines, hs, card);
    const text = block(lines, card.at + 1, end);
    if (text)
      picked.push({ at: card.at, range: [card.at, end], label: "_Card_", text: `${CARD_RULE}\n\n${text}` });
  }

  // Headings it names, whole.
  for (const h of hs) {
    if (h.level < 2 || !cites.names.has(norm(h.text)) || inside(h.at)) continue;
    const end = sectionEnd(lines, hs, h);
    picked.push({ at: h.at, range: [h.at, end], label: `_${h.text}_`, text: block(lines, h.at, end) });
  }

  // The whole Decisions table, with its header: a decided requirement no
  // implementation decision repeats still reaches every slice (RISA-1342).
  // A long one keeps the rows the section names or its items source in full
  // and the rest as their bold leads, with a pointer to the PRD.
  const dec = hs.find((o) => o.level === 2 && norm(o.text) === "decisions");
  if (dec && !inside(dec.at)) {
    const end = sectionEnd(lines, hs, dec);
    const table: number[] = [];
    for (let i = dec.at + 1; i < end; i++) if (/^\s*\|/.test(lines[i])) table.push(i);
    const rows = table.slice(2);
    if (rows.length) {
      const whole = squeezeTables(table.map((i) => lines[i]).join("\n"));
      const range = [table[0], table.at(-1)! + 1];
      if (whole.length <= DECISIONS_WHOLE) {
        picked.push({ at: table[0], range, label: "_Decisions_", text: whole });
      } else {
        const named = rows.filter((i) => {
          const lead = rowLead(lines[i]);
          if (lead.bold && cites.names.has(norm(lead.text))) return true;
          const source = lines[i].split("|")[3] ?? "";
          return [...cites.items].some((id) => new RegExp(`\\b${id}\\b`).test(source));
        });
        const rest = rows.filter((i) => !named.includes(i)).map((i) => `- **${rowLead(lines[i]).text}**`);
        const text = [
          ...(named.length ? [table[0], table[1], ...named].map((i) => lines[i]) : []),
          ...(named.length ? [""] : []),
          `The other rows, by their leads (each in full in the PRD's _Decisions_):`,
          "",
          ...rest,
        ].join("\n");
        picked.push({
          at: table[0],
          range,
          label: named.length
            ? "_Decisions_ (the rows it names in full, the rest by lead)"
            : "_Decisions_ (by lead)",
          text,
        });
      }
    }
  }

  // Bold-led bullets or paragraphs it names: "- **The brief:** …", "**Asking** …".
  lines.forEach((line, at) => {
    const m = /^(\s*)(?:[-*]\s+)?\*\*(.+?)\*\*/.exec(line);
    if (!m || /^\s*\|/.test(line) || !cites.names.has(norm(m[2])) || inside(at)) return;
    let end = at + 1;
    // Its continuation: the non-blank lines indented deeper than it.
    while (end < lines.length && lines[end].trim() && /^\s*/.exec(lines[end])![0].length > m[1].length) end++;
    picked.push({
      at,
      range: [at, end],
      label: `_${m[2].replace(/[:.]$/, "")}_`,
      text: block(lines, at, end),
    });
  });

  // The user stories it names.
  const us = hs.find((o) => o.level === 2 && norm(o.text) === "user stories");
  if (us && cites.stories.length && !inside(us.at)) {
    const end = sectionEnd(lines, hs, us);
    const rows: string[] = [];
    for (let i = us.at + 1; i < end; i++) {
      const m = /^(\d+)\.\s/.exec(lines[i]);
      if (m && cites.stories.includes(Number(m[1]))) rows.push(lines[i]);
    }
    if (rows.length)
      picked.push({ at: us.at, label: `user stories ${cites.stories.join(", ")}`, text: rows.join("\n") });
  }

  return picked
    .filter((p) => p.label)
    .sort((a, b) => a.at - b.at)
    .map(({ label, text }) => ({ label, text: squeezeTables(text) }));
}

/** The blocks slice.sh embeds, or null when the plan has no such slice. */
export function sliceBrief({
  planText,
  prdText,
  n,
  topic,
}: {
  planText: string;
  prdText: string;
  n: number | string;
  topic: string;
}) {
  const s = sliceSection(planText, n);
  if (!s) return null;
  const plan = `plans/${topic}-plan.md`;
  const out: string[] = [];
  const add = (label: string, text: string) => out.push(`----- ${label}\n${text}`);
  if (s.wave) add(`${plan}: ${s.wave.name}, its intro`, s.wave.intro);
  if (s.architecture) add(`${plan}: _Architectural decisions_`, s.architecture);
  for (const r of s.rules) add(`${plan}: _${r.name}_`, r.text);
  add(`${plan}: slice ${n}'s section`, s.text);
  if (prdText) {
    // The section's citations, plus the names the architecture cites for every slice.
    const cites = citations(s.text);
    for (const name of citations(s.architecture ?? "").names) cites.names.add(name);
    for (const p of citedParts(prdText, cites)) add(`plans/${topic}-prd.md: ${p.label}`, p.text);
  }
  out.push("----- end");
  return `${out.join("\n\n")}\n`;
}

function main(argv: string[]) {
  const args = [...argv];
  let prd: string | null = null;
  const pi = args.indexOf("--prd");
  if (pi >= 0) {
    prd = args[pi + 1];
    args.splice(pi, 2);
  }
  const ci = args.indexOf("--commit");
  if (ci >= 0) args.splice(ci, 1);
  let briefOut = "";
  const bi = args.indexOf("--brief-out");
  if (bi >= 0) {
    briefOut = args[bi + 1] ?? "";
    args.splice(bi, 2);
  }
  let topicJson = "";
  const ti = args.indexOf("--topic-items");
  if (ti >= 0) {
    topicJson = args[ti + 1] ?? "";
    args.splice(ti, 2);
  }
  let failed = "";
  const fi = args.indexOf("--topic-items-error");
  if (fi >= 0) {
    failed = args[fi + 1] || "backlog list failed";
    args.splice(fi, 2);
  }
  const [n, topic] = args;
  if (!n || !/^\d+$/.test(n) || !topic) {
    process.stderr.write(
      "usage: slice-brief.ts <n> <topic> [--prd <file> | --commit [--brief-out <file>] [--topic-items <json> | --topic-items-error <cause>]]  (the plan on stdin)\n",
    );
    return 2;
  }
  const planText = readFileSync(0, "utf8");
  const briefOf = () => {
    let prdText = "";
    if (prd) {
      try {
        prdText = readFileSync(prd, "utf8");
      } catch {
        prdText = "";
      }
    }
    return sliceBrief({ planText, prdText, n, topic });
  };
  if (ci >= 0) {
    // A brief that fails costs only itself, never the commit tail: the agent reads the files.
    if (briefOut) {
      try {
        writeFileSync(briefOut, briefOf() ?? "");
      } catch {
        // fallback: the file stays empty and the agent reads the plan and PRD itself
      }
    }
    const topic = topicRows(topicJson, (cause) => {
      process.stderr.write(`slice-brief: no backlog items for the commit tail: ${cause}\n`);
      failed ||= `the list ${cause}`;
    });
    const ids = topic.map((t) => t.id);
    const items = commitItems(planText, n, undefined, ids, notedItems(topicJson, n), topicAll(topicJson));
    const section = sliceSection(planText, n)?.text ?? "";
    process.stdout.write(`${commitTail(n, items, topic, failed, section)}\n`);
    return 0;
  }
  const brief = briefOf();
  if (!brief) return 1;
  process.stdout.write(brief);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
