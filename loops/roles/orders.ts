// The user's standing orders in a preferences doc: each top-level bullet with its nested lines, and the
// mark at its end that says what carries it:
//
//   [risa: RISA-12, RISA-15]     items of Risa's own
//   [code: src/a.ts, risa:b.ts]  files of this project, or with `risa:` of Risa
//   [agents only: <why>]         nothing but the agents who read it; `risa: <why>` when it is about how
//                                Risa works
//
// Pure: whether an item or a file is there is asked of a function handed in.

/** What carries an order. */
export type Mark =
  { kind: "risa"; ids: string[] } | { kind: "code"; files: string[] } | { kind: "agents only"; why: string };

export interface Order {
  /** Its bold opening, else its first words. */
  lead: string;
  /** The whole of it, its nested lines too. */
  text: string;
  mark: Mark | null;
}

/** What a mark names: an item of Risa's, or a file, Risa's own or this project's. */
export type Carrier = { item: string } | { file: string; ofRisa: boolean };
/** Why CARRIER can't carry an order, or null when it can. */
export type Known = (carrier: Carrier) => string | null;

/** What opens a file or a why that is Risa's. */
const RISA = "risa:";
/** The three forms, as a refusal names them. */
const FORMS =
  "end it with [risa: <item id>] (Risa should do it), [code: <file>] (the code already does; [code: risa:<file>] for Risa's) or [agents only: <why>]";
/** The order a reviewer's never list is read from: its first line has to end in its date. */
const SILENCE = "**Default on silence:**";

/** The mark LINE ends in and where it opens, or null: none, or one that names nothing. */
function markAt(line: string): { mark: Mark; at: number } | null {
  const m = /^(|.*\s)\[(risa|code|agents only):(.*)\]$/.exec(line.trimEnd());
  const mark = m && markIn(m[2] ?? "", (m[3] ?? "").trim());
  return mark ? { mark, at: (m[1] ?? "").length } : null;
}

const markOf = (line: string): Mark | null => markAt(line)?.mark ?? null;

/** The mark of KIND that names INNER, or null. */
function markIn(kind: string, inner: string): Mark | null {
  // A file's name may hold brackets; one closed before the end is a mark in mid-text.
  let depth = 0;
  for (const c of inner) {
    depth += c === "[" ? 1 : c === "]" ? -1 : 0;
    if (depth < 0) return null;
  }
  if (depth) return null;
  if (kind === "agents only") {
    const why = inner.startsWith(RISA) ? inner.slice(RISA.length).trim() : inner;
    return why ? { kind: "agents only", why: inner } : null;
  }
  const names = inner.split(",").map((n) => n.trim());
  if (names.some((n) => !n || n === RISA)) return null;
  return kind === "risa" ? { kind: "risa", ids: names } : { kind: "code", files: names };
}

/** ORDER's words without its mark: what the user said. */
export function unmarked({ text, mark }: Order): string {
  if (!mark) return text;
  const lines = text.split("\n");
  const last = lines.pop() ?? "";
  const words = last.slice(0, markAt(last)?.at).trimEnd();
  return [...lines, ...(/^\s*-?$/.test(words) ? [] : [words])].join("\n");
}

/** The order that LINES are. */
function orderOf(lines: string[]): Order {
  const text = lines.join("\n").trimEnd();
  const own = (lines[0] ?? "").replace(/^- +/, "");
  const lead =
    /^\*\*(.+?)\*\*/.exec(own)?.[1]?.replace(/[:.]$/, "") ?? own.split(/\s+/).slice(0, 8).join(" ");
  return { lead, text, mark: markOf(text.split("\n").at(-1) ?? "") };
}

/** The orders of TEXT in their order: every bullet at the left edge, to the next line at the left edge. */
export function ordersIn(text: string): Order[] {
  const found: string[][] = [];
  let open: string[] | null = null;
  for (const line of text.split("\n")) {
    if (/^- +\S/.test(line)) found.push((open = [line]));
    else if (/^\S/.test(line)) open = null;
    else open?.push(line);
  }
  return found.map(orderOf);
}

/** Whether ORDER is about how Risa works, by its mark. */
export function aboutRisa({ mark }: Order): boolean {
  if (!mark) return false;
  if (mark.kind === "risa") return true;
  return mark.kind === "code" ? mark.files.some((f) => f.startsWith(RISA)) : mark.why.startsWith(RISA);
}

/** What MARK names, to be looked up. */
function carriers(mark: Mark): Carrier[] {
  if (mark.kind === "risa") return mark.ids.map((item) => ({ item }));
  if (mark.kind === "agents only") return [];
  return mark.files.map((f) =>
    f.startsWith(RISA) ? { file: f.slice(RISA.length).trim(), ofRisa: true } : { file: f, ofRisa: false },
  );
}

/**
 * What is wrong with the marks of the doc AFTER, a line each: every order with none, and, of the orders
 * that aren't word for word in the doc BEFORE (null: there was none), each whose item or file KNOWN refuses.
 */
export function markFaults(before: string | null, after: string, known: Known): string[] {
  const old = new Set(ordersIn(before ?? "").map((o) => o.text));
  return ordersIn(after).flatMap((order) => {
    const { lead, text, mark } = order;
    const [first = ""] = text.split("\n");
    if (text.includes(SILENCE) && markOf(first))
      return [
        `"${lead}": its first line has to end in its date, for the never list to be read: put the mark on a nested line of its own below it ("  - [code: <file>]")`,
      ];
    if (!mark)
      return [
        `"${lead}" doesn't say what carries it: ${FORMS}${first.includes(SILENCE) ? ', on a nested line of its own below it ("  - [code: <file>]")' : ""}`,
      ];
    if (old.has(text)) return [];
    return carriers(mark).flatMap((c) => {
      const why = known(c);
      return why === null ? [] : [`"${lead}": ${why}`];
    });
  });
}
