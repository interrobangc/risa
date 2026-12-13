// kill-guard.ts: the Bash commands a recorded session may not run because they kill by
// pattern (RISA-2850). macOS pkill reads every word after the pattern as another pattern,
// so `pkill -f "<x>" -n -U 501` matched every session on the machine. Refused: `pkill` or
// `killall` as a command word, and `kill` fed by `pgrep`, `pidof` or `ps` (through `$(…)`,
// backticks or `| xargs kill`), or by a variable or loop one of them fills in the same
// command line (`pids=$(pgrep x); kill $pids`, `for`/`while read` loops; RISA-2927). A heredoc body is data and is skipped. Plain `pgrep` and `kill <pid>` pass. The context hook
// (context.mjs runHook) runs it as its own process on each PreToolUse Bash call and denies
// what it refuses: no module a project runs from node_modules may reach a .ts file.
//
//   node kill-guard.ts        the refusal for the command on stdin, or nothing

import { readFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";

/** One command of a pipeline: its words (a substitution leaves a placeholder) and the inner text of each substitution or group in it. */
export interface Stage {
  words: string[];
  subs: string[];
  /** Whether a heredoc (`<<`) on its stdin feeds it (stdin-guard.ts reads it; its word and body are dropped). */
  heredoc?: boolean;
  /** The indexes in subs of its `>( … )` process substitutions, whose command reads what the stage writes (stdin-guard.ts reads it). */
  outputs?: number[];
  /** The indexes in subs of its `( … )` groups, the rest being substitutions (stdin-guard.ts reads it). */
  groups?: number[];
  /** Parallel to words: the offsets in each word of each `<`, `>` or `&` of `&>` met unquoted and
   * unescaped, where a joined redirect may start (stdin-guard.ts splits only there; RISA-3772). */
  cuts?: number[][];
}

/** The commands that kill by pattern, refused wherever they stand. */
const BY_PATTERN = new Set(["pkill", "killall"]);
/** The commands whose output names processes by a match. */
const FINDERS = new Set(["pgrep", "pidof", "ps"]);
/** The commands that read a finder's output into a variable or a loop's variable. */
const READERS = new Set(["read", "mapfile", "readarray", "for", "select", "done"]);
/** Shell keywords before a stage's command word (`do kill $p`, `while read p`). */
const KEYWORDS = new Set(["{", "}", "!", "do", "then", "else", "elif", "if", "while", "until"]);
/** The shells whose `-c` text is a command of its own. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
/** Words that run the command after them (their own flags skipped). */
const WRAPPERS = new Set([
  "sudo",
  "env",
  "command",
  "exec",
  "nohup",
  "time",
  "nice",
  "builtin",
  "xargs",
  "timeout",
]);
/** Flags of a wrapper that take the next word as their value. */
const VALUE_FLAGS = new Set(["-n", "-I", "-P", "-L", "-s", "-E", "-d", "-J", "-R", "-u", "-g", "-k", "-S"]);

const PLACEHOLDER = "\u0000";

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

/** The heredoc after the `<<` ending before START in S: its delimiter, whether `<<-` strips tabs, and the index past its word. */
export function heredocWord(s: string, start: number): { delim: string; dash: boolean; end: number } {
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
  return { delim, dash, end: i };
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

/** COMMAND as pipelines (each a list of stages; heredoc bodies and quoted text are data, subagent-message-guard.ts reads them too), split at `;`, `&&`, `||`, `&` and newlines. */
export function parse(command: string): Stage[][] {
  const pipelines: Stage[][] = [];
  let stages: Stage[] = [];
  let stage: Stage = { words: [], subs: [], cuts: [] };
  let word = "";
  /** The current word's unquoted operator offsets (Stage.cuts). */
  let cuts: number[] = [];
  let inWord = false;
  let quote: "" | '"' = "";
  /** The heredocs opened on this line, whose bodies (data, not commands) start after its newline. */
  let heredocs: { delim: string; dash: boolean }[] = [];
  const endWord = () => {
    if (inWord) {
      stage.words.push(word);
      (stage.cuts ??= []).push(cuts);
    }
    cuts = [];
    word = "";
    inWord = false;
  };
  const endStage = () => {
    endWord();
    if (stage.words.length || stage.subs.length) stages.push(stage);
    stage = { words: [], subs: [], cuts: [] };
  };
  const endPipeline = () => {
    endStage();
    if (stages.length) pipelines.push(stages);
    stages = [];
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];
    if (ch === "\\") {
      word += next ?? "";
      inWord = true;
      i++;
    } else if (!quote && ch === "<" && next === "<" && command[i + 2] !== "<") {
      // A digit word joined to it is its file descriptor (`3<<EOF`), not a word of the command.
      const fd = inWord && /^\d+$/.test(word) ? word : "";
      if (fd) {
        word = "";
        cuts = [];
        inWord = false;
      }
      endWord();
      const doc = heredocWord(command, i + 2);
      heredocs.push(doc);
      if (fd === "" || fd === "0") stage.heredoc = true;
      i = doc.end - 1;
    } else if ((ch === "$" || ch === "<" || ch === ">") && next === "(") {
      const end = closeParen(command, i + 2);
      if (ch === ">") (stage.outputs ??= []).push(stage.subs.length);
      stage.subs.push(command.slice(i + 2, end));
      word += PLACEHOLDER;
      inWord = true;
      i = end;
    } else if (ch === "`") {
      const end = closeTick(command, i + 1);
      stage.subs.push(command.slice(i + 1, end));
      word += PLACEHOLDER;
      inWord = true;
      i = end;
    } else if (quote) {
      if (ch === '"') quote = "";
      else word += ch;
    } else if (ch === '"') {
      quote = '"';
      inWord = true;
    } else if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      const stop = end < 0 ? command.length : end;
      word += command.slice(i + 1, stop);
      inWord = true;
      i = stop;
    } else if (ch === "(" && !inWord) {
      const end = closeParen(command, i + 1);
      (stage.groups ??= []).push(stage.subs.length);
      stage.subs.push(command.slice(i + 1, end));
      i = end;
    } else if (ch === "#" && !inWord) {
      const end = command.indexOf("\n", i);
      i = (end < 0 ? command.length : end) - 1;
    } else if (ch === "|" && next !== "|") endStage();
    else if (ch === ";" || ch === "\n" || (ch === "|" && next === "|") || (ch === "&" && next === "&")) {
      endPipeline();
      if (ch === "\n") {
        for (const doc of heredocs) i = heredocEnd(command, i + 1, doc.delim, doc.dash);
        heredocs = [];
      } else if (ch !== ";") i++;
    } else if (ch === "&" && next !== ">" && command[i - 1] !== ">" && command[i - 1] !== "<") endPipeline();
    else if (ch === " " || ch === "\t") endWord();
    else {
      if (ch === "<" || ch === ">" || (ch === "&" && next === ">")) cuts.push(word.length);
      word += ch;
      inWord = true;
    }
  }
  endPipeline();
  return pipelines;
}

