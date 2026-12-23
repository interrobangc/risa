// A Markdown plan or PRD read by its headings, and a slice's section of a plan with what every slice
// follows around it. Pure.
type Heading = { at: number; level: number; text: string };

export const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const SLICE = /^Slice\s+(\d+)\b/i;
/** A plan section every slice follows: "Rules every slice follows", "What every slice keeps". */
const RULES = /^rules\b|\bevery slice\b/i;

/** A name as cited and as headed: no backticks, case, trailing colon or stop. */
export const norm = (s: string) =>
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
export function sectionEnd(lines: string[], hs: Heading[], h: Heading) {
  const next = hs.find((o) => o.at > h.at && o.level <= h.level);
  return next ? next.at : lines.length;
}

export const block = (lines: string[], from: number, to: number) =>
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
