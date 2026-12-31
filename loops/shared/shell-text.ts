// Where a quoted, substituted or heredoc'd part of a shell command ends: what the guards on a session's commands
// (kill-guard.ts, stdin-guard.ts) and the check queue's judge (heavy-command.ts) share, so they agree on what is data.

/** The index of the `)` closing the `(` before START in S, or S's length (heredoc bodies skipped). */
export function closeParen(s: string, start: number): number {
  let depth = 1;
  let heredocs: { delim: string; dash: boolean }[] = [];
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\") i++;
    else if (ch === "<" && s[i + 1] === "<" && s[i + 2] !== "<") {
      const doc = heredocWord(s, i + 2);
      heredocs.push(doc);
      i = doc.end - 1;
    } else if (ch === "\n" && heredocs.length) {
      for (const doc of heredocs) i = heredocEnd(s, i + 1, doc.delim, doc.dash);
      heredocs = [];
    } else if (ch === "'") {
      const end = s.indexOf("'", i + 1);
      i = end < 0 ? s.length : end;
    } else if (ch === '"') i = closeQuote(s, i + 1);
    else if (ch === "$" && s[i + 1] === "(") i = closeParen(s, i + 2);
    else if (ch === "`") i = closeTick(s, i + 1);
    else if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return i;
  }
  return s.length;
}

/** The index of the double quote closing the one before START in S, or S's length: a `$( … )` or
 * backtick substitution inside it is skipped whole, so a paren quoted there is data. */
function closeQuote(s: string, start: number): number {
  for (let i = start; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === '"') return i;
    else if (s[i] === "$" && s[i + 1] === "(") i = closeParen(s, i + 2);
    else if (s[i] === "`") i = closeTick(s, i + 1);
  }
  return s.length;
}

/** The index of the backtick closing the one before START in S, or S's length. */
export function closeTick(s: string, start: number): number {
  for (let i = start; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === "`") return i;
  }
  return s.length;
}

/** The heredoc after the `<<` ending before START in S: its delimiter, whether `<<-` strips tabs, whether any of its word is quoted (its body is then
 * plain text, no substitution in it runs), and the index past its word. */
export function heredocWord(
  s: string,
  start: number,
): { delim: string; dash: boolean; quoted: boolean; end: number } {
  let i = start;
  const dash = s[i] === "-";
  if (dash) i++;
  while (s[i] === " " || s[i] === "\t") i++;
  let delim = "";
  for (; i < s.length && !/[\s;|&<>()]/.test(s[i]); i++) {
    const ch = s[i];
    if (ch === "\\") delim += s[++i] ?? "";
    else if (ch === "'" || ch === '"') {
      const end = s.indexOf(ch, i + 1);
      const stop = end < 0 ? s.length : end;
      delim += s.slice(i + 1, stop);
      i = stop;
    } else delim += ch;
  }
  return { delim, dash, quoted: /[\\'"]/.test(s.slice(start, i)), end: i };
}

/** The index of the newline ending the line that closes a heredoc on DELIM, its body starting at START in S, or S's length. */
export function heredocEnd(s: string, start: number, delim: string, dash: boolean): number {
  let at = start;
  while (at < s.length) {
    const nl = s.indexOf("\n", at);
    const stop = nl < 0 ? s.length : nl;
    const line = s.slice(at, stop);
    if ((dash ? line.replace(/^\t+/, "") : line) === delim) return stop;
    at = stop + 1;
  }
  return s.length;
}
