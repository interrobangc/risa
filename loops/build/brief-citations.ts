// The parts of a PRD that a slice's section cites, for its brief: a heading or a bold-led bullet it names in
// italics (_The skeptic store_), the user stories it names (US 1, 2 to 4), the whole _Decisions_ table
// (RISA-1342), a long one by its leads but for the rows it names, and the card, cited or not.
import { backlogIds } from "../config/config.ts";
import { cardAt } from "../planning/door.ts";
import type { Ids } from "./brief-items.ts";
import { block, headings, norm, sectionEnd, squeezeTables } from "./plan-sections.ts";

/** The user-story numbers TEXT lists: "1", "2 to 4", "1, 3 and 5". */
function storyNumbers(text: string): number[] {
  const parts = text.trim().split(/\s*(,|and|to|–|-)\s*/);
  const stories: number[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const a = Number(parts[i]);
    const sep = parts[i - 1];
    if (sep && sep !== "," && sep !== "and")
      for (let k = Number(parts[i - 2]) + 1; k <= a; k++) stories.push(k);
    else stories.push(a);
  }
  return stories;
}

/** A section's User stories line that gives numbers alone: "**User story:** 3.", "User stories: US 1, 2 to 4". */
const STORIES_LINE =
  /^\s*(?:[-*]\s+)?(?:\*\*)?user stor(?:y|ies)\s*(?:\*\*)?\s*:?\s*(?:\*\*)?\s*(?:US\s+)?(\d+(?:\s*(?:,|and|to|–|-)\s*\d+)*)\s*\.?\s*$/im;

/**
 * The backlog ids the PRD gives the user stories a slice's section names on its User stories line: each story's
 * closing parenthetical ("3. As a builder, … (TRIBBLE-337)"), each id once, in the stories' order (RISA-5204).
 */
export function storyItems(sectionText: string, prdText: string, ids: Ids): string[] {
  const line = STORIES_LINE.exec(sectionText);
  if (!line || !prdText) return [];
  const lines = prdText.split(/\r?\n/);
  const hs = headings(lines);
  const us = hs.find((o) => o.level === 2 && norm(o.text) === "user stories");
  if (!us) return [];
  const rows = lines.slice(us.at + 1, sectionEnd(lines, hs, us));
  const id = new RegExp(`\\b${ids.lookupPattern ?? ids.pattern}\\b`, "g");
  const found = storyNumbers(line[1]!).flatMap((n) => {
    const row = rows.find((l) => new RegExp(`^${n}\\.\\s`).test(l));
    return /\(([^()]*)\)\s*\.?\s*$/.exec(row ?? "")?.[1]?.match(id) ?? [];
  });
  return [...new Set(found.map((i) => (ids.normalize ? ids.normalize(i) : i)))];
}

type Part = { at: number; range?: number[]; label: string; text: string };

/**
 * What a slice's section cites: italic names, user-story numbers and backlog ids.
 * @param ids the backlog's
 *   ids (default: this repo's config); a former id (B-772 under RISA) is cited as its own (RISA-772)
 */
export function citations(sectionText: string, ids: Ids = backlogIds()) {
  const names = new Set<string>();
  for (const m of sectionText.matchAll(/(?<![\w`*])_([^_\n]+?)_(?![\w])/g)) names.add(norm(m[1]));
  const stories = new Set<number>();
  for (const m of sectionText.matchAll(/\bUS\s+(\d+(?:\s*(?:,|and|to|–|-)\s*\d+)*)/g))
    for (const n of storyNumbers(m[1]!)) stories.add(n);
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
  const card = cardAt(prdText);
  if (card) {
    const { start, end } = card;
    const text = block(lines, start + 1, end);
    if (text)
      picked.push({ at: start, range: [start, end], label: "_Card_", text: `${CARD_RULE}\n\n${text}` });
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
