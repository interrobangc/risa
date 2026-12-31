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
/** A loop over a list written on its own line. */
const INLINE = /^\s*(?:for \(.* of |(?=\[.*\]\.(?:forEach|map|flatMap)\())(?=.*\[)/;
/** A table wrapped once more: a comment and brackets alone. */
const WRAP = /^\s*(?:\/\*.*\*\/\s*)?[[({]+$/;
/** A key that opens a list of its own. */
const KEYED = /^\s*[\w$"'-]+: (?:\/\*.*\*\/ )?[[({]+$/;
/** A row of a tagged template's table: its values, where its heading has names. */
const TAGGED = /^\s*\$\{/;
const MAX_ROW = 160;

const indentOf = (text: string): number => text.length - text.trimStart().length;
const short = (text: string): string => {
  const row = text.trim().replace(/\s*\n\s*/g, " ");
  return row.length > MAX_ROW ? `${row.slice(0, MAX_ROW)}…` : row;
};

/** Past the string that opens at AT in TEXT, or that quote alone where none closes it; a template may never close. */
function pastString(text: string, at: number): number {
  const quote = text[at];
  let i = at + 1;
  while (i < text.length && text[i] !== quote) {
    if (text[i] === "\\") i += 2;
    else if (quote === "`" && text.startsWith("${", i)) i = pastBrackets(text, i + 1);
    else if (quote !== "`" && text[i] === "\n") return at + 1;
    else i += 1;
  }
  return i + 1;
}

/** A regex literal, on one line; and what may stand before one, where a division can't. */
const REGEX = /\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/y;
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{};+~>]|\breturn)\s*$/;

/** Past the string, comment or regex that opens at AT in TEXT; AT where none does. */
function pastToken(text: string, at: number): number {
  const c = text[at] as string;
  if (`"'\``.includes(c)) return pastString(text, at);
  if (c !== "/") return at;
  const end = text.startsWith("//", at) ? "\n" : text.startsWith("/*", at) ? "*/" : null;
  if (end) {
    const found = text.indexOf(end, at + 2);
    return found < 0 ? text.length : found + (end === "\n" ? 0 : end.length);
  }
  REGEX.lastIndex = at;
  const regex = REGEX.exec(text);
  return regex && BEFORE_REGEX.test(text.slice(Math.max(0, at - 40), at)) ? at + regex[0].length : at;
}

/** Past the bracket that opens at AT in TEXT, strings, comments and regexes in it skipped. */
function pastBrackets(text: string, at: number): number {
  let depth = 0;
  let i = at;
  while (i < text.length) {
    const past = pastToken(text, i);
    if (past > i) {
      i = past;
      continue;
    }
    if ("([{".includes(text[i] as string)) depth += 1;
    else if (")]}".includes(text[i] as string)) depth -= 1;
    i += 1;
    if (depth === 0) return i;
  }
  return i;
}

/** TEXT's parts between the commas no bracket, string or comment holds, comments dropped; none is empty. */
function partsOf(text: string): string[] {
  const out = [""];
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    const comment = /^\/[/*]/.test(text.slice(i, i + 2));
    const past = "([{".includes(c) ? pastBrackets(text, i) : Math.max(pastToken(text, i), i + 1);
    if (c === ",") out.push("");
    else if (!comment) out[out.length - 1] += text.slice(i, past);
    i = past;
  }
  return out.map((part) => part.trim()).filter(Boolean);
}

/** The rows of the first list or object TEXT holds, and of each list joined to it. */
function listIn(text: string): string[] {
  let i = 0;
  while (i < text.length && !"[{".includes(text[i] as string)) i = Math.max(pastToken(text, i), i + 1);
  if (i >= text.length) return [];
  const end = pastBrackets(text, i);
  const rest = text.slice(end);
  const joined = /^\)*\.concat\(/.exec(rest);
  return [...partsOf(text.slice(i + 1, end - 1)), ...(joined ? listIn(rest.slice(joined[0].length)) : [])];
}

/** ROW without what only lays it out: space, comments and last commas outside its strings. */
function bare(row: string): string {
  let out = "";
  let i = 0;
  while (i < row.length) {
    const past = pastToken(row, i);
    if (past === i) {
      const c = row[i] as string;
      if (")]}".includes(c)) out = out.replace(/,$/, "");
      if (!/\s/.test(c)) out += c;
      i += 1;
      continue;
    }
    if (!/^\/[/*]/.test(row.slice(i, i + 2))) out += row.slice(i, past);
    i = past;
  }
  return out;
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
    // A line that closes one and goes on (`])("title", …`, `]) {`, a template's `(…`) is still that one's.
    open.push(closed >= 0 && /^\s*(?:[\])}]|`\()/.test(line) ? closed : i);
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

/** A function by its declaration: the line LINE of SIDE that opens it. */
type Opened = { side: Side; line: number };

/** What a table's row makes cases of: a case, or a suite and all in it (`title` null). */
type Fed = Case | { title: null; suite: string; round: Opened[] };
const isLoop = (text: string): boolean => LOOP.test(text) || /\.(?:forEach|map|flatMap)\(.*=> /.test(text);

/** What a table that opens on line AT of SIDE feeds: the case or suite on it, or each case in the loop. */
function fedBy(side: Side, at: number): Fed[] {
  const { text } = side.lines[at] as Line;
  const own = side.cases.find((c) => c.at === at);
  if (own) return own.tables.length || isLoop(text) ? [own] : [];
  const suite = side.callOn(at, SUITE);
  if (suite?.tables.length || (suite && isLoop(text)))
    return [
      {
        title: null,
        suite: [side.suiteOf(at), suite.title].filter(Boolean).join(" > "),
        round: functionsRound(side, at),
      },
    ];
  if (!LOOP.test(text) && !/\.(?:forEach|map|flatMap)\(.*[({]$/.test(text)) return [];
  return side.cases.filter((c) => side.above(c.at).includes(at));
}

/** Whether line AT of SIDE stands in a case's body, where a table is data and makes no case. */
const inCase = (side: Side, at: number): boolean =>
  side.above(at).some((p) => side.cases.some((c) => c.at === p && at > c.titleAt));

/**
 * All that the table NAME feeds, by the places FILE's sides show it used, through the tables that take it in too
 * (SEEN: those asked already): none where those make no case, "maybe" where no use is shown.
 */
function feeds(sides: Side[], name: string, seen = new Set<string>()): Fed[] | "maybe" {
  const word = new RegExp(`\\b${name}\\b`);
  const all = new Set<Fed>();
  seen.add(name);
  let used = false;
  for (const side of sides)
    for (const [i, { text }] of side.lines.entries()) {
      if (!word.test(text) || NAMED.exec(text)?.[1] === name || /^\s*(?:\/\/|\*|\/\*)/.test(text)) continue;
      used = true;
      if (inCase(side, i)) continue;
      // The loop or call it stands on, or in as an argument on its own line; else the table that takes it in.
      for (const at of [i, ...side.above(i)]) {
        const fed = fedBy(side, at).filter(
          (f) => at === i || f.title === null || ("tables" in f && f.tables.some((t) => word.test(t))),
        );
        for (const f of fed) all.add(f);
        if (fed.length) break;
        const into = NAMED.exec((side.lines[at] as Line).text)?.[1];
        if (!into || seen.has(into)) continue;
        const through = feeds(sides, into, seen);
        if (through !== "maybe") for (const f of through) all.add(f);
      }
    }
  return used ? [...all] : "maybe";
}

/** A function alone on its line, as an argument is. */
const CALLBACK = /^\s*(?:async )?(?:\(.*\)|\w+) => \{$|^\s*(?:async )?function\b.*\{$/;

/** The functions line AT of SIDE stands in, the nearest first; a suite's callback is none. */
const functionsRound = (side: Side, at: number): Opened[] =>
  side.above(at).flatMap((p) => {
    const { text } = side.lines[p] as Line;
    const up = side.parents[p] ?? -1;
    // Where the suite's line opens its body, the function is one declared in it.
    const argument = up >= 0 && side.callOn(up, SUITE) && !/\{$/.test((side.lines[up] as Line).text);
    if (argument && CALLBACK.test(text)) return [];
    const opens =
      /(?:=>|\)) \{$/.test(text) && !LOOP.test(text) && !SUITE.test(text) && !side.callOn(p, SUITE);
    return opens ? [{ side, line: p }] : [];
  });

/** Whether FED is made in the function HOME opens, a table's own: elsewhere the table is that function's data, whatever its name. */
const madeIn = (fed: Fed, home: Opened): boolean =>
  "at" in fed
    ? home.side.cases.includes(fed) && functionsRound(home.side, fed.at).some((f) => f.line === home.line)
    : fed.round.some((f) => f.side === home.side && f.line === home.line);

/** Whether TEXT, a line, starts a table's row, not its end, a comment or a line of code. */
const isRow = (text: string): boolean =>
  /^\s*(?:[[{"'`(\d-]|\.\.\.|[\w$.]+(?:\(.*\))?,?$|[\w$"'-]+: |new |\/(?![/*]))/.test(text) &&
  !/^\s*[\])}]/.test(text);

type Row = { at: number; text: string; fed: Fed | null; changed: boolean };
/** What stands on a table's line: its rows' texts, or the last line of the rows that start there. */
type Listed = { fed: Fed[] | "maybe"; rows?: string[]; end?: number };

/** The last line of the row that starts on line AT of SIDE: what is indented under it, and what closes it. */
function endOf(side: Side, at: number): number {
  const line = (i: number): string => side.lines[i]?.text ?? "";
  const indent = indentOf(line(at));
  let end = at;
  while (end + 1 < side.lines.length && (!line(end + 1).trim() || indentOf(line(end + 1)) > indent)) end += 1;
  return end > at && indentOf(line(end + 1)) === indent && /^\s*[\])}]/.test(line(end + 1)) ? end + 1 : end;
}

/** Every row of the tables SIDE shows, whole, once for each case or suite it feeds (null: the diff doesn't show). */
function rowsOf(side: Side, sides: Side[]): Row[] {
  const known = new Map<string, Fed[] | "maybe">();
  const fedByName = (name: string) => {
    const fed = known.get(name) ?? feeds(sides, name);
    known.set(name, fed);
    return fed;
  };
  const textAt = (i: number): string => (side.lines[i] as Line | undefined)?.text ?? "";
  /** Brackets alone, where the line above ends in its call: a table's wrapping, no row. */
  const wraps = (i: number): boolean => WRAP.test(textAt(i)) && /[(=]$/.test(textAt(side.parents[i] ?? -1));
  const listed = (i: number): Listed | null => {
    const text = textAt(i);
    // A whole table on one line: a case's or suite's own, a named one, or its loop's.
    const call = side.cases.find((c) => c.at === i) ?? side.callOn(i, SUITE);
    const own = call?.tables.filter((t) => !t.includes("\n")).flatMap(listIn) ?? [];
    if (own.length) return { fed: fedBy(side, i), rows: own };
    const named = NAMED.exec(text);
    if (named && /[[{].*[\]}]\)?;$/.test(text))
      return { fed: fedByName(named[1] as string), rows: listIn(text.slice(named[0].length)) };
    const inline = INLINE.exec(text);
    if (inline) return { fed: fedBy(side, i), rows: listIn(text.slice(inline[0].length)) };
    let opener = side.parents[i] ?? -1;
    const tagged = TAGGED.test(text);
    if (!(tagged || isRow(text)) || wraps(i)) return null;
    // Only the diff's own few lines, and none encloses this one: it may be a row.
    if (opener < 0) return indentOf(text) > 0 && (tagged ? /\}$/ : /,$/).test(text) ? { fed: "maybe" } : null;
    // A key's own list in a table of tables.
    if (KEYED.test(textAt(opener)) && /^\s*[[{]/.test(text)) opener = side.parents[opener] ?? -1;
    while (opener >= 0 && wraps(opener)) opener = side.parents[opener] ?? -1;
    const head = textAt(opener);
    if (tagged) {
      const call = side.cases.find((c) => c.at === opener) ?? side.callOn(opener, SUITE);
      const table = call?.tables.some((t) => t.startsWith("`") && t.includes(text.trim()));
      return table ? { fed: fedBy(side, opener), end: endOf(side, i) } : null;
    }
    if (!/[[({=]$/.test(head)) return null;
    // Such a list's rows are told one by one, so its key is told alone.
    const end = KEYED.test(text) && /^\s*[[{]/.test(textAt(i + 1)) ? i : endOf(side, i);
    const name = NAMED.exec(head)?.[1];
    if (name && !/=> \{$|\bfunction\b/.test(head)) return { fed: fedByName(name), end };
    const over = side.cases.find((c) => c.at === opener) ?? side.callOn(opener, SUITE);
    if (over?.tables.some((t) => t.includes(text.trim())) || LOOP.test(head))
      return { fed: fedBy(side, opener), end };
    return null;
  };
  return side.lines.flatMap((line, i) => {
    if (!line.text.trim() || inCase(side, i)) return [];
    const row = listed(i);
    // In a function, only the rows of what that function makes: a helper's list is data.
    const [home] = functionsRound(side, i);
    if (row && home) row.fed = row.fed === "maybe" ? [] : row.fed.filter((fed) => madeIn(fed, home));
    if (!row?.fed.length) return [];
    const lines = side.lines.slice(i, (row.end ?? i) + 1);
    const rows = row.rows ?? partsOf(lines.map((l) => l.text).join("\n"));
    const changed = lines.some((l) => l.changed);
    return (row.fed === "maybe" ? [null] : row.fed).flatMap((fed) =>
      rows.map((text) => ({ at: i, text, fed, changed })),
    );
  });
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
 * file and suite was moved, one removed for one added; a retitled one is new. A row is told by its own text and by
 * the case it feeds: one the old side has for that case is no new one, wherever it stood.
 */
export function addedCases(diff: string): AddedCase[] {
  const out: AddedCase[] = [];
  for (const [file, hunks] of hunksOf(diff)) {
    const now = hunks.map((h) => sideOf(h.now));
    const was = hunks.map((h) => sideOf(h.was));
    const key = (c: Fed) => `${c.suite}\0${c.title}`;
    // A row is one by its words and what it feeds, however it is laid out.
    const rowKey = (r: Row) => `${r.fed && key(r.fed)}\0${bare(r.text)}`;
    const removed = was.flatMap((s) => s.cases.filter((c) => c.changed && c.title !== null));
    const left = countOf(removed.map(key));
    const fresh = new Set<Case>();
    for (const c of now.flatMap((s) => s.cases)) if (c.changed && !take(left, key(c))) fresh.add(c);
    const old = countOf(was.flatMap((s) => rowsOf(s, was).map(rowKey)));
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
      }
      for (const row of rowsOf(side, now)) {
        const { at, fed, text } = row;
        // One the old side has, for the same case; and a new case is listed once, by its title.
        if (take(old, rowKey(row)) || (fed && "at" in fed && fresh.has(fed))) continue;
        if (!fed && !row.changed) continue;
        found.push({
          at,
          case: {
            file,
            suite: fed?.suite ?? side.suiteOf(at),
            title: fed?.title ?? "",
            row: short(text),
            ...(fed ? {} : { maybe: true }),
          },
        });
      }
      out.push(...found.sort((a, b) => a.at - b.at).map((f) => f.case));
    }
  }
  return out;
}
