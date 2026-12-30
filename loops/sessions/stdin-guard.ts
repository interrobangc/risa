// stdin-guard.ts: the Bash commands a recorded session may not run because they wait on
// stdin (RISA-3452). A Bash tool call's stdin is never closed, so `cat >> /dev/null` with no
// file waits forever: one held a plans save and its landing for 31 minutes. Refused: a
// stage whose command is `cat` or `tee` (after wrappers like `sudo`) with no stdin of its
// own: not fed by a pipe (not a pipeline's first stage), no `<` file, heredoc or herestring,
// and, for `cat`, a file operand and none naming stdin (`-`, `/dev/stdin`); `tee` reads stdin
// whatever its operands. `--help` and `--version` read nothing; a `<&0` dup is no stdin.
// Heredoc bodies and quoted text are data (kill-guard.ts's parser); substitutions, groups
// and `sh -c` text are read as commands of their own, fed when the stage holding them is
// (`printf x | (cat)`, `(cat) < /dev/null`); a substitution only by a pipe or its caller, as
// it runs before its stage's redirects (`echo "$(cat)" < f` hangs); an output process
// substitution, `>(tee x)`, always (it reads a pipe). A `{ …; }` group reads as `( …; )` and each redirect
// joined to the command word or another redirect (`cat>out</dev/null`) as one apart from it (RISA-3764). The context hook (context-hook.ts)
// runs it as its own process on each PreToolUse Bash call and denies what it refuses: no
// module a project runs from node_modules may reach a .ts file.
//
//   node stdin-guard.ts        the refusal for the command on stdin, or nothing

import { readFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";
import { base, commandWords, parse, shellText } from "./kill-guard.ts";
import type { Stage } from "./kill-guard.ts";
import { closeParen, closeTick, heredocEnd, heredocWord } from "../shared/shell-text.ts";

/** The commands that read stdin when nothing else feeds them. */
const READERS = new Set(["cat", "tee"]);
/** A redirect word: its file descriptor, its operator and the target joined to it, if any. */
const REDIRECT = /^(\d*|&)(<<<|<>|<&|<|>>|>\||>&|&>>|&>|>)(.*)$/s;

/** Operands naming stdin itself, for `cat`. */
const STDIN_FILES = new Set(["-", "/dev/stdin", "/dev/fd/0"]);
/** Words after which a `{` still opens a command. */
const OPENERS = new Set(["{", "!", "then", "do", "else", "elif", "if", "while", "until", "time"]);

/** A word's pieces at each redirect operator joined into it (`cat>out</dev/null` gives `cat`,
 * `>out`, `</dev/null`), cut only at CUTS, the operators parse met unquoted (`cat>"out<in"` gives
 * `cat`, `>out<in`; RISA-3772); a digit piece before one is its file descriptor (`2>&1` stays whole). */
function redirectPieces(word: string, cuts: number[]): string[] {
  const pieces: string[] = [];
  let begin = 0;
  for (const i of cuts) {
    if (i < 1 || "<>&".includes(word[i - 1])) continue;
    pieces.push(word.slice(begin, i));
    begin = i;
  }
  pieces.push(word.slice(begin));
  const out: string[] = [];
  for (const piece of pieces) {
    const prev = out.at(-1);
    if (prev !== undefined && /^\d+$/.test(prev) && REDIRECT.test(piece)) out[out.length - 1] = prev + piece;
    else out.push(piece);
  }
  return out;
}

/** STAGE's words with each redirect joined to its leading word or to a redirect word split off
 * (`cat>>/dev/null` reads as `cat >>/dev/null`, `>out</dev/null` as `>out </dev/null`; RISA-3764).
 * Other words stay whole, and a quoted or escaped operator is data. */
export function splitJoined(stage: Stage): string[] {
  return stage.words.flatMap((word, i) =>
    i === 0 || REDIRECT.test(word) ? redirectPieces(word, stage.cuts?.[i] ?? []) : [word],
  );
}

/** COMMAND with each `{ …; }` group outside parentheses written as `( …; )`, which parse reads
 * as a group (RISA-3764): a `{` word opening a command and the `}` word after `;`, `&` or a
 * newline that closes it; quoted text, substitutions and heredoc bodies skipped as parse does. */
function braceGroups(command: string): string {
  const pairs: [number, number][] = [];
  const open: number[] = [];
  let heredocs: { delim: string; dash: boolean }[] = [];
  let quote = false;
  let start = true;
  let after = "\n";
  let begin = -1;
  const endWord = (i: number) => {
    if (begin < 0) return;
    const word = command.slice(begin, i);
    if (start && word === "{") {
      open.push(begin);
      after = "{";
    } else if (start && word === "}" && open.length && ";&\n".includes(after)) {
      pairs.push([open.pop() ?? 0, begin]);
      start = false;
    } else if (!(start && OPENERS.has(word))) start = false;
    begin = -1;
  };
  const inWord = (i: number) => {
    if (begin < 0) begin = i;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];
    if (ch === "\\") {
      inWord(i);
      i++;
    } else if (!quote && ch === "<" && next === "<" && command[i + 2] !== "<") {
      endWord(i);
      start = false;
      const doc = heredocWord(command, i + 2);
      heredocs.push(doc);
      i = doc.end - 1;
    } else if ((ch === "$" || ch === "<" || ch === ">") && next === "(") {
      inWord(i);
      i = closeParen(command, i + 2);
    } else if (ch === "`") {
      inWord(i);
      i = closeTick(command, i + 1);
    } else if (quote) {
      if (ch === '"') quote = false;
    } else if (ch === '"') {
      inWord(i);
      quote = true;
    } else if (ch === "'") {
      inWord(i);
      const end = command.indexOf("'", i + 1);
      i = end < 0 ? command.length : end;
    } else if (ch === "(" && begin < 0) {
      i = closeParen(command, i + 1);
      start = false;
    } else if (ch === "#" && begin < 0) {
      const end = command.indexOf("\n", i);
      i = (end < 0 ? command.length : end) - 1;
    } else if (
      ch === ";" ||
      ch === "\n" ||
      ch === "|" ||
      (ch === "&" && next !== ">" && command[i - 1] !== ">" && command[i - 1] !== "<")
    ) {
      endWord(i);
      start = true;
      after = ch;
      if (ch === "\n") {
        for (const doc of heredocs) i = heredocEnd(command, i + 1, doc.delim, doc.dash);
        heredocs = [];
      }
    } else if (ch === " " || ch === "\t" || ch === "<" || ch === ">") {
      endWord(i);
      if (ch !== " " && ch !== "\t") start = false;
    } else inWord(i);
  }
  endWord(command.length);
  if (!pairs.length) return command;
  let out = command;
  for (const at of pairs.flat())
    out = `${out.slice(0, at)}${command[at] === "{" ? "(" : ")"}${out.slice(at + 1)}`;
  return out;
}