export const base = (word: string) => word.slice(word.lastIndexOf("/") + 1);

/** The commands STAGE runs, outermost first: its command word, then each a wrapper runs (`sudo pkill` gives sudo, pkill). */
export function commandWords(stage: Stage): string[] {
  const out: string[] = [];
  let i = 0;
  const words = stage.words;
  while (i < words.length && (KEYWORDS.has(words[i]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))) i++;
  while (i < words.length) {
    const name = base(words[i]);
    out.push(name);
    if (!WRAPPERS.has(name)) break;
    i++;
    while (i < words.length && (words[i].startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))) {
      if (VALUE_FLAGS.has(words[i])) i++;
      i++;
    }
    if (name === "timeout" && i < words.length && /^\d/.test(words[i])) i++;
  }
  return out;
}

/** The text a shell in STAGE runs with `-c`, or null. */
export function shellText(stage: Stage, names: string[]): string | null {
  const shell = names.at(-1);
  if (!shell || !SHELLS.has(shell)) return null;
  const at = stage.words.indexOf("-c");
  return at >= 0 && at + 1 < stage.words.length ? stage.words[at + 1] : null;
}

/** Whether COMMAND runs a finder (pgrep or ps) anywhere in it. */
function finds(command: string, depth: number): boolean {
  if (depth > 8) return false;
  return parse(command).some((pipeline) =>
    pipeline.some(
      (stage) =>
        commandWords(stage).some((n) => FINDERS.has(n)) || stage.subs.some((s) => finds(s, depth + 1)),
    ),
  );
}

/** Whether a stage in PIPELINES fills a variable or a loop from a finder: an assignment or reader fed by one, or a reader piped from one. */
function fillsFromFinder(pipelines: Stage[][], depth: number): boolean {
  return pipelines.some((pipeline) =>
    pipeline.some((stage, index) => {
      const first = commandWords(stage)[0] ?? "";
      const assigns = stage.words.some(
        (w) => /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/.test(w) && w.includes(PLACEHOLDER),
      );
      if ((assigns || READERS.has(first)) && stage.subs.some((s) => finds(s, depth + 1))) return true;
      return (
        READERS.has(first) &&
        pipeline.slice(0, index).some((s) => commandWords(s).some((n) => FINDERS.has(n)))
      );
    }),
  );
}

/** Whether a kill's WORDS name a pid by a variable (`$p`, `${pids[@]}`), not `$!` or `$$`. */
const killsByVariable = (words: string[]) =>
  words.some((w) => /\$(\{?[A-Za-z_0-9@*#]|\{!)/.test(w.replace(/\$[!$]/g, "")));

function refusal(command: string, depth: number): string | null {
  if (depth > 8) return null;
  const pipelines = parse(command);
  const filled = fillsFromFinder(pipelines, depth);
  for (const pipeline of pipelines) {
    for (const [index, stage] of pipeline.entries()) {
      const names = commandWords(stage);
      const pattern = names.find((n) => BY_PATTERN.has(n));
      if (pattern)
        return `${pattern} kills by pattern, and a wide match ends every Claude session on the machine (macOS pkill reads each word after the pattern as another pattern): find the pid, check it, and kill that number`;
      if (names.includes("kill")) {
        const fed =
          stage.subs.some((s) => finds(s, depth + 1)) ||
          (filled && killsByVariable(stage.words.slice(stage.words.indexOf("kill") + 1))) ||
          (names[0] === "xargs" &&
            pipeline.slice(0, index).some((s) => commandWords(s).some((n) => FINDERS.has(n))));
        if (fed)
          return "kill fed by pgrep or ps kills whatever the match catches, Claude sessions included (their prompts match too): find the pid, check it, and kill that number";
      }
      const inner = shellText(stage, names);
      for (const text of [...stage.subs, ...(inner === null ? [] : [inner])]) {
        const why = refusal(text, depth + 1);
        if (why) return why;
      }
    }
  }
  return null;
}

/** Why the Bash COMMAND is refused (it kills by pattern), or null when it may run. */
export function killRefusal(command: string): string | null {
  return refusal(command, 0);
}

if (isMain(import.meta.url)) {
  const why = killRefusal(readFileSync(0, "utf8"));
  if (why) process.stdout.write(why);
}
