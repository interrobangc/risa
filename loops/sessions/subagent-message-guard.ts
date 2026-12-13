// subagent-message-guard.ts: the `message` sends an Agent-tool subagent may not make
// (RISA-2669). A subagent shares its orchestrator's environment, so its message goes out
// as the orchestrator and the reply lands in the orchestrator's own mailbox. Refused: the
// tool's command word (any path ending in it) followed by `message`, a send or a `--reply`;
// a read (`--sent`, `--thread`, `--help`) and `messages` pass. Heredoc bodies and quoted
// text are data (kill-guard.ts's parser). The context hook (context.mjs runHook) runs it
// as its own process on a PreToolUse Bash call that carries `agent_id`, after the kill guard.
//
//   node subagent-message-guard.ts [<tool>]   the refusal for the command on stdin, or nothing

import { readFileSync } from "node:fs";
import { isMain } from "../shared/is-main.mjs";
import { base, commandWords, parse, shellText } from "./kill-guard.ts";

/** The flags that make `message` a read, unless `--reply` comes too. */
const READS = new Set(["--sent", "--thread", "--help", "-h"]);

/** The words after a command word a TOOL (its words; the first may be any path ending in it) starts in STAGE's WORDS, or null. */
function afterTool(words: string[], names: string[], tool: string[]): string[] | null {
  if (!names.includes(tool[0])) return null;
  for (let i = 0; i + tool.length <= words.length; i++)
    if (base(words[i]) === tool[0] && tool.slice(1).every((w, k) => words[i + 1 + k] === w))
      return words.slice(i + tool.length);
  return null;
}

function refused(command: string, tools: string[][], depth: number): boolean {
  if (depth > 8) return false;
  for (const pipeline of parse(command))
    for (const stage of pipeline) {
      const names = commandWords(stage);
      for (const tool of tools) {
        const rest = afterTool(stage.words, names, tool);
        if (rest?.[0] !== "message") continue;
        const flags = rest.slice(1);
        if (flags.includes("--reply") || !flags.some((f) => READS.has(f))) return true;
      }
      const inner = shellText(stage, names);
      for (const text of [...stage.subs, ...(inner === null ? [] : [inner])])
        if (refused(text, tools, depth + 1)) return true;
    }
  return false;
}

/** Why a subagent's Bash COMMAND is refused (it sends a message as its orchestrator), or "". TOOL is the tool's command (`toolCmd.prd`, maybe two words) besides `risa`. */
export function messageRefusal(command: string, tool = "risa"): string {
  const words = tool.trim().split(/\s+/).filter(Boolean);
  const named = words.length ? [base(words[0]), ...words.slice(1)] : ["risa"];
  if (!refused(command, [["risa"], named], 0)) return "";
  return `a subagent's \`${named.join(" ")} message\` goes out as its orchestrator, and its reply lands in the orchestrator's own mailbox, never yours: end your turn with a short message opening \`Question:\` and the orchestrator answers in your session`;
}

if (isMain(import.meta.url)) {
  process.stdout.write(messageRefusal(readFileSync(0, "utf8"), process.argv[2] || "risa"));
}