/** Whether WORDS hold a stdin redirect: a `<` file (fd 0 or none), a herestring or a dup of
 * another fd (`<&3`, or `<&-` closing it), never a dup of stdin itself (`<&0`). */
function redirectsStdin(words: string[]): boolean {
  for (let i = 0; i < words.length; i++) {
    const m = REDIRECT.exec(words[i]);
    if (!m) continue;
    const [, fd, op, joined] = m;
    const target = joined || words[i + 1] || "";
    if (op.startsWith("<") && (fd === "" || fd === "0") && !(op === "<&" && target === "0")) return true;
    if (!joined) i++;
  }
  return false;
}

/** What the words after a `cat` or `tee` (REST) ask: `--help` or `--version` (it reads nothing),
 * a file operand, and an operand naming stdin (`-`, `/dev/stdin`); words after `--` are operands. */
function operands(rest: string[]): { info: boolean; file: boolean; stdin: boolean } {
  const out = { info: false, file: false, stdin: false };
  let options = true;
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    const m = REDIRECT.exec(w);
    if (m) {
      if (!m[3]) i++;
    } else if (options && w === "--") options = false;
    else if (STDIN_FILES.has(w)) out.stdin = true;
    else if (options && (w === "--help" || w === "--version")) out.info = true;
    else if (!options || !w.startsWith("-")) out.file = true;
  }
  return out;
}

/** COMMAND's refusal; FED: whether its own stdin is fed (the stage holding it, a group,
 * substitution or `sh -c` text, is piped into or redirected), which each pipeline's first stage
 * inherits. */
function refusal(command: string, depth: number, fed: boolean): string | null {
  if (depth > 8) return null;
  for (const pipeline of parse(braceGroups(command))) {
    for (const [index, parsed] of pipeline.entries()) {
      const stage = { ...parsed, words: splitJoined(parsed) };
      const names = commandWords(stage);
      const name = names.at(-1) ?? "";
      // A substitution runs before its stage's own redirects apply: it has only the stdin
      // a pipe or the caller gives; a group or `sh -c` text has the stage's too.
      const given = index > 0 || fed;
      const stdin = given || Boolean(stage.heredoc) || redirectsStdin(stage.words);
      const ops = operands(stage.words.slice(stage.words.findIndex((w) => base(w) === name) + 1));
      if (
        !stdin &&
        READERS.has(name) &&
        !names.includes("xargs") &&
        !ops.info &&
        (name === "tee" || ops.stdin || !ops.file)
      )
        return `${name} with no file reads stdin, which a session's shell never closes, so the call waits forever: give it a file, or \`< /dev/null\``;
      const inner = shellText(parsed, names);
      for (const [at, text] of stage.subs.entries()) {
        // An output process substitution, `>( … )`, reads what its stage writes: a pipe.
        const fedSub = stage.outputs?.includes(at) || (stage.groups?.includes(at) ? stdin : given);
        const why = refusal(text, depth + 1, Boolean(fedSub));
        if (why) return why;
      }
      const why = inner === null ? null : refusal(inner, depth + 1, stdin);
      if (why) return why;
    }
  }
  return null;
}

/** Why the Bash COMMAND is refused (a stage waits on stdin), or null when it may run. */
export function stdinRefusal(command: string): string | null {
  return refusal(command, 0, false);
}

if (isMain(import.meta.url)) {
  const why = stdinRefusal(readFileSync(0, "utf8"));
  if (why) process.stdout.write(why);
}
