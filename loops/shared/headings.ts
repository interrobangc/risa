// A Markdown doc's headings: which lines are one, a section by its heading, and a project's
// additions merged into a generic doc by them.
type Heading = { level: number; text: string };
type Part = { heading?: string; lines: string[] };

/**
 * A fence reader (RISA-2945): each call takes the next line and says whether it's fenced (an
 * opener, inside, or the closer). A fence opens on 3+ backticks or tildes and closes only on the
 * same character, at least as long, with nothing after; backticks with another after them on
 * their line are inline code, not an opener.
 */
export function fenceReader() {
  let fence: string | undefined;
  return (l: string) => {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(l);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = undefined;
      return true;
    }
    const open = /^ {0,3}(`{3,}(?!.*`)|~{3,})/.exec(l);
    if (open) fence = open[1];
    return Boolean(open);
  };
}

/**
 * Each line's ATX heading (level and text), or undefined for a line that is none:
 * fenced lines never are (fenceReader); a heading's closing #s don't count.
 */
export function headingsOf(lines: string[]): (Heading | undefined)[] {
  const fenced = fenceReader();
  return lines.map((l) => {
    if (fenced(l)) return undefined;
    const m = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*$/.exec(l);
    if (!m) return undefined;
    const text = (m[2] ?? "").replace(/(^|\s+)#+$/, "").trim();
    return { level: m[1].length, text };
  });
}

/**
 * A doc cut at its # and ## headings: the part before the first, then one part
 * per heading, each with its ## heading's text (none for a # part or the first).
 */
export const partsOf = (markdown: string) => {
  const lines = markdown.split("\n");
  const heads = headingsOf(lines);
  const parts: Part[] = [{ lines: [] }];
  lines.forEach((l, i) => {
    const h = heads[i];
    if (h && h.level <= 2) parts.push({ heading: h.level === 2 ? h.text : undefined, lines: [] });
    parts[parts.length - 1].lines.push(l);
  });
  return parts;
};

/**
 * The generic doc with the additions merged in: an additions ## section whose
 * heading is one of the generic doc's ## headings has its body put at the end of
 * that section; the rest (the part before any heading, the sections matching
 * none) follow the generic doc's last line, in their order.
 */
export function mergeAdditions(generic: string, additions: string) {
  const target = partsOf(generic);
  const byHeading = new Map();
  for (const p of target)
    if (p.heading !== undefined && !byHeading.has(p.heading)) byHeading.set(p.heading, p);
  const rest: string[][] = [];
  let merged = false;
  for (const part of partsOf(additions)) {
    const into = part.heading === undefined ? undefined : byHeading.get(part.heading);
    if (!into) {
      rest.push(part.lines);
      continue;
    }
    merged = true;
    const body = part.lines
      .slice(1)
      .join("\n")
      .replace(/^\s*\n/, "")
      .replace(/\s*$/, "");
    if (!body) continue;
    const text = into.lines.join("\n");
    const end = text.replace(/\n*$/, "");
    into.lines = `${end}\n\n${body}${text.slice(end.length)}`.split("\n");
  }
  const out = target
    .map((p) => p.lines)
    .flat()
    .join("\n");
  if (!merged) return `${generic.replace(/\n*$/, "\n")}\n${additions}`;
  const left = rest
    .flat()
    .join("\n")
    .replace(/^\s*\n/, "");
  return left.trim() ? `${out.replace(/\n*$/, "\n")}\n${left.replace(/\n*$/, "\n")}` : out;
}

/** The doc without its ## sections of NAMES: every other part as it stands, in order. */
export const withoutSections = (markdown: string, names: readonly string[]) =>
  partsOf(markdown)
    .filter((p) => p.heading === undefined || !names.includes(p.heading))
    .flatMap((p) => p.lines)
    .join("\n");

/**
 * The heading's text in a Markdown doc (ATX headings outside code fences), or
 * undefined when it has none. A fence closes only on its own marker (the same
 * character, at least as long, nothing after it); a heading's closing #s don't
 * count. The first heading with the text wins, at any level, and its section
 * runs to the next heading at that level or above.
 * `heading` is the heading's text, without its #s.
 */
export function sectionOf(markdown: string, heading: string) {
  const lines = markdown.split("\n");
  const heads = headingsOf(lines);
  const start = heads.findIndex((h) => h?.text === heading.trim());
  if (start < 0) return undefined;
  const level = heads[start]!.level;
  const end = heads.findIndex((h, i) => i > start && h !== undefined && h.level <= level);
  return lines
    .slice(start, end < 0 ? undefined : end)
    .join("\n")
    .replace(/\n*$/, "\n");
}
