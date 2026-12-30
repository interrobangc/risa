// Which test cases a diff adds (RISA-6004), for the reviewer who asks of each what only it catches: each new
// `it` or `test`, and each row added to a table or a loop that makes cases. Read from the diff's text alone,
// formatted as the repo's formatter leaves it (what encloses a line is the nearest line above with less
// indent). The more of a file the diff shows, the fewer rows are only a "maybe": it lists one too many
// rather than drop one in silence.

/** A case a diff adds; `maybe`: a row the diff doesn't show to feed a case, or a case whose title can't be read. */
export type AddedCase = {
  file: string;
  /** the describes round it, outermost first; "" when the diff shows none */
  suite: string;
  title: string;
  /** the added row's own text, under the case (`title`) it feeds */
  row?: string;
  maybe?: true;
};

type Line = { text: string; changed: boolean };
/** A case, a describe or a table's loop as one side of a hunk has it. */
type Call = { title: string | null; tables: string[]; end: number };
type Case = Call & { at: number; titleAt: number; suite: string; changed: boolean };

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const CASE = /^\s*(?:for \(.*\) |.*=> )?(it|test)(?=[.(])/;
const SUITE = /^\s*(?:for \(.*\) |.*=> )?(describe)(?=[.(])/;
/** The members a case or a suite is called through; `test.describe`, `test.step` and the like make none. */
const MEMBER =
  /^\.(each|for|skipIf|runIf|only|skip|todo|fails|concurrent|sequential|shuffle|slow|fixme)\b(?:<[^(]*>)?/;
/** A line that opens a table by a name, or by a loop. */
const NAMED = /^\s*(?:export )?(?:const|let) (\w+)\b[^=]*= /;
const LOOP = /^\s*for \(.* of /;
/** A table wrapped once more: a comment and brackets alone. */
const WRAP = /^\s*(?:\/\*.*\*\/\s*)?[[({]+$/;
const MAX_ROW = 160;

const indentOf = (text: string): number => text.length - text.trimStart().length;
const short = (text: string): string => {
  const row = text.trim();
  return row.length > MAX_ROW ? `${row.slice(0, MAX_ROW)}…` : row;
};

/** Past the string that opens at AT in TEXT; TEXT's length when it never closes. */
function pastString(text: string, at: number): number {
  const quote = text[at];
  let i = at + 1;
  while (i < text.length && text[i] !== quote) {
    if (text[i] === "\\") i += 2;
    else if (quote === "`" && text.startsWith("${", i)) i = pastBrackets(text, i + 1);
    else i += 1;
  }
  return i + 1;
}

/** Past the bracket that opens at AT in TEXT, strings and comments in it skipped. */
function pastBrackets(text: string, at: number): number {
  const after = (end: string, from: number) => {
    const found = text.indexOf(end, from);
    return found < 0 ? text.length : found + end.length;
  };
  let depth = 0;
  let i = at;
  while (i < text.length) {
    const c = text[i] as string;
    if (`"'\``.includes(c)) i = pastString(text, i);
    else if (text.startsWith("//", i)) i = after("\n", i);
    else if (text.startsWith("/*", i)) i = after("*/", i);
    else {
      if ("([{".includes(c)) depth += 1;
      else if (")]}".includes(c)) depth -= 1;
      i += 1;
      if (depth === 0) return i;
    }
  }
  return i;
}

/** The call whose name ends at AT in TEXT: its title, the text of the tables it runs over and where its title ends; null: no case's. */
function callAt(text: string, at: number): Call | null {
  const tables: string[] = [];
  let i = at;
  while (i < text.length) {
    const member = MEMBER.exec(text.slice(i, i + 200));
    if (member) {
      i += member[0].length;
      const table = member[1] === "each" || member[1] === "for";
      if (text[i] === "(" || text[i] === "`") {
        const end = text[i] === "(" ? pastBrackets(text, i) : pastString(text, i);
        // `it.only("…")` is the call itself; `it.skipIf(x)(…)` and a table's come before it.
        if (!table && !member[1]?.endsWith("If")) continue;
        if (table) tables.push(text.slice(i, end));
        i = end;
      }
    } else if (text[i] === "(") {
      const open = i;
      i += 1 + (/^\s*/.exec(text.slice(i + 1)) as RegExpExecArray)[0].length;
      if (`"'\``.includes(text[i] ?? " ")) {
        const end = pastString(text, i);
        return end <= text.length
          ? { title: text.slice(i + 1, end - 1), tables, end }
          : { title: null, tables, end: open };
      }
      const named = /^[\w.$]+(?=\s*,)/.exec(text.slice(i));
      return { title: named?.[0] ?? null, tables, end: named ? i + named[0].length : open };
    } else return null;
  }
  return { title: null, tables, end: at };
}

/** One side of a hunk: its lines, what encloses each, and its cases. */
function sideOf(lines: Line[]) {
  const text = lines.map((l) => l.text).join("\n");
  const starts: number[] = [];
  let from = 0;
  for (const l of lines) {
    starts.push(from);
    from += l.text.length + 1;
  }
  const parents: number[] = [];
  const open: number[] = [];
  lines.forEach(({ text: line }, i) => {
    if (!line.trim()) return void parents.push(open.at(-1) ?? -1);
    let closed = -1;
    while (open.length && indentOf((lines[open.at(-1) as number] as Line).text) >= indentOf(line))
      closed = open.pop() as number;
    parents.push(open.at(-1) ?? -1);
    // A line that closes one and goes on (`])("title", …`, `]) {`) is still that one's.
    open.push(closed >= 0 && /^\s*[\])}]/.test(line) ? closed : i);
  });
  const above = (i: number): number[] => {
    const out: number[] = [];
    for (let p = parents[i] ?? -1; p >= 0; p = parents[p] ?? -1) out.push(p);
    return out;
  };
  const callOn = (i: number, name: RegExp): Call | null => {
    const m = name.exec((lines[i] as Line).text);
    return m ? callAt(text, (starts[i] as number) + m[0].length) : null;
  };
  const suiteOf = (i: number): string =>
    above(i)
      .flatMap((p) => callOn(p, SUITE)?.title ?? [])
      .reverse()
      .join(" > ");
  const lineAt = (pos: number): number => starts.findLastIndex((s) => s <= pos);
  const cases: Case[] = lines.flatMap((l, i) => {
    const call = callOn(i, CASE);
    if (!call) return [];
    const titleAt = lineAt(call.end);
    const changed = l.changed || (call.title !== null && lines[titleAt]?.changed === true);
    return [{ ...call, at: i, titleAt, suite: suiteOf(i), changed }];
  });
  return { lines, text, above, parents, cases, callOn, suiteOf };
}
type Side = ReturnType<typeof sideOf>;

/** The case a table that opens on line AT of SIDE feeds: itself, its suite's, or one in the loop; null: none. */
function fedBy(side: Side, at: number): Case | "suite" | null {
  const own = side.cases.find((c) => c.at === at);
  if (own) return own.tables.length ? own : null;
  if (side.callOn(at, SUITE)?.tables.length) return "suite";
  const { text } = side.lines[at] as Line;
  if (!LOOP.test(text) && !/\.(?:forEach|map|flatMap)\(.*[({]$/.test(text)) return null;
  return side.cases.find((c) => side.above(c.at).includes(at)) ?? null;
}

/** Whether line AT of SIDE stands in a case's body, where a table is data and makes no case. */
const inCase = (side: Side, at: number): boolean =>
  side.above(at).some((p) => side.cases.some((c) => c.at === p && at > c.titleAt));

/**
 * What the table NAME feeds, by the places FILE's sides show it used, through the tables that take it in too
 * (SEEN: those asked already): a case or suite, "maybe" where no use is shown, null where those shown make no case.
 */
function feeds(sides: Side[], name: string, seen: string[] = []): Case | "suite" | "maybe" | null {
  const word = new RegExp(`\\b${name}\\b`);
  let used = false;
  for (const side of sides)
    for (const [i, { text }] of side.lines.entries()) {
      if (!word.test(text) || NAMED.exec(text)?.[1] === name || /^\s*(?:\/\/|\*|\/\*)/.test(text)) continue;
      used = true;
      if (inCase(side, i)) continue;
      // The loop or call it stands on, or in as an argument on its own line; else the table that takes it in.
      for (const at of [i, ...side.above(i)]) {
        const fed = fedBy(side, at);
        const over = at === i || (typeof fed === "object" && fed?.tables.some((t) => word.test(t)));
        if (fed && (over || fed === "suite")) return fed;
        const into = NAMED.exec((side.lines[at] as Line).text)?.[1];
        if (!into || into === name || seen.includes(into)) continue;
        const through = feeds(sides, into, [...seen, name]);
        if (through && through !== "maybe") return through;
      }
    }
  return used ? null : "maybe";
}

/** Whether line AT of SIDE stands in a function's body, where a table is a helper's own. */
const inFunction = (side: Side, at: number): boolean =>
  side.above(at).some((p) => {
    const { text } = side.lines[p] as Line;
    return /(?:=>|\)) \{$/.test(text) && !LOOP.test(text) && !SUITE.test(text) && !side.callOn(p, SUITE);
  });

/** Whether TEXT, a line, starts a table's row, not its end, a comment or a line of code. */
const isRow = (text: string): boolean =>
  /^\s*(?:[[{"'`(\d-]|\.\.\.|[\w$.]+(?:\(.*\))?,?$|[\w$"'-]+: |new |\/(?![/*]))/.test(text) &&
  !/^\s*[\])}]/.test(text);

/** The rows SIDE adds to tables FILE's sides show, each with the case it feeds. */
function rowsOf(side: Side, sides: Side[], isNew: (c: Case) => boolean) {
  const out: { at: number; fed: Case | "suite" | "maybe" }[] = [];
  for (const [i, line] of side.lines.entries()) {
    if (!line.changed || inCase(side, i) || inFunction(side, i)) continue;
    const { text } = line;
    // A whole table on one line, or one that stands on its loop's.
    const named = NAMED.exec(text)?.[1];
    if (named && /[[{].*[\]}]\)?;$/.test(text)) {
      const fed = feeds(sides, named);
      if (fed) out.push({ at: i, fed });
      continue;
    }
    if (LOOP.test(text) && /\[.*\]/.test(text)) {
      const fed = fedBy(side, i);
      if (fed) out.push({ at: i, fed });
      continue;
    }
    if (!isRow(text)) continue;
    let opener = side.parents[i] ?? -1;
    const direct = (side.lines[opener] as Line | undefined)?.text ?? "";
    // Only the diff's own few lines, and none encloses this one: it may be a row.
    if (opener < 0) {
      if (indentOf(text) > 0 && /,$/.test(text)) out.push({ at: i, fed: "maybe" });
      continue;
    }
    // A key's own list in a table of tables; and brackets alone, where the line above ends in its call.
    if (/^\s*[\w$"'-]+: (?:\/\*.*\*\/ )?[[({]+$/.test(direct) && /^\s*[[{]/.test(text))
      opener = side.parents[opener] ?? -1;
    while (
      opener >= 0 &&
      WRAP.test((side.lines[opener] as Line).text) &&
      /[(=]$/.test((side.lines[side.parents[opener] ?? -1] as Line | undefined)?.text ?? "")
    )
      opener = side.parents[opener] ?? -1;
    if (opener < 0) continue;
    const head = (side.lines[opener] as Line).text;
    if (!/[[({=]$/.test(head)) continue;
    const name = NAMED.exec(head)?.[1];
    const call = side.cases.find((c) => c.at === opener) ?? side.callOn(opener, SUITE);
    let fed: Case | "suite" | "maybe" | null = null;
    if (name && !/=> \{$|\bfunction\b/.test(head)) fed = feeds(sides, name);
    else if (call?.tables.some((t) => t.includes(text.trim()))) fed = fedBy(side, opener);
    else if (LOOP.test(head)) fed = fedBy(side, opener);
    if (fed) out.push({ at: i, fed });
  }
  // A new case is listed once, by its title: not each row it came with too.
  return out.filter(({ fed }) => typeof fed === "string" || !isNew(fed));
}

/** Takes one of KEY from COUNTS; false: none is left. */
function take(counts: Map<string, number>, key: string): boolean {
  const n = counts.get(key) ?? 0;
  if (n) counts.set(key, n - 1);
  return n > 0;
}
const countOf = (keys: string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
};

/** The hunks of a diff, each side's lines apart, by file. */
function hunksOf(diff: string): Map<string, { now: Line[]; was: Line[] }[]> {
  const files = new Map<string, { now: Line[]; was: Line[] }[]>();
  let hunks: { now: Line[]; was: Line[] }[] = [];
  let [now, was] = [0, 0];
  for (const raw of diff.split("\n")) {
    const hunk = hunks.at(-1);
    if (hunk && (now > 0 || was > 0) && /^[ +-]|^$/.test(raw)) {
      const text = raw.slice(1);
      const changed = raw[0] === "+" || raw[0] === "-";
      if (raw[0] !== "-") {
        hunk.now.push({ text, changed });
        now -= 1;
      }
      if (raw[0] !== "+") {
        hunk.was.push({ text, changed });
        was -= 1;
      }
      continue;
    }
    const file = /^\+\+\+ (?:"?b\/(.+?)"?|\/dev\/null)\t?$/.exec(raw);
    if (file) {
      hunks = [];
      if (file[1] && TEST_FILE.test(file[1])) files.set(file[1], hunks);
    }
    const head = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@ ?(.*)$/.exec(raw);
    if (!head) continue;
    [was, now] = [Number(head[1] ?? 1), Number(head[2] ?? 1)];
    // Git names the hunk by the nearest unindented line above it: a suite the hunk is in.
    const round = SUITE.test(head[3] ?? "") ? [{ text: head[3] as string, changed: false }] : [];
    hunks.push({ now: [...round], was: [...round] });
  }
  return files;
}

/**
 * The cases DIFF, a git diff's text, adds to its test files. One whose title stands on a removed line of the same
 * file and suite was moved, one removed for one added; a retitled one is new. A row is told by its own text.
 */
export function addedCases(diff: string): AddedCase[] {
  const out: AddedCase[] = [];
  for (const [file, hunks] of hunksOf(diff)) {
    const now = hunks.map((h) => sideOf(h.now));
    const was = hunks.map((h) => sideOf(h.was));
    const key = (c: Case) => `${c.suite}\0${c.title}`;
    const removed = was.flatMap((s) => s.cases.filter((c) => c.changed && c.title !== null));
    const left = countOf(removed.map(key));
    const fresh = new Set<Case>();
    for (const c of now.flatMap((s) => s.cases)) if (c.changed && !take(left, key(c))) fresh.add(c);
    const tables = countOf(removed.flatMap((c) => c.tables));
    const gone = countOf(was.flatMap((s) => s.lines.filter((l) => l.changed).map((l) => l.text.trim())));
    for (const side of now) {
      const found: { at: number; case: AddedCase }[] = [];
      for (const c of side.cases) {
        const line = (side.lines[c.at] as Line).text;
        if (fresh.has(c))
          found.push({
            at: c.at,
            case: {
              file,
              suite: c.suite,
              title: c.title ?? short(line),
              ...(c.title === null ? { maybe: true } : {}),
            },
          });
        // An old case whose one-line table reads otherwise now.
        else if (c.changed && c.title !== null)
          for (const t of c.tables)
            if (!t.includes("\n") && !take(tables, t))
              found.push({ at: c.at, case: { file, suite: c.suite, title: c.title, row: short(t) } });
      }
      for (const { at, fed } of rowsOf(side, now, (c) => fresh.has(c))) {
        const { text } = side.lines[at] as Line;
        if (take(gone, text.trim())) continue;
        const known = typeof fed === "string" ? null : fed;
        found.push({
          at,
          case: {
            file,
            suite: known?.suite ?? side.suiteOf(at),
            title: known?.title ?? "",
            row: short(text),
            ...(fed === "maybe" ? { maybe: true } : {}),
          },
        });
      }
      out.push(...found.sort((a, b) => a.at - b.at).map((f) => f.case));
    }
  }
  return out;
}
