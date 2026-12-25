// A shell command's text read piece by piece, as the shell quotes it: what only-waits.ts asks to tell a wait from
// work (RISA-5359 to RISA-5362). A quote inside a `$(…)` inside a quoted word opens a word of its own, which no flat
// pattern follows. Pure. What it can't read stays as it stands, and a substitution among it counts as work.

/** What runs a command as the shell expands a text: `$(…)` or backquotes. */
export const SUBSTITUTES = /\$\(|`/;

/** How deep texts may nest: past it one is unreadable, so work, and no text overflows the stack. */
const DEEPEST = 50;

/** The end of the comment that starts at AT in TEXT, its line's, or -1: none does. */
function commentEnd(text: string, at: number): number {
  if (text[at] !== "#" || (at > 0 && !/[\s;&|()]/.test(text[at - 1]))) return -1;
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end;
}

/**
 * The end of what opens at AT in TEXT (an escape, a quoted word, backquotes, `$(…)` or `(…)`), or -1: never closed,
 * or nested past DEEPEST.
 */
function closeOf(text: string, at: number, depth = 0): number {
  if (depth > DEEPEST) return -1;
  const c = text[at];
  if (c === "\\") return at + 1 < text.length ? at + 2 : -1;
  if (c === "'") return text.indexOf("'", at + 1) + 1 || -1;
  const close = c === '"' || c === "`" ? c : ")";
  // What opens a text of its own inside this one: in a quoted word a `'` or a `(` is only a character.
  const opens = c === '"' ? /^(?:\\|`|\$\()/ : c === "`" ? /^\\/ : /^(?:["'\\`(]|\$\()/;
  let i = at + (c === "$" ? 2 : 1);
  while (i < text.length) {
    if (text[i] === close) return i + 1;
    const comment = close === ")" ? commentEnd(text, i) : -1;
    if (comment >= 0) {
      i = comment;
      continue;
    }
    if (!opens.test(text.slice(i, i + 2))) i++;
    else if ((i = closeOf(text, i, depth + 1)) < 0) return -1;
  }
  return -1;
}

/** TEXT in pieces, its comments left out: a quoted word, an escape, a substitution or any other single character. */
function piecesOf(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length;) {
    const comment = commentEnd(text, i);
    if (comment < 0) {
      const end = /^(?:["'\\`]|\$\()/.test(text.slice(i, i + 2)) ? closeOf(text, i) : -1;
      out.push(text.slice(i, end < 0 ? i + 1 : end));
      i += out[out.length - 1].length;
    } else i = comment;
  }
  return out;
}

/** Whether PIECE, a whole substitution, is over at once: shell arithmetic, or a file, the date or a temp name read. */
function atOnce(piece: string): boolean {
  // A sum's two brackets close together: `$((a); (b))` is commands.
  if (piece.startsWith("$((") && closeOf(piece, 2) === piece.length - 1) return !expands(piece.slice(3, -2));
  if (!piece.startsWith("$(")) return false;
  return /^(?:<|(?:cat|date|mktemp)\b)[^;&|()`\n]*$/.test(plainWords(piece.slice(2, -1)).trim());
}

/** Whether the shell runs a command that can take its time as it expands TEXT; an escaped one is only text. */
export function expands(text: string): boolean {
  for (let i = 0; i < text.length;) {
    const opens = SUBSTITUTES.test(text[i] === "$" ? text.slice(i, i + 2) : text[i]);
    if (!opens) {
      i += text[i] === "\\" ? 2 : 1;
      continue;
    }
    const end = closeOf(text, i);
    if (end < 0 || !atOnce(text.slice(i, end))) return true;
    i = end;
  }
  return false;
}

/** TEXT without its comments. A `#` inside a quoted word is none. */
export const withoutComments = (text: string): string => piecesOf(text).join("");

/** PIECE as a plain character or word, or `$(:)` when expanding it runs a command. */
const plainPiece = (piece: string): string =>
  piece.length === 1 ? piece : /^["$`]/.test(piece) && expands(piece) ? "$(:)" : "word";

/** TEXT with each quoted word, escape and substitution a plain word, or `$(:)` when expanding it runs a command. */
export const plainWords = (text: string): string => piecesOf(text).map(plainPiece).join("");

/** One command of a text: as it stands, with its words plain (plainWords), and whether a pipe feeds it. */
export type ShellCommand = { raw: string; plain: string; piped: boolean };

/**
 * The commands of TEXT, in order: what `;`, a new line, `&&`, `||`, a pipe, a lone `&` and brackets keep apart, so a
 * group's and a process substitution's (`<(…)`) are its own too. A redirect's `&` or `|` (`2>&1`, `&>`, `>|`) parts none.
 */
export function commandsIn(text: string): ShellCommand[] {
  const pieces = piecesOf(text);
  const out: ShellCommand[] = [{ raw: "", plain: "", piped: false }];
  pieces.forEach((p, i) => {
    const [last, next] = [pieces[i - 1] ?? "", pieces[i + 1] ?? ""];
    const redirects = (p === "&" && (/^[<>]$/.test(last) || next === ">")) || (p === "|" && last === ">");
    if (/^[;\n&|()]$/.test(p) && !redirects) {
      const pipe = (p === "|" && last !== "|" && next !== "|") || (p === "&" && last === "|");
      // What a pipe feeds is still fed after `(`: `| (cat)`.
      const fed = p === "(" && out[out.length - 1].piped && !out[out.length - 1].plain.trim();
      out.push({ raw: "", plain: "", piped: pipe || fed });
    } else {
      const command = out[out.length - 1];
      command.raw += p;
      command.plain += plainPiece(p);
    }
  });
  return out.filter((c) => c.plain.trim());
}

/** What the shell makes of WORD's quotes and escapes: the text its command gets. */
export const unquote = (word: string): string =>
  piecesOf(word)
    .map((p) => {
      if (p.length === 1) return p;
      if (p.startsWith("'")) return p.slice(1, -1);
      if (p.startsWith('"')) return p.slice(1, -1).replace(/\\(["\\$`])/g, "$1");
      return p.startsWith("\\") ? p.slice(1) : p;
    })
    .join("");

/** The words of a command's RAW text, each as it stands, its quotes and all. */
export function wordsOf(raw: string): string[] {
  const out = [""];
  for (const p of piecesOf(raw))
    if (/^\s$/.test(p)) out.push("");
    else out[out.length - 1] += p;
  return out.filter(Boolean);
}
