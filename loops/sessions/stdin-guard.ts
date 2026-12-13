// stdin-guard.ts: the Bash commands a recorded session may not run because they wait on
// stdin (RISA-3452). A Bash tool call's stdin is never closed, so `cat >> /dev/null` with no
// file waits forever: one held a plans save and its landing for 31 minutes. Refused: a
// stage whose command is `cat` or `tee` (after wrappers like `sudo`) with no stdin of its
// own: not fed by a pipe (not a pipeline's first stage), no `<` file, heredoc or herestring,
// and, for `cat`, no file operand (`-` is stdin). `tee` reads stdin whatever its operands.
// Heredoc bodies and quoted text are data (kill-guard.ts's parser); substitutions, groups
// and `sh -c` text are read as commands of their own, fed when the stage holding them is
// (`printf x | (cat)`, `(cat) < /dev/null`); a substitution only by a pipe or its caller, as
// it runs before its stage's redirects (`echo "$(cat)" < f` hangs). `--help` and
// `--version` read nothing. The context hook (context.mjs runHook)
// runs it as its own process on each PreToolUse Bash call and denies what it refuses: no
// module a project runs from node_modules may reach a .ts file.
//
//   node stdin-guard.ts        the refusal for the command on stdin, or nothing

import { readFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";
import { base, commandWords, parse, shellText, type Stage } from "./kill-guard.ts";

/** The commands that read stdin when nothing else feeds them. */
const READERS = new Set(["cat", "tee"]);
/** A redirect word: its file descriptor, its operator and the target joined to it, if any. */
const REDIRECT = /^(\d*|&)(<<<|<>|<&|<|>>|>\||>&|&>>|&>|>)(.*)$/s;

/** Whether WORDS hold a stdin redirect: a `<` file (fd 0 or none) or a herestring. */
function redirectsStdin(words: string[]): boolean {
  for (let i = 0; i < words.length; i++) {
    const m = REDIRECT.exec(words[i]);
    if (!m) continue;
    const [, fd, op, target] = m;
    if (op.startsWith("<") && (fd === "" || fd === "0")) return true;
    if (!target) i++;
  }
  return false;
}

/** Whether `cat`'s words after it (STAGE's, from its word NAME) name a file to read, not `-` or a redirect's target. */
function hasOperand(stage: Stage, name: string): boolean {
  const rest = stage.words.slice(stage.words.findIndex((w) => base(w) === name) + 1);
  for (let i = 0; i < rest.length; i++) {
    const m = REDIRECT.exec(rest[i]);
    if (m) {
      if (!m[3]) i++;
    } else if (!rest[i].startsWith("-")) return true;
  }
  return false;
}

/** COMMAND's refusal; FED: whether its own stdin is fed (the stage holding it, a group,
 * substitution or `sh -c` text, is piped into or redirected), which each pipeline's first stage
 * inherits. */
function refusal(command: string, depth: number, fed: boolean): string | null {
  if (depth > 8) return null;
  for (const pipeline of parse(command)) {
    for (const [index, stage] of pipeline.entries()) {
      const names = commandWords(stage);
      const name = names.at(-1) ?? "";
      // A substitution runs before its stage's own redirects apply: it has only the stdin
      // a pipe or the caller gives; a group or `sh -c` text has the stage's too.
      const given = index > 0 || fed;
      const stdin = given || Boolean(stage.heredoc) || redirectsStdin(stage.words);
      const rest = stage.words.slice(stage.words.findIndex((w) => base(w) === name) + 1);
      if (
        !stdin &&
        READERS.has(name) &&
        !names.includes("xargs") &&
        !rest.some((w) => w === "--help" || w === "--version") &&
        !(name === "cat" && hasOperand(stage, name))
      )
        return `${name} with no file reads stdin, which a session's shell never closes, so the call waits forever: give it a file, or \`< /dev/null\``;
      const inner = shellText(stage, names);
      for (const [at, text] of stage.subs.entries()) {
        const why = refusal(text, depth + 1, stage.groups?.includes(at) ? stdin : given);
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
