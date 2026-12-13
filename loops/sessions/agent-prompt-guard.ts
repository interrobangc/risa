// agent-prompt-guard.ts: the Agent prompts a recorded session may not send, because the
// Agent tool runs no shell (RISA-1619). A prompt passed as `$(cat <file>)`, `$(risa prompt …)`
// or a placeholder (`PROMPT_FILE_187`) reaches the agent as literal text. Refused: a prompt
// that, trimmed, is empty, wholly one substitution or variable (`$(…)`, backticks, `${X}`,
// `$X`) or wholly one placeholder token (`NAME_LIKE_THIS`, `<…>`, `{{…}}`); and one holding
// anywhere a substitution that reads a file or a prompt (`$(cat `, `$(<`, `$(… prompt …)`,
// `` `cat ``). A `$(git diff …)` inside a long prompt (a format line) passes. The context
// hook (context.mjs runHook) runs it as its own process on each PreToolUse Agent or Task
// call and denies what it refuses: no module a project runs from node_modules may reach a .ts file.
//
//   node agent-prompt-guard.ts        the refusal for the prompt on stdin, or nothing

import { readFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";

const FIX =
  "the Agent tool runs no shell, so the agent gets that text as it stands: save the prompt to a file under this session's ~/.risa/tmp folder and give the agent a short prompt telling it to Read that file whole first and follow it, or paste the text itself";

/** Wholly one substitution or variable: `$(…)`, backticks, `${X}`, `$X` (quotes around it allowed). */
const WHOLE_SUBSTITUTION = /^(["']?)(\$\([\s\S]*\)|`[\s\S]*`|\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*)\1$/;
/** Wholly one placeholder token: `PROMPT_FILE_187`, `<prompt>`, `{{prompt}}`. */
const WHOLE_PLACEHOLDER = /^([A-Z][A-Z0-9_]*|<[^<>\n]*>|\{\{[^{}\n]*\}\})$/;
/** A substitution reading a file or a prompt, anywhere in the text. */
const READS_FILE = /\$\(\s*(cat\s|<)|`\s*cat\s|\$\([^)]*\bprompt\b[^)]*\)/;

/** Why the Agent PROMPT is refused (it can't reach the agent as meant), or null when it may go. */
export function promptRefusal(prompt: string): string | null {
  const text = prompt.trim();
  if (!text) return `the prompt is empty: ${FIX}`;
  const shown = text.length > 80 ? `${text.slice(0, 77)}...` : text;
  if (WHOLE_SUBSTITUTION.test(text))
    return `the prompt is only a shell substitution or variable (${shown}): ${FIX}`;
  if (WHOLE_PLACEHOLDER.test(text)) return `the prompt is only a placeholder (${shown}): ${FIX}`;
  const m = READS_FILE.exec(text);
  if (m) return `the prompt holds a shell substitution reading a file or a prompt (${m[0].trim()}…): ${FIX}`;
  return null;
}

if (isMain(import.meta.url)) {
  const why = promptRefusal(readFileSync(0, "utf8"));
  if (why) process.stdout.write(why);
}
