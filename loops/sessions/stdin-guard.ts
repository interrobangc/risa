// stdin-guard.ts: the Bash commands a recorded session may not run because they wait on
// stdin (RISA-3452). A Bash tool call's stdin is never closed, so `cat >> /dev/null` with no
// file waits forever: one held a plans save and its landing for 31 minutes. Refused: a
// stage whose command is `cat` or `tee` (after wrappers like `sudo`) with no stdin of its
// own: not fed by a pipe (not a pipeline's first stage), no `<` file, heredoc or herestring,
// and, for `cat`, no file operand (`-` is stdin). `tee` reads stdin whatever its operands.
// Heredoc bodies and quoted text are data (kill-guard.ts's parser); substitutions, groups
// and `sh -c` text are read as commands of their own. The context hook (context.mjs runHook)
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

/** Whether STAGE's command NAME (from its words after the command word) has a stdin of its own: a `<` file, a herestring or a file operand (`cat` only). */
function fed(stage: Stage, name: string): boolean {
  if (stage.heredoc) return true;
  const at = stage.words.findIndex((w) => base(w) === name);
  const rest = stage.words.slice(at + 1);
  let operand = false;
  for (let i = 0; i < rest.length; i++) {
    const m = REDIRECT.exec(rest[i]);
    if (m) {
      const [, fd, op, target] = m;
      if (op.startsWith("<") && (fd === "" || fd === "0")) return true;
      if (!target) i++;
      continue;
    }
    if (rest[i] !== "-" && !rest[i].startsWith("-")) operand = true;
  }
  return name === "cat" && operand;
}

function refusal(command: string, depth: number): string | null {
  if (depth > 8) return null;
  for (const pipeline of parse(command)) {
    for (const [index, stage] of pipeline.entries()) {
      const names = commandWords(stage);
      const name = names.at(-1) ?? "";
      if (index === 0 && READERS.has(name) && !names.includes("xargs") && !fed(stage, name))
        return `${name} with no file reads stdin, which a session's shell never closes, so the call waits forever: give it a file, or \`< /dev/null\``;
      const inner = shellText(stage, names);
      for (const text of [...stage.subs, ...(inner === null ? [] : [inner])]) {
        const why = refusal(text, depth + 1);
        if (why) return why;
      }
    }
  }
  return null;
}

/** Why the Bash COMMAND is refused (a stage waits on stdin), or null when it may run. */
export function stdinRefusal(command: string): string | null {
  return refusal(command, 0);
}

if (isMain(import.meta.url)) {
  const why = stdinRefusal(readFileSync(0, "utf8"));
  if (why) process.stdout.write(why);
}
